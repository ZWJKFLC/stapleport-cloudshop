import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { HUB as SERVER_HUB, USDT as SERVER_USDT, pathFor } from '../src/payment/evm.js'
import {
  HUB,
  LEAN,
  USDT,
  SweepError,
  decimal,
  encodeSweep,
  matchTotals,
  settlement,
  sweepGroup,
  totalsCall,
  units,
} from '../public/admin/sweep-tx.js'
import { forgetSweep, pendingSweep, sendSweep } from '../public/admin/sweep-pending.js'
import { previewSweep, verifySweep } from '../public/admin/sweep-wallet.js'
import { refreshOrders, selfSweepConfig } from '../public/admin/sweep.js'

const digest = (text) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(text))).toString('hex')
const selector = (text) => digest(text).slice(0, 10)
const field = (number) => BigInt(number).toString(16).padStart(64, '0')
const topic = (number) => '0x' + field(number)
const integer = (value) => '0x' + value.toString(16)
const treasury = '0x' + 'b'.repeat(40)
const from = '0x' + 'c'.repeat(40)
const logic = '0x' + 'd'.repeat(40)
const blockHash = topic(10000)
const hash = topic(777)
const rows = ['1.000000000000000001', '2.5'].map((balance, i) => {
  const channel = String(i + 1).repeat(32)
  return {
    id: 'o_' + i,
    channel,
    path: pathFor(channel),
    treasury,
    address: '0x' + String(i + 1).repeat(40),
    balance,
    received: i ? '3.5' : balance,
    swept: i ? '1' : '0',
  }
})
const group = sweepGroup(rows)
const expected =
  '0x' +
  [
    32,
    1,
    32,
    64,
    4500000000000000001n,
    2,
    rows[0].path,
    USDT,
    rows[0].address,
    1000000000000000001n,
    0,
    1000000000000000001n,
    rows[1].path,
    USDT,
    rows[1].address,
    2500000000000000000n,
    1000000000000000000n,
    3500000000000000000n,
  ]
    .map(field)
    .join('')
const transfer = digest('Transfer(address,address,uint256)')
const lean = digest('LeanCollect(address,address,uint256,uint256,uint256,bytes32[])')
const blockNumber = '0x40'
const baseReceipt = { from, to: HUB, blockHash, transactionHash: hash, status: '0x1', blockNumber }
const log = (address, kind, a, b, data) => ({
  address,
  topics: [kind, topic(a), topic(b)],
  data,
  logIndex: '0x0',
  transactionHash: hash,
  blockHash,
  removed: false,
})
const receipt = {
  ...baseReceipt,
  logs: [
    ...rows.map((entry) => log(USDT, transfer, entry.address, HUB, topic(units(entry.balance)))),
    log(USDT, transfer, HUB, treasury, topic(group.total)),
    log(
      HUB,
      lean,
      treasury,
      USDT,
      '0x' + [group.total, group.total, 0, 128, 2, ...group.paths].map(field).join(''),
    ),
  ],
}
const transaction = {
  from,
  to: HUB,
  input: group.data,
  value: '0x0',
  hash,
  blockHash,
  blockNumber,
  chainId: '0x38',
}
const unsigned = { from, to: HUB, value: '0x0', data: group.data }
const readCall = new Map([
  [selector('Stapleport_version()'), topic(1)],
  [selector('decimals()'), topic(18)],
  [selector('logicOf(bytes4)') + LEAN.slice(2).padEnd(64, '0'), topic(logic)],
  [selector('treasury_settings(address)') + field(treasury), '0x' + field(0).repeat(5)],
  [
    selector('gettokensreceiveds(address,(address,bytes32[])[])') +
      [treasury, 64, 1, 32, USDT, 64, 2, ...group.paths].map(field).join(''),
    expected,
  ],
])

function wallet(overrides = {}) {
  const calls = []
  const mock = {
    eth_chainId: '0x38',
    eth_accounts: [from],
    eth_requestAccounts: [from],
    eth_getBlockByNumber: () => ({
      number: blockNumber,
      hash: blockHash,
      timestamp: integer(Math.floor(Date.now() / 1000)),
      gasLimit: integer(30000000),
    }),
    eth_getCode: (address) => ([logic, HUB, USDT].includes(address) ? '0xabcd' : '0x'),
    eth_getBalance: integer(10n ** 18n),
    eth_estimateGas: integer(200000),
    eth_gasPrice: integer(50000000),
    eth_call: ({ data }) => (data === group.data ? '0x' : readCall.get(data)),
    eth_sendTransaction: hash,
    eth_getTransactionReceipt: receipt,
    eth_getTransactionByHash: transaction,
    ...overrides,
  }
  return {
    calls,
    mock,
    count: (name) => calls.filter((call) => call.method === name).length,
    async request({ method, params }) {
      calls.push({ method, params })
      if (!Object.hasOwn(mock, method)) throw new Error('Denied method')
      return typeof mock[method] === 'function' ? mock[method](...params) : mock[method]
    },
  }
}

function submission(overrides = {}) {
  const store = new Map()
  const storage = {
    setItem: (key, value) => store.set(key, value),
    getItem: (key) => store.get(key) ?? null,
    removeItem: (key) => store.delete(key),
  }
  return { active: () => true, approve: async () => true, storage, ...overrides }
}

test('browser targets the payment hub and the precise zero-advance ABI', () => {
  assert.equal(HUB, SERVER_HUB)
  assert.equal(USDT, SERVER_USDT)
  assert.equal(LEAN, selector('collectLean(address,address,bytes32[],uint256,uint256,uint256)'))
  assert.equal(group.data, LEAN + [treasury, USDT, 192, 0, 0, 0, 2, ...group.paths].map(field).join(''))
  assert.equal(readCall.get(totalsCall(group)), expected)
  assert.doesNotThrow(() => matchTotals(group, expected))
  for (const data of [
    expected.slice(0, -1),
    expected + '0',
    expected.replace(field(USDT), field(from)),
    '0x',
  ]) {
    assert.throws(() => matchTotals(group, data), SweepError)
  }
  assert.equal(decimal(group.total), '3.500000000000000001')
  assert.equal(decimal(units('1000000.01000')), '1000000.01')
  assert.equal(decimal(units('0')), '0')
  assert.deepEqual(selfSweepConfig(rows), {
    TREASURY: treasury,
    CHAIN_IDS: '56',
    CHANNEL_ORDERS: rows.map((row) => row.channel).join(','),
  })
})

test('reject malformed, duplicated, mixed-treasury, oversized and empty batches', () => {
  for (const val of ['', null, 50, '01', '1.', '1e10', '0.0000000000000000001', '9'.repeat(60)]) {
    assert.throws(() => units(val), SweepError)
  }
  for (const target of [HUB, USDT, '0x' + '0'.repeat(40), '0x3', 123]) {
    assert.throws(() => encodeSweep(target, group.paths), SweepError)
  }
  for (const paths of [
    [],
    [topic(0)],
    [topic(1), topic(1)],
    Array.from({ length: 11 }, (_, i) => topic(i + 1)),
  ]) {
    assert.throws(() => encodeSweep(treasury, paths), SweepError)
  }
  for (const invalid of [
    { treasury: from },
    { path: rows[0].path },
    { balance: '0', received: '1' },
    { id: 'x/../y' },
    { balance: '3' },
    { swept: '0' },
    { address: rows[0].address },
    { id: rows[0].id },
  ])
    assert.throws(() => sweepGroup([rows[0], { ...rows[1], ...invalid }]), SweepError)
  assert.throws(() => selfSweepConfig([{ ...rows[0], channel: 'unexpected,entry' }]), SweepError)
})

test('read-only preview estimates the exact request, then requires approval, resimulates and records one hash', async () => {
  const provider = wallet()
  const plan = await previewSweep(provider, rows)
  assert.equal(plan.fee, 12000000000000n)
  assert.equal(plan.estimate, 200000n)
  assert.equal(provider.count('eth_sendTransaction'), 0)
  const cancelled = submission({ approve: () => false })
  assert.equal(await sendSweep(plan, cancelled), null)
  assert.equal(provider.count('eth_sendTransaction'), 0)
  const options = submission()
  provider.mock.eth_sendTransaction = (tx) => {
    assert.equal(pendingSweep(options.storage)?.hash, null)
    assert.deepEqual(tx, { ...unsigned, gasPrice: integer(50000000), gas: integer(240000), chainId: '0x38' })
    return hash
  }
  const item = await sendSweep(plan, options)
  assert.equal(provider.count('eth_requestAccounts'), 1)
  assert.equal(provider.count('eth_estimateGas'), 2)
  const simulations = provider.calls.filter(
    (call) => call.method === 'eth_call' && call.params[0].data === group.data,
  )
  assert.equal(simulations.length, 2)
  for (const sim of simulations) assert.deepEqual(sim.params, [plan.transaction, blockNumber])
  assert.deepEqual(pendingSweep(options.storage), item)
  assert.equal(item.hash, hash)
  await assert.rejects(sendSweep(plan, options), /待确认/)
  assert.equal(provider.count('eth_sendTransaction'), 1)
  assert.equal(await verifySweep(provider, item), 'confirmed')
  await forgetSweep(options.storage, item)
  assert.equal(pendingSweep(options.storage), null)
})

test('chain, account, implementation, permission, gas, stale head and simulation failures never reach signing', async () => {
  const changedView =
    (key, result) =>
    ({ data }) =>
      data.startsWith(key) ? result : readCall.get(data)
  for (const overrides of [
    { eth_chainId: '0x1' },
    { eth_accounts: [treasury] },
    { eth_getBalance: '0x0' },
    { eth_getCode: '0x00' },
    { eth_gasPrice: '0x0' },
    { eth_estimateGas: '0x1' },
    { eth_getBlockByNumber: { number: '0x10', hash, timestamp: '0x10' } },
    { eth_call: changedView('0x9ccfa66f', topic(0)) },
    { eth_call: changedView('0x313ce567', topic(6)) },
    { eth_call: changedView('0x4b1dcfeb', '0x' + field(0).repeat(4) + field(logic)) },
    { eth_call: changedView('0x25b9516b', expected.replace(field(rows[0].address), field(from))) },
    { eth_call: changedView(LEAN, '0x00') },
    {
      eth_estimateGas: () => {
        throw new Error('sensitive provider payload')
      },
    },
  ]) {
    const provider = wallet(overrides)
    await assert.rejects(
      previewSweep(provider, rows),
      (error) => error instanceof SweepError && !/sensitive/.test(error.message),
    )
    assert.equal(provider.count('eth_sendTransaction'), 0)
  }
})

test('signing is blocked if fees rise, the account changes, balances drift or the view closes', async () => {
  for (const change of [
    { eth_gasPrice: integer(60000000) },
    { eth_estimateGas: integer(300000) },
    { eth_accounts: [treasury] },
    { eth_chainId: '0x10' },
    { eth_call: () => '0x' },
    { eth_getCode: '0x' },
    null,
  ]) {
    const provider = wallet()
    const plan = await previewSweep(provider, rows)
    let active = true
    const options = submission({
      approve() {
        if (change) Object.assign(provider.mock, change)
        else active = false
        return true
      },
      active: () => active,
    })
    await assert.rejects(sendSweep(plan, options), SweepError)
    assert.equal(provider.count('eth_sendTransaction'), 0)
    assert.equal(pendingSweep(options.storage), null)
  }
})

test('ambiguous sends hold the lock, explicit wallet rejection clears it, storage failures stop signing', async () => {
  for (const reply of [
    null,
    '',
    '0x',
    topic(0),
    () => {
      throw new Error('connection reset')
    },
  ]) {
    const provider = wallet({ eth_sendTransaction: reply })
    const options = submission()
    const plan = await previewSweep(provider, rows)
    const item = await sendSweep(plan, options)
    assert.equal(item.hash, null)
    assert.equal(pendingSweep(options.storage).hash, null)
    await assert.rejects(sendSweep(plan, options), /待确认/)
    assert.equal(provider.count('eth_sendTransaction'), 1)
  }
  const provider = wallet({
    eth_sendTransaction: () => {
      throw { code: 4001 }
    },
  })
  const options = submission()
  const plan = await previewSweep(provider, rows)
  await assert.rejects(sendSweep(plan, options), /取消交易/)
  assert.equal(pendingSweep(options.storage), null)
  options.storage.setItem = () => {
    throw new Error('quota')
  }
  await assert.rejects(sendSweep(plan, options), /存储/)
  assert.equal(provider.count('eth_sendTransaction'), 1)
})

test('second click and another browser tab holding the lock cannot request a second transaction', async () => {
  const provider = wallet()
  const plan = await previewSweep(provider, rows)
  const options = submission()
  const [a, b] = await Promise.allSettled([sendSweep(plan, options), sendSweep(plan, options)])
  assert.equal(a.status, 'fulfilled')
  assert.equal(b.status, 'rejected')
  const locked = submission({ locks: { request: (key, props, action) => action(null) } })
  await assert.rejects(sendSweep(plan, locked), /待确认/)
  assert.equal(provider.count('eth_sendTransaction'), 1)
})

test('even a temporary change of chain, account or connection during review invalidates the preview', async () => {
  const provider = Object.assign(new EventEmitter(), wallet())
  const plan = await previewSweep(provider, rows)
  for (const event of ['chainChanged', 'accountsChanged', 'disconnect']) {
    const action = submission({
      approve() {
        provider.emit(event)
        return true
      },
    })
    await assert.rejects(sendSweep(plan, action), /重新预览/)
    assert.equal(provider.eventNames().length, 0)
    assert.equal(provider.count('eth_sendTransaction'), 0)
    assert.equal(pendingSweep(action.storage), null)
  }
})

test('failed post-broadcast storage updates still expose the hash and keep the previous lock', async () => {
  const provider = wallet()
  const plan = await previewSweep(provider, rows)
  const options = submission()
  const write = options.storage.setItem
  options.storage.setItem = (key, value) => {
    if (JSON.parse(value).hash) throw new Error('quota')
    write(key, value)
  }
  const item = await sendSweep(plan, options)
  assert.equal(item.hash, hash)
  assert.equal(item.unrecorded, true)
  assert.equal(pendingSweep(options.storage).hash, null)
  await assert.rejects(sendSweep(plan, options), /待确认/)
  assert.equal(provider.count('eth_sendTransaction'), 1)
})

test('receipts require the exact paths, each channel transfer, full treasury credit and zero helper payment', async () => {
  assert.equal(settlement(receipt, group), 'confirmed')
  assert.equal(settlement({ ...receipt, logs: [] }, group), 'empty')
  assert.equal(settlement({ ...receipt, status: '0x0' }, group), 'reverted')
  for (const mutate of [
    (logs) => logs.shift(),
    (logs) => logs.splice(2, 1),
    (logs) => logs.push(logs[3]),
    (logs) => {
      logs[0].data = topic(1)
    },
    (logs) => {
      logs[2].topics[2] = topic(from)
    },
    (logs) => {
      logs[3].address = logic
    },
    (logs) => {
      logs[3].topics[2] = topic(logic)
    },
    (logs) => {
      logs[3].data = logs[3].data.replace(field(rows[0].path), field(hash))
    },
    (logs) => {
      logs[3].data = logs[3].data.slice(0, 130) + field(1) + logs[3].data.slice(194)
    },
  ]) {
    const copy = structuredClone(receipt)
    mutate(copy.logs)
    assert.equal(settlement(copy, group), 'review')
  }
})

test('unfinalized or mismatched receipts cannot produce a confirmed result', async () => {
  const item = { from, hash, entries: group.entries }
  assert.equal(await verifySweep(wallet({ eth_getTransactionReceipt: null }), item), 'pending')
  assert.equal(
    await verifySweep(wallet({ eth_getTransactionReceipt: { ...receipt, blockNumber: '0x41' } }), item),
    'pending',
  )
  for (const change of [
    { eth_chainId: '0xaa' },
    { eth_getTransactionByHash: { ...transaction, input: '0x' } },
    { eth_getTransactionByHash: { ...transaction, chainId: '0x1' } },
    { eth_getTransactionByHash: { ...transaction, value: '0x1' } },
    { eth_getTransactionReceipt: { ...receipt, blockHash: hash } },
    { eth_getTransactionReceipt: { ...receipt, from: treasury } },
  ])
    await assert.rejects(verifySweep(wallet(change), item), SweepError)
})

test('order refresh never has more than two in flight and stops above the batch limit', async () => {
  const records = Array.from({ length: 10 }, (_, i) => ({ id: 'record_' + i }))
  let active = 0
  let peak = 0
  const calls = []
  await refreshOrders(records, async (path, body) => {
    calls.push([path, body])
    peak = Math.max(peak, ++active)
    await new Promise((resolve) => setImmediate(resolve))
    active--
  })
  assert.equal(peak, 2)
  assert.deepEqual(
    calls,
    records.map((r) => ['/orders/' + r.id + '/refresh', {}]),
  )
  await assert.rejects(refreshOrders([...records, rows[0]], assert.fail), SweepError)
  const settled = []
  await assert.rejects(
    refreshOrders(records, async (path) => {
      if (path.includes('record_0')) throw new Error('offline')
      await new Promise((resolve) => setImmediate(resolve))
      settled.push(path)
    }),
    /offline/,
  )
  assert.deepEqual(settled, ['/orders/record_1/refresh'])
})
