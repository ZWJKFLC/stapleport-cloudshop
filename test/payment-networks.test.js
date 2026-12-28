import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPayment, issuePayment } from '../src/payment/index.js'
import { BSC_USDT, HUB, markets } from '../src/payment/market.js'
import { transport } from '../src/payment/transport.js'
import { blockAt, fixture, markets as expectedMarkets } from './market-fixture.js'

const endpoints = {
  1: 'https://ethereum-rpc.publicnode.com/',
  56: 'https://bsc-dataseed.bnbchain.org/',
  8453: 'https://base-rpc.publicnode.com/',
  42161: 'https://arb1.arbitrum.io/rpc',
}
const orders = 'https://api.stapleport.com/v1/orders'
const localOrders = 'https://collect.invalid/v1/orders'
const modes = ['direct', 'hosted', 'delegated']
const [ethereum, , bsc, , base, arbitrum] = expectedMarkets
const invalid = { code: 'invalid_payment' }
const disabled = { code: 'invalid_options' }
const offline = { code: 'chain_unavailable' }
const enabled = { enableMarkets: true }

function intercept(t, f) {
  const { mode, market: { chainId } } = f.request
  const calls = []
  t.mock.method(Date, 'now', () => f.now)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    if (url === orders || url.startsWith(orders + '/')) {
      return f.options.fetch(url.replace(orders, localOrders), init)
    }
    if (mode === 'delegated') return f.options.fetch(url, init)
    assert.equal(url, endpoints[chainId])
    return f.options.fetch('https://rpc-' + chainId + '.invalid/', init)
  })
  return calls
}

test('the fixed registry exposes only the seven V2 payment assets', () => {
  assert.equal(HUB, '0x16c171e909c29d86267150f004bdd26a6b0d2743')
  assert.equal(markets[0], BSC_USDT)
  assert.deepEqual(BSC_USDT, expectedMarkets[3])
  assert.equal(Object.isFrozen(markets), true)
  assert.ok(markets.every(Object.isFrozen))
  const byToken = (a, b) => a.token.localeCompare(b.token)
  assert.deepEqual([...markets].sort(byToken), [...expectedMarkets].sort(byToken))
})

test('the server switch is strict, isolated clients stay isolated and buyer overrides cannot select an endpoint', async (t) => {
  const f = fixture(base, 'hosted')
  const calls = intercept(t, f)
  for (const enableMarkets of [undefined, null, false, 1, '1', 'true', {}]) {
    await assert.rejects(issuePayment(f.request, { enableMarkets }), disabled)
  }
  await assert.rejects(issuePayment(f.request, Object.create(enabled)), disabled)
  for (const patch of [
    { fetch: globalThis.fetch }, { fetch: null }, { fetch: 'mock' }, { now: () => f.now }, { testHub: HUB },
  ]) {
    await assert.rejects(issuePayment(f.request, { ...enabled, ...patch }), disabled)
  }
  const { market, ...legacy } = f.request
  for (const patch of [
    { enableMarkets: true }, { rpcUrl: 'https://rpc.invalid/' }, { ordersUrl: 'https://orders.invalid/' },
    { chainId: 1 }, { token: bsc.token }, { testHub: HUB }, { hub: bsc.token }, { fetch: f.options.fetch },
  ]) {
    await assert.rejects(issuePayment({ ...f.request, ...patch }, enabled), invalid)
    await assert.rejects(issuePayment({ ...f.request, market: { ...market, ...patch } }, enabled), invalid)
  }
  for (const patch of [{ chainId: 8453 }, { chain_id: 8453 }, { token: base.token }, { marketId: 'base-usdc' }]) {
    await assert.rejects(issuePayment({ ...legacy, ...patch }, enabled), invalid)
  }
  await issuePayment(f.request, { ...enabled, ...f.options })
  assert.deepEqual(calls, [])
  assert.deepEqual(f.calls, [localOrders, ...Array(3).fill('https://rpc-8453.invalid/')])
})

test('only payment reads may reach the RPC and expired requests never reach Collect', async () => {
  const f = fixture(ethereum)
  const client = transport(f.options, 'hosted', ethereum)
  await assert.rejects(client.rpc([['eth_chainId', []], ['eth_estimateGas', []]]), invalid)
  await assert.rejects(client.rpc([]), invalid)
  f.at(1800)
  await assert.rejects(f.issue(), { code: 'channel_conflict' })
  assert.deepEqual(f.calls, [])
  f.at(20)
  for (const patch of [{ listed: true }, { listed: 'false' }, { listed: false, arrived: 'false' }]) {
    Object.assign(f.order, patch)
    await assert.rejects(f.issue(), { code: 'channel_conflict' })
  }
  assert.deepEqual(f.reads, [])
})

for (const asset of expectedMarkets) {
  test(asset.chainId + ' ' + asset.symbol + ' server paths enforce exact Collect units and pinned read-only RPCs', async (t) => {
    for (const mode of modes) {
      const f = fixture(asset, mode, '1.000001')
      const calls = intercept(t, f)
      const { chainId, decimals } = asset
      const rpcUrl = mode === 'delegated' ? f.options.rpcUrl : 'https://unused.invalid/'
      const options = { ...enabled, rpcUrl, ordersUrl: 'https://unused.invalid/', serviceToken: 'unused' }
      const expectedRpc = mode === 'delegated' ? rpcUrl : endpoints[chainId]
      delete f.order.live_received
      f.order.actual_amount = null
      f.order.executed = null
      f.order.funded_at = null
      f.order.listed = false
      const issued = await issuePayment(f.request, options)
      assert.deepEqual(issued.market, f.request.market)
      assert.equal(calls.length, mode === 'delegated' ? (chainId === 56 ? 10 : 11) : mode === 'hosted' ? 4 : 3)
      const saved = { ...f.request, ...issued }
      await assert.rejects(checkPayment(saved, { rpcUrl }), disabled)
      f.order.live_received = '0'
      f.pay(30).sweep(40).at(3000)
      f.order.actual_amount = f.order.live_received
      f.order.arrived = true
      f.order.live_balance = '0'
      const payment = await checkPayment(saved, options)
      assert.equal(payment.state, 'collected')
      assert.equal(payment.received, decimals === 6 ? '1000001' : '1000001000000000000')
      assert.equal(payment.verifiedFor.chainId, chainId)
      assert.equal(payment.verifiedFor.token, asset.token)
      assert.equal(payment.net, mode === 'hosted' ? f.net.toString() : undefined)
      assert.equal(payment.tx, mode === 'hosted' ? f.tx : undefined)
      const api = calls.filter(({ url }) => url !== expectedRpc).map(({ url }) => url)
      assert.deepEqual(api, mode === 'hosted' ? [orders, orders + '/TEST_ORDER?chain_id=' + chainId + '&fresh=1'] : [])
      for (const { init } of calls) {
        assert.equal(init.credentials, 'omit')
        assert.equal(init.redirect, 'manual')
        assert.deepEqual(Object.keys(init.headers).sort(), ['accept', 'content-type'])
      }
      assert.deepEqual(f.errors, [])
      t.mock.restoreAll()
    }
  })
}

test('delegated requests require a server URL and do not fall back after a redirect or wrong network', async (t) => {
  const f = fixture(arbitrum, 'delegated')
  const calls = intercept(t, f)
  for (const rpcUrl of [undefined, '', 'http://localhost', 'https://localhost/', 'https://rpc.invalid/']) {
    await assert.rejects(issuePayment(f.request, { ...enabled, rpcUrl }), { code: 'invalid_rpc_url' })
  }
  assert.deepEqual(calls, [])
  const rpcUrl = 'https://rpc.vendor.org/evm'
  f.options.rpcUrl = rpcUrl
  const send = f.options.fetch
  f.options.fetch = async () => new Response(null, { status: 302, headers: { Location: endpoints[56] } })
  await assert.rejects(issuePayment(f.request, { ...enabled, rpcUrl }), offline)
  f.options.fetch = send
  f.rewrite = (method, params, value) => method === 'eth_chainId' ? '0x38' : value
  await assert.rejects(issuePayment(f.request, { ...enabled, rpcUrl }), { code: 'invalid_evidence' })
  assert.deepEqual(calls.map(({ url }) => url), [rpcUrl, rpcUrl])
})

test('Collect rejection and quota errors never retry, switch payment modes or generate a local invoice', async () => {
  for (const [status, code] of [[400, 'collect_rejected'], [409, 'channel_conflict'], [429, 'collect_rate_limited']]) {
    const f = fixture(ethereum)
    const hits = []
    f.options.fetch = async (url) => {
      hits.push(url)
      return Response.json({ success: false }, { status, headers: { 'Retry-After': '73' } })
    }
    await assert.rejects(f.issue(), { code, ...(status === 429 ? { retryAfter: 73 } : {}) })
    assert.deepEqual(hits, [localOrders])
  }
  const f = fixture(ethereum)
  await f.issue()
  f.options.fetch = async () => new Response(null, { status: 429, headers: { 'Retry-After': '45' } })
  await assert.rejects(f.check(), { code: 'collect_rate_limited', retryAfter: 45 })
})

test('V2 orders reject a changed collection mode, baseline, expiry or creation time before RPC', async () => {
  for (const patch of [
    { collection_mode: 'manual' }, { collection_mode: 'auto' }, { received_base: '1' },
    { expires_at: { ms: 0 } }, { created_at: { ms: 1 } },
  ]) {
    const f = fixture(arbitrum)
    await f.issue()
    Object.assign(f.order, patch)
    f.reads.length = 0
    await assert.rejects(f.issue(), { code: 'order_mismatch' })
    assert.equal((await f.check()).reason, 'order_mismatch')
    assert.equal(f.reads.length, 0)
  }
})

function paced(asset, secondsPerBlock) {
  const f = fixture(asset, 'delegated')
  const origin = Number(blockAt(0).number)
  const at = f.at
  f.at = (second) => {
    at(second, asset.chainId === 56 ? 2 : 980)
    f.tip = Math.floor(f.tip / secondsPerBlock)
    f.final = Math.floor(f.final / secondsPerBlock)
    return f
  }
  f.rewrite = (method, params, value) => {
    if (method !== 'eth_getBlockByNumber') return value
    const height = Number(value.number) - origin
    const { timestamp } = blockAt(Math.floor(height * secondsPerBlock))
    return { ...value, timestamp, parentHash: blockAt(height - 1).hash }
  }
  return f.at(20)
}

test('delayed first checks prove both adjacent boundaries within a single delegated request budget', async () => {
  for (const asset of expectedMarkets) {
    const interval = { 1: 12, 56: 0.75, 8453: 2, 42161: 0.23 }[asset.chainId]
    const last = Math.ceil(1800 / interval) - 1
    const f = paced(asset, interval)
    await f.issue()
    f.pay(last).pay(last + 1, 1n).at(3601)
    f.calls.length = 0
    const result = await f.check()
    assert.equal(result.state, 'funded')
    assert.equal(result.reason, 'additional_payment')
    assert.equal(result.deadlineReceived, String(f.due))
    assert.equal(result.received, String(f.due + 1n))
    assert.equal(result.blockHash, blockAt(last).hash)
    assert.ok(f.calls.length <= 40)
    assert.deepEqual(f.errors, [])
    const late = paced(asset, interval)
    await late.issue()
    late.pay(last + 1).at(3601)
    assert.equal((await late.check()).reason, 'late_payment')
  }
})

test('an exhausted history budget cannot authorize delivery or release a reservation', async () => {
  const f = paced(arbitrum, 0.016)
  await f.issue()
  f.pay(100).at(3601)
  f.calls.length = 0
  const result = await f.check()
  assert.equal(result.state, 'review')
  assert.equal(result.verifiedFor, undefined)
  assert.ok(f.calls.length <= 40)
  assert.deepEqual(f.errors, [])
})

test('a lagging final block at opening never credits a prior deposit, including explicit BSC assets', async () => {
  for (const asset of expectedMarkets) {
    const f = fixture(asset, 'direct').at(1, 4)
    await f.issue()
    f.pay(-1).at(1200)
    const result = await f.check()
    assert.equal(result.state, 'review')
    assert.equal(result.reason, 'invalid_evidence')
    assert.equal(result.verifiedFor, undefined)
    assert.deepEqual(f.errors, [])
  }
})

test('a reorg at either boundary or a stale node during history reads stops delivery', async () => {
  for (const second of [-1, 0, 1799, 1800]) {
    const f = fixture(base, 'direct')
    await f.issue()
    f.pay(21).at(3000)
    const { number } = blockAt(second)
    let seen = 0
    f.rewrite = (method, params, value) =>
      method === 'eth_getBlockByNumber' && params[0] === number && ++seen > 1
        ? { ...value, hash: f.tx } : value
    await assert.rejects(f.check(), offline)
    assert.deepEqual(f.errors, [])
  }
  const f = fixture(arbitrum, 'hosted')
  await f.issue()
  f.pay(21).at(3000)
  f.rewrite = (method, params, value) =>
    method === 'eth_getBlockByNumber' && params[0] === blockAt(1800).number
      ? { ...value, parentHash: f.tx } : value
  await assert.rejects(f.check(), offline)
  f.rewrite = (method, params, value) => {
    if (method === 'eth_call' && params[1] === blockAt(-1).number) f.now += 91000
    return value
  }
  await assert.rejects(f.check(), offline)
  f.at(3000)
  let reads = 0
  f.rewrite = (method, params, value) => method === 'eth_chainId' && ++reads === 4 ? '0x38' : value
  assert.equal((await f.check()).state, 'review')
  assert.deepEqual(f.errors, [])
})

test('pruned history requires review and transient RPC limits remain retryable on both wire formats', async () => {
  for (const mode of ['direct', 'delegated']) {
    for (const second of [-1, 1799]) {
      const f = fixture(ethereum, mode)
      await f.issue()
      f.pay(21).at(3000)
      const send = f.options.fetch
      let limited = true
      f.options.fetch = async (url, init) => {
        const body = JSON.parse(init.body)
        const batch = Array.isArray(body) ? body : [body.request]
        const historical = ({ method, params }) =>
          method === 'eth_call' && params[1] === blockAt(second).number
        if (!batch.some(historical)) return send(url, init)
        if (limited) return new Response(null, { status: 429, headers: { 'Retry-After': '19' } })
        const error = { code: -32000, message: 'missing trie node' }
        if (mode === 'delegated') return Response.json({ success: false, error })
        return Response.json(batch.map(({ jsonrpc, id, ...call }) =>
          historical(call) ? { jsonrpc, id, error } : { jsonrpc, id, result: '0x1' }))
      }
      await assert.rejects(f.check(), { code: 'chain_rate_limited', retryAfter: 19 })
      limited = false
      const failed = await f.check()
      assert.equal(failed.state, 'review')
      assert.equal(failed.reason, second < 0 ? 'invalid_evidence' : 'deadline_unverified')
      assert.equal(failed.verifiedFor, undefined)
      f.options.fetch = send
      assert.equal((await f.check()).state, 'funded')
      assert.deepEqual(f.errors, [])
    }
  }
})

test('invalid receipt logs omit metadata while a changed chain or finalized block stops verification', async () => {
  const f = fixture(arbitrum, 'hosted')
  await f.issue()
  f.pay(21).sweep(25).at(1200)
  f.receipt.logs[0].blockNumber = blockAt(26).number
  const mismatch = await f.check()
  assert.equal(mismatch.state, 'collected')
  assert.equal(mismatch.tx, undefined)
  assert.equal(mismatch.net, undefined)
  f.receipt.logs[0].blockNumber = blockAt(25).number
  let loaded = false
  let count = 0
  f.rewrite = (method, params, value) => {
    if (method === 'eth_getTransactionReceipt') loaded = true
    return loaded && method === 'eth_chainId' && ++count === 2 ? '0x38' : value
  }
  await assert.rejects(f.check(), offline)
  assert.equal(count, 2)
  loaded = false
  f.rewrite = (method, params, value) => {
    if (method === 'eth_getTransactionReceipt') loaded = true
    return loaded && method === 'eth_getBlockByNumber' && params[0] === blockAt(f.final).number
      ? { ...value, hash: f.tx } : value
  }
  await assert.rejects(f.check(), offline)
  f.rewrite = null
  assert.equal((await f.check()).net, String(f.net))
  f.at(25, 0)
  assert.equal((await f.check()).net, String(f.net))
  assert.deepEqual(f.errors, [])
})
