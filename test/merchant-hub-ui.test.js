import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { encodeAbiParameters, parseAbiParameters, parseUnits, toEventSelector } from 'viem'
import { BSC_USDT, marketCatalog } from '../public/admin/sweep-markets.js'
import { HUB, sweepGroup } from '../public/admin/sweep-tx.js'
import { Element } from './basket-browser-fixture.js'
import { fixture, logic, time, treasury, word } from './merchant-tx-fixture.js'

const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { build } = wrangler('esbuild')
const current = '0x' + 'd'.repeat(40)
const previous = '0x' + 'e'.repeat(40)
const other = '0x' + 'f'.repeat(40)
const hash = word(555)
const chain56 = { 56: [current, previous] }

async function merchantBuild(hubs) {
  const modules = ['sweep-tx', 'sweep-wallet', 'sweep-pending', 'sweep', 'merchant-locks', 'merchant-rules']
  const { outputFiles } = await build({
    stdin: {
      contents: modules.map((file) => "export * from './" + file + ".js'").join('\n'),
      resolveDir: resolve(import.meta.dirname, '../public/admin'),
    },
    bundle: true, write: false, format: 'esm', target: 'es2022',
    plugins: [{
      name: 'merchant-hub-fixture',
      setup(builder) {
        builder.onLoad({ filter: /merchant-hubs\.js$/ }, async ({ path }) => {
          const source = await readFile(path, 'utf8')
          const marker = 'export const selfHubs = Object.freeze({})'
          assert.ok(source.includes(marker))
          return { contents: source.replace(marker, 'export const selfHubs = Object.freeze(' + JSON.stringify(hubs) + ')') }
        })
      },
    }],
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))
}

const shop = await merchantBuild(chain56)
const storageFor = () => ({
  value: null,
  getItem() { return this.value },
  setItem(_, value) { this.value = value },
  removeItem() { this.value = null },
})

test('order hubs must be pinned for the exact chain, never hosted, and cannot be mixed or exported', () => {
  const { input: { rows: [one, two] } } = fixture(BSC_USDT, 2)
  const own = { ...one, selfHub: current }
  const old = { ...two, selfHub: previous, paymentMode: 'delegated' }
  assert.equal(shop.sweepGroup([one]).hub, HUB)
  assert.equal(shop.sweepGroup([own]).hub, current)
  assert.equal(shop.sweepGroup([old]).hub, previous)
  assert.equal(shop.sweepGroup(shop.sweepGroup([old]).entries).hub, previous)
  assert.throws(() => sweepGroup([own]), /自有 Hub/)
  assert.throws(() => shop.selfSweepConfig([old]), /SelfSweep 不支持商家自有 Hub/)
  assert.equal(shop.selfSweepConfig([one]).CHAIN_IDS, '56')
  const base = marketCatalog.find((m) => m.chainId === 8453)
  for (const rows of [
    [own, old], [own, two], [one, old], [{ ...own, market: base }], [{ ...one, hub: current }],
    [{ ...own, paymentMode: 'hosted' }], [{ ...own, paymentMode: undefined }], [{ ...own, address: current }],
    [{ ...own, treasury: current }], [Object.assign(Object.create({ selfHub: current }), one)],
    ...[undefined, null, '', HUB, other, '0x' + 'D'.repeat(40)].map((selfHub) => [{ ...one, selfHub }]),
  ]) assert.throws(() => shop.sweepGroup(rows), shop.SweepError)
})

function wallet(t, hub = current) {
  const { input, market, from, mock, data, blocks } = fixture(BSC_USDT, 2)
  const rows = input.rows.map((item) => ({ ...item, selfHub: hub, merchantLocked: false }))
  const block = blocks.finalized
  const location = { from, to: hub, blockHash: block.hash, blockNumber: block.number }
  const transaction = { ...location, hash, input: data, chainId: '0x38', value: '0x0' }
  const transfer = toEventSelector('Transfer(address,address,uint256)')
  const lean = toEventSelector('LeanCollect(address,address,uint256,uint256,uint256,bytes32[])')
  const log = (address, kind, source, dest, data) => ({
    address, topics: [kind, word(source), word(dest)], data, blockHash: block.hash, transactionHash: hash,
  })
  const total = parseUnits('0.2', market.decimals)
  const receipt = {
    ...location, transactionHash: hash, status: '0x1',
    logs: [
      ...rows.map((r) => log(market.token, transfer, r.address, hub, word(parseUnits(r.balance, market.decimals)))),
      log(market.token, transfer, hub, treasury, word(total)),
      log(hub, lean, treasury, market.token, encodeAbiParameters(
        parseAbiParameters('uint256,uint256,uint256,bytes32[]'), [total, total, 0n, rows.map((r) => r.path)],
      )),
    ],
  }
  const calls = []
  const methods = {
    ...mock,
    eth_accounts: () => [from], eth_requestAccounts: () => [from],
    eth_getCode: (to) => [market.token, logic, hub].includes(to) ? '0x60' : '0x',
    eth_call: (tx) => tx.to === (tx.data === '0x313ce567' ? market.token : hub) ? mock.eth_call(tx) : '0x01',
    eth_getTransactionReceipt: () => receipt,
    eth_getTransactionByHash: () => transaction,
    eth_sendTransaction: () => hash,
  }
  const provider = {
    async request({ method, params }) {
      calls.push({ method, params })
      return methods[method](...params)
    },
  }
  t.mock.method(Date, 'now', () => time)
  return { provider, rows, transaction, receipt, calls }
}

test('preview, simulation, submission, reload and every receipt check stay on the original contract', async (t) => {
  const { provider, rows, receipt, transaction, calls } = wallet(t, previous)
  const preview = await shop.previewSweep(provider, rows)
  assert.equal(preview.transaction.to, previous)
  const storage = storageFor()
  const item = await shop.sendSweep(preview, { storage, active: () => true, approve: () => true })
  assert.equal(item.selfHub, previous)
  assert.ok(item.entries.every((entry) => entry.selfHub === previous && entry.paymentMode === 'direct'))
  assert.deepEqual(shop.pendingSweep(storage), item)
  for (const method of ['eth_estimateGas', 'eth_sendTransaction']) {
    const requests = calls.filter((call) => call.method === method)
    assert.equal(requests.length, method === 'eth_sendTransaction' ? 1 : 2)
    assert.ok(requests.every((call) => call.params[0].to === previous))
  }
  assert.ok(!JSON.stringify(calls).includes(HUB))
  assert.equal(await shop.verifySweep(provider, shop.pendingSweep(storage)), 'confirmed')
  for (const target of [transaction, receipt]) {
    target.to = HUB
    await assert.rejects(shop.verifySweep(provider, item), /交易信息/)
    target.to = previous
  }
  receipt.logs[0].topics[2] = word(HUB)
  assert.equal(await shop.verifySweep(provider, item), 'review')
  receipt.logs[0].topics[2] = word(previous)
  receipt.logs.at(-1).address = current
  assert.equal(await shop.verifySweep(provider, item), 'review')
  await assert.rejects(shop.forgetSweep(storage, { ...item, selfHub: current }), /待确认/)
  storage.value = JSON.stringify({ ...item, entries: item.entries.map((row) => ({ ...row, selfHub: current })) })
  assert.throws(() => shop.pendingSweep(storage), /存储/)
})

test('a change to another approved contract after preview or in the order list cannot reach the wallet', async (t) => {
  const { provider, rows, calls } = wallet(t)
  const preview = await shop.previewSweep(provider, rows)
  const changed = rows.map((row) => ({ ...row, selfHub: previous }))
  const count = calls.length
  await assert.rejects(shop.previewSweep(provider, changed, preview), /重新预览/)
  t.mock.method(globalThis, 'fetch', async () => Response.json({ rows: changed }))
  await assert.rejects(shop.checkManualOrders(rows, '/sweep'), /状态已变化/)
  assert.equal(calls.length, count)
})

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  get tagName() { return this.tag.toUpperCase() }
  set value(value) { this.textValue = String(value) }
  get value() { return this.textValue }
  getAttribute(key) { return this.attrs[key] }
  removeAttribute(key) { delete this.attrs[key] }
  showModal() { document.dialog = this }
  remove() { document.dialog = null }
  close(value) {
    this.returnValue = value
    this.events.close()
  }
  button(text) {
    const button = this.querySelectorAll('button').find((node) => node.textContent === text)
    assert.ok(button, text)
    return button
  }
  click() {
    assert.ok(!this.disabled)
    return this.events.click({ currentTarget: this })
  }
}

function page(t, data, ethereum) {
  const posts = []
  const ctx = {
    data: { shop: { treasury, paymentMode: 'direct' } }, sync() {},
    params: new URLSearchParams(data.rules ? { merchant: '1' } : {}),
  }
  const document = {
    createElement: (tag) => new Control(tag), createElementNS: (_, tag) => new Control(tag),
    body: new Control('body'), querySelector: () => null,
  }
  const window = { localStorage: storageFor(), ethereum }
  for (const [name, value] of Object.entries({ Node: Control, document, window })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else delete globalThis[name]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (options.method === 'GET') return Response.json(data)
    posts.push([path, JSON.parse(options.body)])
    return Response.json({ ok: true, version: 2 })
  })
  return { render: () => shop.sweepPage(ctx), document, posts }
}

test('manual lists separate the same market and treasury by hub, disable old exports and show the destination', async (t) => {
  const { rows, provider } = wallet(t)
  const { selfHub, ...legacy } = rows[0]
  const old = { ...rows[1], id: 'order_old', selfHub: previous }
  const ui = page(t, { rows: [{ ...legacy, id: 'order_legacy', paymentMode: 'hosted' }, ...rows, old] }, provider)
  const view = await ui.render()
  const groups = view.querySelectorAll('.panel').filter((node) => node.querySelector('fieldset'))
  assert.equal(groups.length, 3)
  for (const [index, hub] of [HUB, selfHub, previous].entries()) {
    const group = groups[index]
    assert.ok(group.textContent.includes(hub))
    group.button('全选本组').click()
    assert.equal(group.button('自托管参数').disabled, hub !== HUB)
    if (hub !== HUB) assert.match(group.textContent, /旧版 SelfSweep 不支持商家自有 Hub/)
  }
  const pending = groups[1].button('连接钱包并预览').click()
  await setImmediate()
  assert.ok(ui.document.dialog.textContent.includes(current))
  assert.ok(!ui.document.dialog.textContent.includes(HUB))
  ui.document.dialog.button('取消').click()
  await pending
  assert.deepEqual(ui.posts, [])
})

const key = 'admin_' + '7'.repeat(64)
function dashboard(patch) {
  const rule = {
    marketId: BSC_USDT.id, market: BSC_USDT, mode: 'auto', version: 1, minimum: '1', delayMinutes: 0,
    intervalMinutes: 0, maxGasPriceWei: '1000000', maxFeeWei: '5000000000000', dailyLimit: 3,
    signer: other, ...patch,
  }
  return {
    treasury, now: time, signer: { address: other, treasury, lastSeen: time }, rules: [rule],
    jobs: [{
      marketId: BSC_USDT.id, state: 'confirmed', hash, from: other, treasury, created: time - 100, updated: time,
      amount: '1', count: 1, feeWei: '1000000000000', selfHub: previous,
    }],
  }
}

test('a replaced hub shows the historical destination and starts a new review in observe mode', async (t) => {
  const ui = page(t, dashboard({ selfHub: current, hubChanged: true }))
  const view = await ui.render()
  assert.match(view.textContent, /归集合约已变更，自动调度已暂停/)
  for (const address of [current, previous]) assert.ok(view.textContent.includes(address))
  const form = view.field('merchant-rule')
  assert.equal(form.elements.namedItem('mode').value, 'observe')
  form.elements.namedItem('acknowledged').checked = true
  form.elements.namedItem('key').input(key)
  form.submit()
  assert.ok(ui.document.dialog.textContent.includes(current))
  assert.ok(!ui.document.dialog.textContent.includes(previous))
  assert.deepEqual(ui.posts, [])
  ui.document.dialog.button('确认仅观察').click()
  await setImmediate()
  assert.equal(ui.posts.length, 1)
  assert.equal(ui.posts[0][0], '/api/admin/merchant-sweep')
  assert.equal(ui.posts[0][1].selfHub, current)
  assert.equal(ui.posts[0][1].mode, 'observe')
})

test('disabled or mismatched hubs allow pausing but never activate a stale or unconfigured destination', async (t) => {
  const data = dashboard({ hubUnavailable: true })
  const ui = page(t, data)
  const view = await ui.render()
  assert.match(view.textContent, /本链归集合约不可用/)
  assert.equal(view.field('merchant-rule'), undefined)
  const form = view.field('merchant-pause')
  form.elements.namedItem('key').input(key)
  form.submit()
  ui.document.dialog.button('暂停并改为手动归集').click()
  await setImmediate()
  assert.deepEqual(ui.posts, [['/api/admin/merchant-sweep', {
    key, marketId: BSC_USDT.id, version: 1, treasury, mode: 'manual',
  }]])
  for (const patch of [{}, { selfHub: other }, { selfHub: previous }, { selfHub: current, hubUnavailable: true }]) {
    const state = shop.merchantState(dashboard(patch), { treasury })
    assert.ok(state.rules[0].hubUnavailable)
    assert.throws(() => shop.merchantRequest(state, state.rules[0], key, { mode: 'auto' }), /合约不可用/)
  }
})
