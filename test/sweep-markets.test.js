import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  encodeAbiParameters,
  encodeFunctionData,
  parseAbi,
  parseAbiParameters,
  parseUnits,
  toEventSelector,
} from 'viem'
import { HUB, pathFor } from '../src/payment/evm.js'
import { listSweep } from '../src/settlement.js'
import { BSC_USDT, marketCatalog } from '../public/admin/sweep-markets.js'
import { forgetSweep, pendingSweep, sendSweep } from '../public/admin/sweep-pending.js'
import { SweepError, decimal, sweepGroup, units } from '../public/admin/sweep-tx.js'
import { previewSweep, verifySweep } from '../public/admin/sweep-wallet.js'
import { selfSweepConfig, sweepPage } from '../public/admin/sweep.js'
import { Element } from './basket-browser-fixture.js'
import { markets } from './market-fixture.js'

const networks = { 1: 'Ethereum', 56: 'BSC', 8453: 'Base', 42161: 'Arbitrum One' }
const expected = markets.map((m) => ({ ...m, id: m.chainId + '/' + m.token, network: networks[m.chainId] }))
const base = expected.find((m) => m.chainId === 8453)
const abi = parseAbi([
  'function collectLean(address,address,bytes32[],uint256,uint256,uint256)',
  'function gettokensreceiveds(address,(address,bytes32[])[]) view returns (((bytes32,address,address,uint256,uint256,uint256)[],uint256)[])',
])
const transfer = toEventSelector('Transfer(address,address,uint256)')
const lean = toEventSelector('LeanCollect(address,address,uint256,uint256,uint256,bytes32[])')
const hex = (value) => '0x' + value.toString(16)
const word = (value) => '0x' + BigInt(value).toString(16).padStart(64, '0')
const treasury = '0x' + 'a'.repeat(40)
const payer = '0x' + 'b'.repeat(40)
const logic = '0x' + 'c'.repeat(40)
const hash = word(4321)

function order(market, i = 1, values = {}) {
  const channel = i.toString(16).padStart(32, '0')
  const balance = market?.decimals === 6 ? '0.100001' : '0.100000000000000001'
  return {
    id: 'order_' + i,
    name: '商品 ' + i,
    address: '0x' + i.toString(16).padStart(40, '0'),
    path: pathFor(channel),
    channel,
    treasury,
    paymentMode: 'direct',
    received: '1' + balance.slice(1),
    swept: '1',
    balance,
    ...(market === undefined ? {} : { market }),
    ...values,
  }
}

function submission() {
  const records = new Map()
  const storage = {
    getItem: (key) => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: (key) => records.delete(key),
  }
  return { storage, active: () => true, approve: () => true }
}

function wallet(market, rows = [order(market), order(market, 2)]) {
  const { chainId, token, decimals } = market
  const paths = rows.map((row) => row.path)
  const data = encodeFunctionData({ abi, functionName: 'collectLean', args: [treasury, token, paths, 0n, 0n, 0n] })
  const query = encodeFunctionData({ abi, functionName: 'gettokensreceiveds', args: [treasury, [[token, paths]]] })
  const channels = rows.map((row) => [
    row.path,
    token,
    row.address,
    ...[row.balance, row.swept, row.received].map((value) => parseUnits(value, decimals)),
  ])
  const total = channels.reduce((sum, row) => sum + row[3], 0n)
  const received = channels.reduce((sum, row) => sum + row[5], 0n)
  const totals = encodeAbiParameters(abi[1].outputs, [[[channels, received]]])
  const now = Math.floor(Date.now() / 1000)
  const head = (height, lag) => ({
    number: hex(height),
    hash: word(height),
    timestamp: hex(now - lag),
    gasLimit: hex(30000000),
  })
  const latest = head(10000, 1)
  const final = head(9500, chainId === 56 ? 2 : 950)
  const block = { ...final }
  const location = { from: payer, to: HUB, blockHash: block.hash, blockNumber: block.number }
  const transaction = { ...location, hash, input: data, chainId: hex(chainId), value: '0x0' }
  const log = (address, event, from, to, value) => ({
    address,
    topics: [event, word(from), word(to)],
    blockHash: block.hash,
    transactionHash: hash,
    removed: false,
    data: value,
  })
  const receipt = {
    ...location,
    transactionHash: hash,
    status: '0x1',
    logs: [
      ...channels.map((entry) => log(token, transfer, entry[2], HUB, word(entry[3]))),
      log(token, transfer, HUB, treasury, word(total)),
      log(HUB, lean, treasury, token, encodeAbiParameters(
        parseAbiParameters('uint256,uint256,uint256,bytes32[]'), [total, total, 0n, paths],
      )),
    ],
  }
  const views = new Map([
    ['0xe51a9fea', word(1)],
    ['0x313ce567', word(decimals)],
    ['0x9ccfa66f' + data.slice(2, 10).padEnd(64, '0'), word(logic)],
    ['0x4b1dcfeb' + word(treasury).slice(2), '0x' + '0'.repeat(320)],
    [query, totals],
    [data, '0x'],
  ])
  const methods = {
    eth_chainId: hex(chainId),
    eth_accounts: [payer],
    eth_requestAccounts: [payer],
    eth_getBlockByNumber: (tag) => ({ latest, finalized: final, [block.number]: block, [latest.number]: latest })[tag],
    eth_getCode: (address) => [token, HUB, logic].includes(address) ? '0xbeef' : '0x',
    eth_call: ({ to, data }) => to === (data === '0x313ce567' ? token : HUB) ? views.get(data) : undefined,
    eth_getBalance: hex(10n ** 18n),
    eth_estimateGas: hex(200000),
    eth_gasPrice: hex(1000000000),
    eth_sendTransaction: hash,
    eth_getTransactionReceipt: receipt,
    eth_getTransactionByHash: transaction,
  }
  const calls = []
  const provider = {
    async request({ method, params }) {
      calls.push({ method, params })
      const response = methods[method]
      if (response === undefined) throw new Error('Unsupported method')
      return typeof response === 'function' ? response(...params) : response
    },
  }
  return {
    provider, rows, methods, views, block, latest, final, transaction, receipt, total, data, query, totals, calls,
    sent: () => calls.filter((call) => call.method === 'eth_sendTransaction').map((call) => call.params[0]),
    record: { from: payer, hash, entries: rows },
  }
}

test('the browser pins all seven supported markets and only missing metadata takes the legacy path', async () => {
  assert.deepEqual(new Set(marketCatalog), new Set(expected))
  assert.ok(Object.isFrozen(marketCatalog) && marketCatalog.every(Object.isFrozen))
  assert.equal(sweepGroup([order(), order(BSC_USDT, 2)]).market, BSC_USDT)
  const f = wallet(base)
  for (const market of [
    null, undefined, false, {}, base.id, { ...base, id: BSC_USDT.id }, { ...base, chainId: '8453' },
    { ...base, network: 'BSC' }, { ...base, token: BSC_USDT.token }, { ...base, decimals: 18 },
    { ...base, symbol: 'USDT' }, { ...base, token: payer, id: '8453/' + payer },
    { ...base, hub: payer }, { ...base, route: 'v3' }, { ...base, decimals: undefined },
  ]) {
    const rows = [{ ...order(base), market }]
    await assert.rejects(previewSweep(f.provider, rows), SweepError)
    await assert.rejects(verifySweep(f.provider, { ...f.record, entries: rows }), SweepError)
    assert.throws(() => selfSweepConfig(rows), SweepError)
  }
  for (const rows of [
    [{ ...order(), chainId: 8453, token: base.token }],
    [Object.assign(Object.create({ market: base }), order())],
    [order(base), order(undefined, 2)],
    [order(base), order(expected.find((m) => m.chainId === 1 && m.symbol === 'USDC'), 2)],
    [order(), order(expected.find((m) => m.chainId === 56 && m.symbol === 'USDC'), 2)],
    [order(base), order(base, 2, { treasury: payer })],
    [order(base, 1, { treasury: base.token })],
    [order(base, 1, { balance: '0.1000001', received: '1.1000001' })],
  ]) await assert.rejects(previewSweep(f.provider, rows), SweepError)
  assert.deepEqual(f.calls, [])
  assert.equal(decimal(units('0.000001', 6), 6), '0.000001')
  assert.throws(() => units('0.0000001', 6), SweepError)
})

test('sweep rows convert ledger balances to readable amounts before applying the exact token precision', async () => {
  const orders = [order(), ...expected.map((market, i) => order(market, i + 2))]
  const results = orders.map((item) => ({
    ...item,
    market: item.market?.id ?? null,
    received: String(parseUnits(item.received, 18)),
    swept: String(parseUnits(item.swept, 18)),
    payment_mode: item.paymentMode,
  }))
  const db = { prepare: (query) => ({
    all: async () => ({ results }),
    first: async () => {
      assert.match(query, /sqlite_master.*merchant_rules/)
      return null
    },
  }) }
  const { rows } = await listSweep({ db, marketSchema: true })
  assert.equal(rows.length, orders.length)
  for (const [i, row] of rows.entries()) {
    const item = orders[i]
    assert.deepEqual(row.market, item.market)
    assert.equal(row.received, item.received)
    assert.equal(row.swept, item.swept)
    assert.equal(row.balance, item.balance)
    assert.equal(sweepGroup([row]).total, parseUnits(item.balance, item.market?.decimals ?? 18))
  }
})

for (const market of expected) {
  test(market.network + ' ' + market.symbol + ' pins the token, amount, chain, approval and final receipt', async () => {
    const f = wallet(market)
    const plan = await previewSweep(f.provider, f.rows)
    const options = submission()
    assert.equal(plan.group.total, f.total)
    assert.equal(plan.group.data, f.data)
    assert.deepEqual(plan.group.market, market)
    if (market.id === BSC_USDT.id) assert.equal(selfSweepConfig(f.rows).CHAIN_IDS, '56')
    else assert.throws(() => selfSweepConfig(f.rows), /仅支持 BSC USDT/)
    assert.deepEqual(f.sent(), [])
    assert.equal(await sendSweep(plan, { ...options, approve: () => false }), null)
    assert.deepEqual(f.sent(), [])
    const item = await sendSweep(plan, options)
    assert.deepEqual(f.sent(), [{
      from: payer, to: HUB, value: '0x0', data: f.data, chainId: hex(market.chainId),
      gas: hex(240000), gasPrice: hex(1000000000),
    }])
    assert.equal(f.calls.filter(({ method }) => method === 'eth_requestAccounts').length, 1)
    assert.equal(f.calls.filter(({ method }) => method === 'eth_estimateGas').length, 2)
    assert.equal(f.calls.filter(({ method, params }) => method === 'eth_call' && params[0].data === f.data).length, 2)
    assert.equal(item.marketId, market.id)
    assert.deepEqual(pendingSweep(options.storage), item)
    assert.equal(await verifySweep(f.provider, pendingSweep(options.storage)), 'confirmed')
    assert.ok(f.calls.some(({ params }) => params[0] === 'finalized'))
    assert.equal(f.calls.some(({ method }) => /^(wallet_|personal_|eth_sign)/.test(method)), false)
    await forgetSweep(options.storage, item)
    assert.equal(pendingSweep(options.storage), null)
  })

  test(market.network + ' ' + market.symbol + ' requires EIP-155 when the transaction omits its chain ID', async () => {
    const { methods, provider, record, receipt, transaction: { chainId, ...tx } } = wallet(market)
    const legacy = { type: '0x0', v: hex(2 * market.chainId + 36) }
    const verify = (fields) => {
      methods.eth_getTransactionByHash = { ...tx, ...fields }
      return verifySweep(provider, record)
    }
    for (const fields of [legacy, { ...legacy, chainId }]) assert.equal(await verify(fields), 'confirmed')
    assert.equal(await verify({ ...legacy, v: hex(2 * market.chainId + 35) }), 'confirmed')
    assert.equal(await verify({ chainId, type: '0x2', v: '0x1' }), 'confirmed')
    for (const fields of [
      { v: legacy.v }, { type: '0x0' }, { ...legacy, chainId: '0x2' }, { ...legacy, chainId: null },
      ...['0x1b', '0x1c', '0x27', '0x094'].flatMap((v) => [{ ...legacy, v }, { ...legacy, v, chainId }]),
      ...['0x1', '0x2', '0x3', '0x4', '0x7f'].flatMap((type) => [{ ...legacy, type }, { type, v: '0x1' }]),
      { type: '0x7f', chainId }, { type: '0x2', chainId, v: legacy.v },
    ]) await assert.rejects(verify(fields), SweepError)
    receipt.type = '0x2'
    await assert.rejects(verify(legacy), SweepError)
  })
}

test('wrong networks and changed contracts stop at read-only checks, including after manual approval', async () => {
  const wrong = wallet(base)
  wrong.methods.eth_chainId = '0x38'
  await assert.rejects(previewSweep(wrong.provider, wrong.rows), /Base.*8453/)
  assert.deepEqual(wrong.calls.map((call) => call.method), ['eth_chainId'])
  const mutations = [
    (f) => { f.methods.eth_chainId = '0x38' },
    (f) => { f.methods.eth_getBalance = '0x0' },
    (f) => { f.views.set('0x313ce567', word(18)) },
    (f) => { f.views.set(f.query, f.totals.replace(base.token.slice(2), BSC_USDT.token.slice(2))) },
    (f) => { f.methods.eth_getCode = (address) => address === base.token ? '0x' : '0x1234' },
    (f) => {
      const read = f.methods.eth_call
      f.methods.eth_call = (tx) => {
        const result = read(tx)
        if (tx.data === f.data) f.methods.eth_chainId = '0x1'
        return result
      }
    },
  ]
  for (const change of mutations) {
    const f = wallet(base)
    const plan = await previewSweep(f.provider, f.rows)
    const options = submission()
    options.approve = () => {
      change(f)
      return true
    }
    await assert.rejects(sendSweep(plan, options), SweepError)
    assert.equal(pendingSweep(options.storage), null)
    assert.deepEqual(f.sent(), [])
  }
})

test('receipt, transaction, event and every transfer are tied to the selected network and token', async () => {
  for (const change of [
    (f) => { f.methods.eth_chainId = '0x38' },
    (f) => { f.receipt.chainId = '0x38' },
    (f) => { f.transaction.chainId = '0x1' },
    (f) => { delete f.transaction.chainId },
    (f) => { f.transaction.input = f.data.replace(base.token.slice(2), BSC_USDT.token.slice(2)) },
    (f) => { f.record.marketId = BSC_USDT.id },
    (f) => {
      f.methods.eth_getTransactionByHash = () => {
        f.methods.eth_chainId = '0x38'
        return f.transaction
      }
    },
  ]) {
    const f = wallet(base)
    change(f)
    await assert.rejects(verifySweep(f.provider, f.record), SweepError)
  }
  for (const index of [0, 1, 2, 3]) {
    const f = wallet(base)
    const log = f.receipt.logs[index]
    if (index === 3) log.topics[2] = word(BSC_USDT.token)
    else log.address = BSC_USDT.token
    assert.equal(await verifySweep(f.provider, f.record), 'review')
  }
})

test('finality tolerates normal L2 lag but never substitutes the latest block for a finalized one', async () => {
  const now = Math.floor(Date.now() / 1000)
  for (const change of [
    (f) => { f.latest.timestamp = hex(now - 91) },
    (f) => { f.final.timestamp = hex(now - 1801) },
    (f) => { f.final.timestamp = hex(now + 60) },
    (f) => { f.final.number = hex(10001) },
    (f) => { f.final.hash = f.latest.hash },
    (f) => { f.final.number = f.latest.number },
    (f) => { f.final.hash = word(123) },
    (f) => { f.block.timestamp = f.latest.timestamp },
    (f) => { f.final.number = hex(9501) },
  ]) {
    const f = wallet(base)
    change(f)
    await assert.rejects(verifySweep(f.provider, f.record), SweepError)
  }
  const bsc = wallet(BSC_USDT)
  bsc.final.timestamp = hex(now - 91)
  await assert.rejects(verifySweep(bsc.provider, bsc.record), SweepError)
  const pending = wallet(base)
  pending.final.number = hex(9499)
  pending.final.hash = word(9499)
  assert.equal(await verifySweep(pending.provider, pending.record), 'pending')
  assert.equal(pending.calls.some(({ method }) => method === 'eth_getTransactionByHash'), false)
})

test('legacy pending records keep the global lock across networks and mixed storage fails closed', async () => {
  const options = submission()
  const key = 'cloudshop.sweep.bsc.pending.v1'
  const old = wallet(BSC_USDT, [order(), order(undefined, 2)])
  const legacy = { ...old.record, key: crypto.randomUUID(), at: Date.now() }
  options.storage.setItem(key, JSON.stringify(legacy))
  const stored = pendingSweep(options.storage)
  assert.equal(stored.marketId, BSC_USDT.id)
  assert.equal(await verifySweep(old.provider, stored), 'confirmed')
  const f = wallet(base)
  const plan = await previewSweep(f.provider, f.rows)
  await assert.rejects(sendSweep(plan, options), /待确认/)
  assert.deepEqual(f.sent(), [])
  await forgetSweep(options.storage, stored)
  const pending = await sendSweep(plan, options)
  await assert.rejects(forgetSweep(options.storage, { ...pending, marketId: BSC_USDT.id }), /待确认/)
  for (const entries of [[order(), f.rows[1]], [order(), order(undefined, 2)]]) {
    options.storage.setItem(key, JSON.stringify({ ...pending, entries }))
    assert.throws(() => pendingSweep(options.storage), /存储/)
    await assert.rejects(sendSweep(plan, options), /存储/)
  }
  assert.equal(f.sent().length, 1)
})

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  get tagName() { return this.tag.toUpperCase() }
  getAttribute(key) { return this.attrs[key] }
  removeAttribute(key) { delete this.attrs[key] }
  showModal() { document.dialog = this }
  remove() { document.dialog = null }
  close(value) {
    this.returnValue = value
    this.events.close()
  }
  button(text) {
    const match = this.querySelectorAll('button').find((element) => element.textContent === text)
    assert.ok(match, text)
    return match
  }
  click() {
    assert.ok(!this.disabled)
    return this.events.click({ currentTarget: this })
  }
}

function page(t, rows, provider) {
  const { storage } = submission()
  const calls = []
  globalThis.window = { ethereum: provider, localStorage: storage }
  globalThis.Node = Control
  globalThis.document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
    body: new Control('body'),
  }
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
    delete globalThis.Node
  })
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, options.method])
    if (path === '/api/admin/sweep') return Response.json({ rows, next: null })
    return Response.json({ ok: true })
  })
  const ctx = { params: new URLSearchParams(), data: { shop: { treasury } }, sync() {} }
  return { storage, calls, render: () => sweepPage(ctx) }
}

test('the page isolates contract, network and treasury, labels precise subtotals and disables unsafe exports', async (t) => {
  const f = wallet(base)
  const rows = expected.map((market, i) => order(market, i + 1))
  rows.push(order(undefined, 8), order(base, 9, { treasury: payer }), order({ ...base, symbol: 'USDT' }, 10))
  const ui = page(t, rows, f.provider)
  const app = await ui.render()
  const groups = app.querySelectorAll('.panel').filter((node) => node.querySelector('fieldset'))
  assert.equal(groups.length, 8)
  assert.equal(app.querySelectorAll('input').length, 9)
  assert.match(app.textContent, /order_10.*无法核对订单网络/)
  assert.match(app.textContent, /Base · USDC0\.200002 USDC/)
  assert.match(app.textContent, /BSC · USDT0\.200000000000000002 USDT/)
  assert.match(app.textContent, /包含不同国库/)
  assert.match(app.textContent, /Arbitrum One · USD₮0/)
  assert.match(groups.at(-1).textContent, /历史国库/)
  assert.ok(groups.at(-1).textContent.includes(payer))
  for (const [i, group] of groups.entries()) {
    const market = expected[i] ?? base
    const legacy = market.id === BSC_USDT.id
    assert.ok(group.textContent.includes(market.token))
    assert.ok(group.textContent.includes('链 ID ' + market.chainId))
    assert.ok(group.textContent.includes(market.chainId === 56 ? 'BNB' : 'ETH'))
    assert.equal(group.querySelectorAll('input').length, legacy ? 2 : 1)
    assert.equal(group.button('连接钱包并预览').disabled, true)
    group.button('全选本组').click()
    assert.equal(group.button('连接钱包并预览').disabled, false)
    assert.equal(group.button('自托管参数').disabled, !legacy)
    if (legacy) {
      group.button('自托管参数').click()
      assert.match(group.textContent, /SelfSweep 参数.*CHANNEL_ORDERS/)
    } else assert.match(group.textContent, /SelfSweep 参数仅支持 BSC USDT/)
  }
  assert.deepEqual(f.calls, [])
  assert.deepEqual(ui.calls, [['/api/admin/sweep', 'GET']])
})

test('the Base review requires a manual decision, discloses extra costs and keeps the receipt lock until refresh', async (t) => {
  const f = wallet(base)
  const ui = page(t, f.rows, f.provider)
  const app = await ui.render()
  app.button('全选本组').click()
  for (const action of ['取消', '到钱包确认交易']) {
    const pending = app.button('连接钱包并预览').click()
    await setImmediate()
    const dialog = document.dialog
    assert.ok(dialog)
    assert.match(dialog.textContent, /Base · USDC · 链 ID 8453/)
    assert.match(dialog.textContent, /0\.200002 USDC/)
    assert.match(dialog.textContent, /0 USDC \/ 0 ETH/)
    assert.match(dialog.textContent, /请求的执行费上限0\.00024 ETH/)
    assert.match(dialog.textContent, /L1 数据费和运营费/)
    assert.ok(dialog.textContent.includes(base.token) && dialog.textContent.includes(HUB))
    assert.doesNotMatch(dialog.textContent, /BSC|BNB|USDT/)
    assert.deepEqual(f.sent(), [])
    assert.equal(pendingSweep(ui.storage), null)
    dialog.button(action).click()
    await pending
  }
  assert.equal(f.sent().length, 1)
  const after = await ui.render()
  assert.match(after.textContent, /本机归集记录.*Base · USDC · 链 ID 8453.*0\.200002 USDC/)
  after.button('全选本组').click()
  assert.equal(after.button('连接钱包并预览').disabled, true)
  f.methods.eth_chainId = '0x38'
  await after.button('检查回执').click()
  assert.match(after.textContent, /切换至 Base 主网/)
  assert.ok(pendingSweep(ui.storage))
  f.methods.eth_chainId = '0x2105'
  await after.button('检查回执').click()
  assert.match(after.textContent, /Base · USDC · 交易已最终确认/)
  assert.ok(pendingSweep(ui.storage))
  await after.button('复查订单并结束本次核对').click()
  assert.equal(pendingSweep(ui.storage), null)
  assert.deepEqual(ui.calls.slice(2), [
    ['/api/admin/orders/order_1/refresh', 'POST'],
    ['/api/admin/orders/order_2/refresh', 'POST'],
  ])
  assert.equal(f.sent().length, 1)
})
