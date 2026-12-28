import assert from 'node:assert/strict'
import test from 'node:test'
import { BSC_USDT, marketCatalog } from '../public/admin/sweep-markets.js'
import { merchantRpc } from '../src/merchant/rpc.js'
import { merchantTick, submitPrepared } from '../src/merchant/runner.js'
import { directRpc } from '../src/payment/transport.js'
import { addr, fee, fixture, gas, price, treasury, word } from './merchant-tx-fixture.js'

const lease = 'a3'.repeat(16)
const hash = word(345)
const raw = '0xff'
const override = 'https://merchant.example.org/custom'
const metadata = (from) => ({
  hash, from, nonce: '3', gas: String(gas), gasPriceWei: String(price), feeWei: String(fee), extraWei: '0',
})
const reply = (id, result) => ({ jsonrpc: '2.0', id, result })
const failure = { state: 'waiting', reason: 'rpc' }

function store(market = BSC_USDT, mode = 'direct') {
  const { input, mock, from: address } = fixture(market, 2, mode)
  const { rows, now, maxGasPriceWei, maxFeeWei } = input
  const task = {
    state: 'prepare', lease, mode: 'observe', treasury, rows, maxGasPriceWei, maxFeeWei,
    marketId: market.id, chainId: market.chainId,
  }
  const messages = []
  const requests = []
  const env = {
    ['SWEEP_PRIVATE_KEY']: input.privateKey,
    SWEEP_TREASURY: treasury,
    SHOP_QUEUE: {
      async exchange(message) {
        messages.push(message)
        return message.op === 'pull' ? task : { ok: true }
      },
    },
  }
  async function fetch(url, init) {
    const batch = JSON.parse(init.body)
    requests.push({ url, init, batch })
    return Response.json(batch.map(({ id, method, params }) => reply(id, mock[method](...params))).reverse())
  }
  const tick = (send = fetch) => merchantTick(env, { now, fetch: send })
  return { env, task, address, messages, requests, tick, mock }
}

test('the signer only pulls with its public gas address and configured treasury', async () => {
  const { env, address, task, messages } = store()
  task.state = 'idle'
  const access = new Set()
  const result = await merchantTick(new Proxy(env, {
    get(target, field) {
      access.add(field)
      return target[field]
    },
  }))
  assert.deepEqual(result, { state: 'idle' })
  assert.deepEqual(access, new Set(['SWEEP_PRIVATE_KEY', 'SWEEP_TREASURY', 'SHOP_QUEUE']))
  assert.deepEqual(messages, [{ op: 'pull', address, treasury }])
  for (const [fields, reason] of [
    [{ ['SWEEP_PRIVATE_KEY']: 'private configuration' }, 'gas_key'],
    [{ SWEEP_TREASURY: '' }, 'invalid_treasury'],
    [{ SWEEP_TREASURY: address }, 'gas_wallet'],
  ]) assert.deepEqual(await merchantTick({ ...env, ...fields }), { state: 'waiting', reason })
  assert.equal(messages.length, 1)
})

test('untrusted queue messages and exceptions cannot control the response or disclose their contents', async () => {
  const { env, task, tick, messages, requests } = store()
  task.reason = 'private details'
  task.state = 'idle'
  assert.deepEqual(await tick(), { state: 'idle' })
  task.state = 'waiting'
  assert.deepEqual(await tick(), failure)
  for (const reason of ['interval', 'delay', 'minimum', 'daily_limit', 'treasury_changed', 'signer_changed', 'simulated']) {
    task.reason = reason
    assert.deepEqual(await tick(), { state: 'waiting', reason })
  }
  task.state = 'unexpected'
  assert.deepEqual(await tick(), failure)
  task.state = 'prepare'
  task.lease = 'not a lease'
  assert.deepEqual(await tick(), failure)
  assert(messages.every(({ op }) => op === 'pull'))
  env.SHOP_QUEUE.exchange = () => { throw Object.assign(Error('private details'), { code: 'fee_cap' }) }
  assert.deepEqual(await tick(), failure)
  assert.equal(requests.length, 0)
})

test('both local payment modes simulate every market over direct JSON-RPC and keep the key out of messages', async () => {
  for (const market of marketCatalog) {
    for (const mode of ['direct', 'delegated']) {
      const { env, task, tick, address, requests, messages } = store(market, mode)
      Object.assign(task, { sign: true, rpcUrl: 'https://untrusted.example.org/', to: addr(13), data: '0xbad' })
      if (mode === 'delegated') env['SWEEP_RPC_URL_' + market.chainId] = override
      const result = await tick()
      assert(!JSON.stringify({ result, requests, messages }).includes(env.SWEEP_PRIVATE_KEY))
      assert.deepEqual(result, { state: 'simulated' })
      assert.deepEqual(messages, [
        { op: 'pull', address, treasury },
        { op: 'wait', address, treasury, lease, reason: 'simulated' },
      ])
      assert(requests.some(({ batch }) => batch.length === 1))
      for (const { url, init, batch } of requests) {
        assert.equal(url, mode === 'delegated' ? override : directRpc(market.chainId))
        assert.equal(init.method, 'POST')
        assert.equal(init.redirect, 'manual')
        assert.equal(init.credentials, 'omit')
        assert.equal(init.headers['content-type'], 'application/json')
        assert(init.signal instanceof AbortSignal)
        assert(Array.isArray(batch) && batch.length > 0 && batch.length <= 10)
        batch.forEach((item, index) => {
          assert.equal(item.jsonrpc, '2.0')
          assert.equal(item.id, index)
          assert(!item.method.startsWith('eth_send'))
        })
      }
    }
  }
})

test('missing or mismatched task scope is rejected before contacting any node', async () => {
  for (const [modify, reason] of [
    [(job) => { job.mode = 'invalid' }, 'invalid_rows'],
    [(job) => { job.treasury = addr(22) }, 'invalid_treasury'],
    [(job) => { job.rows[1].treasury = addr(22) }, 'invalid_treasury'],
    [(job) => { job.marketId = marketCatalog[1].id }, 'invalid_rows'],
    [(job) => { job.chainId = 1 }, 'invalid_rows'],
    [(job) => { job.rows[1].market = marketCatalog[1] }, 'invalid_rows'],
    [(job) => { delete job.rows[1].market }, 'invalid_rows'],
    [(job) => { job.rows[1].paymentMode = 'hosted' }, 'invalid_rows'],
    [(job) => { job.rows = [] }, 'invalid_rows'],
    [(job) => { job.maxFeeWei = null }, 'invalid_limits'],
  ]) {
    const { task, tick, messages, requests, address } = store()
    modify(task)
    assert.deepEqual(await tick(), { state: 'waiting', reason })
    assert.equal(requests.length, 0)
    assert.deepEqual(messages, [
      { op: 'pull', address, treasury },
      { op: 'wait', address, treasury, lease, reason },
    ])
  }
})

test('low gas balance, expensive gas and a small fee budget preserve the lease as waiting', async () => {
  for (const reason of ['insufficient_gas', 'fee_cap', 'gas_price']) {
    const { task, tick, mock, messages, requests } = store()
    if (reason === 'gas_price') task.maxGasPriceWei = '1'
    if (reason === 'fee_cap') task.maxFeeWei = '1'
    if (reason === 'insufficient_gas') mock.eth_getBalance = () => '0x0'
    assert.deepEqual(await tick(), { state: 'waiting', reason })
    assert.equal(messages[1].reason, reason)
    assert.deepEqual(messages.map((item) => item.op), ['pull', 'wait'])
    assert(requests.length > 0)
    assert(requests.every(({ batch }) => !batch.some(({ method }) => method.startsWith('eth_send'))))
  }
})

test('invalid, non-independent and redirected RPC endpoints never fall back or forward private errors', async () => {
  for (const value of ['https://api.stapleport.com/api/rpc', 'https://stapleport.com/', 'http://merchant.example.org/',
    'https://127.0.0.1/', 'https://merchant.example.org/?key=example', 'https://name@merchant.example.org/']) {
    const { env, requests, tick, messages } = store()
    env.SWEEP_RPC_URL_56 = value
    assert.deepEqual(await tick(), failure)
    assert.equal(requests.length, 0)
    assert.equal(messages[1].reason, 'rpc')
  }
  for (const response of [
    { status: 200, redirected: true }, { status: 200, url: override }, { status: 302 }, { status: 429 },
    { status: 503 }, { status: 200, json: () => { throw Error('private error') } },
  ]) {
    const { tick, messages } = store()
    let calls = 0
    assert.deepEqual(await tick(async () => { calls++; return response }), failure)
    assert.equal(calls, 1)
    assert.equal(messages[1].reason, 'rpc')
  }
  const { tick } = store()
  assert.deepEqual(await tick(async () => { throw new DOMException('private endpoint', 'TimeoutError') }), failure)
})

test('strict RPC batching rejects malformed, duplicated, missing or ambiguous responses', async () => {
  const requests = [['eth_chainId', []], ['eth_gasPrice', []]]
  const first = reply(0, '0x38')
  const second = reply(1, '0x42')
  for (const data of [
    first, [first], [first, first], [first, second, second], [first, null], [first, {}],
    [first, reply('1', '0x42')], [first, reply(2, '0x42')], [first, reply(-1, '0x42')],
    [first, { ...second, error: 'private response' }], [first, { ...second, jsonrpc: '1.0' }],
    [first, reply(1, null)], [first, reply(1, undefined)], [first, { ...second, success: false }],
  ]) {
    const { rpc } = merchantRpc(56, override, async () => Response.json(data))
    await assert.rejects(rpc(requests), { code: 'rpc', message: 'rpc' })
  }
  const { rpc } = merchantRpc(56, undefined, async () => Response.json([second, first]))
  assert.deepEqual(await rpc(requests), ['0x38', '0x42'])
  for (const calls of [[], null, [null], [['eth_sendRawTransaction', [raw]]], Array(11).fill(requests[0])])
    await assert.rejects(rpc(calls), { code: 'rpc' })
})

test('only an affirmative commit allows submission, and the queue never receives the raw bytes', async () => {
  const address = addr(500)
  const details = metadata(address)
  const tx = { ...details, raw }
  for (const result of [null, {}, Error('private database details'), { ok: 1 }, { ok: 'true' }, Object.create({ ok: true }),
    { ok: false, reason: 'private' }, { ok: false, reason: 'merchant_changed' }]) {
    const operations = []
    const exchange = async (message) => {
      operations.push(message)
      if (result instanceof Error) throw result
      return result
    }
    const identity = { address, treasury, queue: { exchange } }
    const broadcast = async () => { operations.push('broadcast') }
    const outcome = await submitPrepared({ lease, tx, identity, broadcast })
    assert.deepEqual(outcome, result?.reason === 'merchant_changed'
      ? { state: 'waiting', reason: 'merchant_changed' } : failure)
    assert.deepEqual(operations, [{ op: 'commit', address, treasury, lease, tx: details }])
  }
})

test('a single send follows the durable hash and always finishes pending, even with an unknown response', async () => {
  const address = addr(500)
  const details = metadata(address)
  const tx = { ...details, raw }
  for (const [response, success] of [
    [() => Response.json([reply(0, hash)]), true],
    [() => Response.json([reply(0, word(346))]), false],
    [() => Response.json(reply(0, hash)), false],
    [() => Response.json([{ ...reply(0, hash), error: 'private response' }]), false],
    [() => new Response(null, { status: 503 }), false],
    [() => { throw Error('private broadcast error') }, false],
  ]) {
    const operations = []
    const exchange = async (message) => {
      operations.push(message)
      if (message.op === 'commit') return { ok: true }
      throw Error('private finish error')
    }
    const identity = { address, treasury, queue: { exchange } }
    const { broadcast } = merchantRpc(56, override, async (url, init) => {
      operations.push({ url, request: JSON.parse(init.body) })
      return response()
    })
    const result = await submitPrepared({ lease, tx, identity, broadcast })
    const reason = success ? 'submitted' : 'broadcast_unknown'
    assert.deepEqual(result, success ? { state: 'submitted', hash } : { state: 'pending', hash, reason })
    assert.deepEqual(operations, [
      { op: 'commit', address, treasury, lease, tx: details },
      { url: override, request: [{ jsonrpc: '2.0', id: 0, method: 'eth_sendRawTransaction', params: [raw] }] },
      { op: 'finish', address, treasury, lease, hash, state: 'pending', reason },
    ])
  }
})

test('on restart the original hash is checked once per tick, without another estimate, commit or send', async () => {
  const { task, tick, messages, requests, address, mock } = store()
  Object.assign(task, { state: 'receipt', ...metadata(address), raw, mode: 'auto' })
  assert.deepEqual(await tick(), { state: 'pending', hash })
  mock.eth_getTransactionReceipt = () => { throw Error('private node error') }
  assert.deepEqual(await tick(), { state: 'pending', hash, reason: 'rpc' })
  mock.eth_getTransactionReceipt = () => ({ transactionHash: word(33) })
  assert.deepEqual(await tick(), { state: 'review', hash })
  assert.equal(requests.length, 3)
  for (const { batch } of requests) {
    assert.deepEqual(batch.map(({ method }) => method),
      ['eth_chainId', 'eth_getBlockByNumber', 'eth_getBlockByNumber', 'eth_getTransactionReceipt'])
    assert.deepEqual(batch.at(-1).params, [hash])
  }
  assert.deepEqual(messages.map(({ op }) => op), ['pull', 'finish', 'pull', 'finish', 'pull', 'finish'])
  assert.deepEqual(messages.filter(({ op }) => op === 'finish'), ['pending', 'rpc', 'review'].map((reason) => ({
    op: 'finish', address, treasury, hash, lease, state: reason === 'review' ? 'review' : 'pending', reason,
  })))
})

test('receipt scope cannot switch signers, change markets or carry an unverified hash into a report', async () => {
  const { task, tick, messages, requests, address } = store()
  Object.assign(task, { state: 'receipt', ...metadata(addr(333)) })
  assert.deepEqual(await tick(), { state: 'review', hash, reason: 'invalid_record' })
  Object.assign(task, { from: address, marketId: marketCatalog[1].id })
  assert.deepEqual(await tick(), { state: 'review', hash, reason: 'invalid_rows' })
  task.hash = 'private details'
  assert.deepEqual(await tick(), { state: 'waiting', reason: 'invalid_record' })
  assert.deepEqual(messages.map(({ op }) => op), ['pull', 'finish', 'pull', 'finish', 'pull'])
  assert.equal(requests.length, 0)
})
