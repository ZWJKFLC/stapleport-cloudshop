import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPayment, issuePayment } from '../src/payment/index.js'
import { HUB } from '../src/payment/market.js'
import { blockAt, fixture, markets } from './market-fixture.js'

const modes = ['hosted', 'direct', 'delegated']
const invalid = { code: 'invalid_payment' }
const unavailable = { code: 'chain_unavailable' }
const [ethereum, tether, bsc, bscTether, base, arbitrum] = markets

for (const asset of markets) {
  for (const mode of modes) {
    test(asset.chainId + ' ' + asset.symbol + ' ' + mode + ' keeps the 0.1 floor and credits finalized funds only', async () => {
      const f = fixture(asset, mode)
      const due = asset.decimals === 6 ? '100000' : '100000000000000000'
      await assert.rejects(issuePayment({ ...f.request, amount: '0.099999' }, f.options), invalid)
      assert.equal(f.calls.length, 0)
      const issued = await f.issue()
      assert.deepEqual(issued.market, f.request.market)
      assert.notEqual(issued.market, f.request.market)
      assert.match(issued.collectId, /^[a-zA-Z0-9_]+\.[a-f0-9]{64}$/)
      assert.deepEqual(await f.issue(), issued)
      const initial = await f.check()
      assert.equal(initial.state, 'pending')
      assert.equal(initial.reason, undefined)
      f.pay(21).at(22)
      const waiting = await f.check()
      assert.equal(waiting.received, '0')
      assert.equal(waiting.state, mode === 'hosted' ? 'confirming' : 'pending')
      assert.ok(waiting.time < f.request.createdAt + 21000)
      f.at(1200)
      const paid = await f.check()
      assert.equal(paid.state, 'funded')
      assert.deepEqual(paid.verifiedFor, {
        ...issued.market, mode, hub: HUB,
        path: f.order.path, channel: f.request.channel, treasury: f.request.treasury,
      })
      assert.equal(waiting.verifiedFor, undefined)
      assert.equal(paid.received, due)
      assert.equal(paid.swept, '0')
      assert.equal(paid.time, f.request.createdAt + f.final * 1000)
      assert.equal(paid.blockHash, blockAt(f.final).hash)
      f.sweep(22)
      const collected = await f.check()
      assert.equal(collected.state, 'collected')
      assert.deepEqual(collected.verifiedFor, paid.verifiedFor)
      assert.equal(collected.received, due)
      assert.equal(collected.swept, due)
      assert.equal(collected.tx, mode === 'hosted' ? f.tx : undefined)
      assert.equal(collected.net, mode === 'hosted' ? String(BigInt(due) - 2n) : undefined)
      assert.deepEqual(await f.check({ verified: true }), collected)
      assert.equal(f.calls.some((url) => url.startsWith('https://collect.invalid/')), mode === 'hosted')
      assert.equal(f.reads.some(([m, p]) => m === 'eth_getBlockByNumber' && p[0] === 'latest'), asset.chainId !== 56)
      assert.ok(f.reads.every(([m, p]) => m !== 'eth_getBlockByNumber' || p[0] !== 'safe'))
      assert.deepEqual(f.errors, [])
    })
  }
}

test('a pre-opening finalized block never overrides a payment hint, expiry or conflicting funds', async () => {
  const f = fixture(base)
  f.order.expires_at.ms = f.request.createdAt + 180000
  await f.issue()
  f.at(120)
  assert.equal((await f.check()).state, 'pending')
  for (const patch of [
    { live_received: '1' },
    { live_received: undefined, status: 'funded' },
    { live_received: undefined, arrived: true },
    { live_received: undefined, funded_at: { ms: f.now } },
  ]) {
    const original = f.order
    f.order = { ...original, ...patch }
    const waiting = await f.check()
    assert.equal(waiting.state, 'confirming')
    assert.equal(waiting.reason, 'awaiting_finality')
    assert.equal(waiting.received, '0')
    assert.equal(waiting.verifiedFor, undefined)
    f.order = original
  }
  f.at(180)
  assert.equal((await f.check()).state, 'confirming')
  f.at(1200)
  assert.equal((await f.check()).state, 'expired')
  const g = fixture(arbitrum, 'direct')
  await g.issue()
  g.pay(-975).at(25)
  assert.equal((await g.check()).state, 'review')
  await assert.rejects(g.check({ verified: true }), unavailable)
  assert.deepEqual([...f.errors, ...g.errors], [])
})

test('explicit markets require an isolated transport or server opt-in', async () => {
  for (const mode of modes) {
    const f = fixture(ethereum, mode)
    for (const options of [
      {}, { fetch: null }, { fetch: globalThis.fetch }, { fetch: 'mock' },
      { ...f.options, testHub: '0x' + '2'.repeat(40) },
    ]) {
      await assert.rejects(issuePayment(f.request, options), { code: 'invalid_options' })
    }
    assert.equal(f.calls.length, 0)
    await f.issue()
    await assert.rejects(checkPayment(f.saved), { code: 'invalid_options' })
    await assert.rejects(checkPayment(f.saved, { fetch: globalThis.fetch }), { code: 'invalid_options' })
  }
})

test('unknown chains, native assets, EURC, wrong contracts, labels and scales fail before any requests', async () => {
  const f = fixture(ethereum)
  for (const market of [
    undefined, null, {}, { ...ethereum, chainId: '1' }, { ...ethereum, chainId: 123 },
    { ...ethereum, chainId: 8453 }, { ...ethereum, decimals: '6' }, { ...ethereum, decimals: 18 },
    { ...ethereum, token: bsc.token }, { ...ethereum, symbol: 'USDT' }, { ...ethereum, route: 'v3' },
    { ...ethereum, token: '0x' + '0'.repeat(40) },
    { chainId: 1, token: '0x1abaea1f7c830bd89acc67ec4af516284b1bc33c', decimals: 6 },
    { chainId: 8453, token: '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42', decimals: 6 },
  ]) {
    await assert.rejects(issuePayment({ ...f.request, market }, f.options), invalid)
  }
  await assert.rejects(issuePayment({ ...f.request, treasury: ethereum.token }, f.options), invalid)
  assert.equal(f.calls.length, 0)
  f.request.market.token = ethereum.token.toUpperCase()
  assert.equal((await f.issue()).market.token, ethereum.token)
})

test('saved terms bind the original chain and token, including verified orders and explicit BSC', async () => {
  for (const asset of [ethereum, bscTether]) {
    for (const mode of modes) {
      const f = fixture(asset, mode)
      await f.issue()
      const { market, ...withoutMarket } = f.saved
      const original = f.saved.collectId.split('.')[0]
      f.calls.length = 0
      await assert.rejects(checkPayment(withoutMarket, f.options), invalid)
      for (const verified of [false, true]) {
        for (const patch of [
          { market: base }, { market: tether }, { market: bsc }, { market: { ...market, decimals: 8 } },
          { collectId: original }, { collectId: f.saved.collectId + 'a' }, { expiresAt: f.saved.expiresAt + 1 },
          { channel: '4'.repeat(32) }, { amount: '0.100001' }, { createdAt: f.saved.createdAt - 1 },
          { address: '0x' + 'f'.repeat(40) }, { mode: mode === 'direct' ? 'delegated' : 'direct' },
        ]) {
          await assert.rejects(f.check({ ...patch, verified }), invalid)
        }
      }
      assert.deepEqual(f.calls, [])
    }
  }
})

test('hosted chain, contract, precision, ticker, and amount cannot be changed at issue or check', async () => {
  for (const patch of [
    { chain_id: 56 }, { expect_amount: '100000000000000000' },
    { token: { address: tether.token } }, { token: { decimals: 18 } }, { token: { is_native: true } },
    { token: { symbol: 'USDT' } },
  ]) {
    const f = fixture(ethereum)
    await f.issue()
    f.reads.length = 0
    Object.assign(f.order, { ...patch, token: { ...f.order.token, ...patch.token } })
    assert.equal((await f.check()).reason, 'order_mismatch')
    await assert.rejects(f.issue(), { code: 'order_mismatch' })
    assert.equal(f.reads.length, 0)
  }
})

test('explicit markets reject future creation times for local and hosted terms', async () => {
  for (const mode of modes) {
    const f = fixture(base, mode)
    await assert.rejects(issuePayment({ ...f.request, createdAt: f.now + 1 }, f.options), invalid)
    assert.deepEqual(f.calls, [])
    if (mode === 'hosted') {
      f.order.created_at.ms = f.now + 1
      await assert.rejects(f.issue(), { code: 'order_mismatch' })
      assert.deepEqual(f.reads, [])
    }
  }
})

test('the RPC must match the chain, token, precision, and pinned finalized block', async () => {
  for (const rewrite of [
    (m, p, v) => m === 'eth_chainId' ? '0x38' : v,
    (m, p, v) => m === 'eth_call' && p[0].data === '0x313ce567' ? '0x' + '12'.padStart(64, '0') : v,
    (m, p, v) => m === 'eth_call' && p[0].data.startsWith('0x25b9516b')
      ? v.replace(ethereum.token.slice(2), tether.token.slice(2)) : v,
    (m, p, v) => m === 'eth_getCode' && p[0] === ethereum.token ? '0x' : v,
  ]) {
    const f = fixture(ethereum, 'direct')
    await f.issue()
    f.rewrite = rewrite
    await assert.rejects(f.issue(), { code: 'invalid_evidence' })
    f.pay(21).at(1200)
    assert.equal((await f.check()).state, 'review')
    await assert.rejects(f.check({ verified: true }), unavailable)
    assert.deepEqual(f.errors, [])
  }
  const f = fixture(ethereum)
  await f.issue()
  let chainReads = 0
  f.rewrite = (m, p, v) => m === 'eth_chainId' && ++chainReads > 1 ? '0x38' : v
  assert.equal((await f.check()).state, 'review')
  f.rewrite = (m, p, v) => m === 'eth_getBlockByNumber' && p[0] === blockAt(f.final).number
    ? { ...v, hash: f.tx } : v
  await assert.rejects(f.check(), unavailable)
})

test('a stale latest block, excessive finality lag, future data or inverted tips stop payment', async () => {
  for (const asset of [ethereum, base, arbitrum]) {
    const f = fixture(asset)
    await f.issue()
    f.pay(21).at(1200)
    for (const [latest, finalized] of [
      [blockAt(1109), blockAt(200)], [blockAt(1200), blockAt(-601)],
      [blockAt(1201), blockAt(200)], [blockAt(1200), blockAt(1201)],
      [blockAt(1200), { ...blockAt(200), timestamp: blockAt(1201).timestamp }],
      [blockAt(1200), { ...blockAt(200), number: blockAt(1201).number }],
      [blockAt(1200), { ...blockAt(1200), hash: f.tx }],
      [blockAt(1200), { ...blockAt(200), hash: blockAt(1200).hash }],
      [null, blockAt(200)], [blockAt(1200), null],
    ]) {
      f.rewrite = (m, p, v) => m !== 'eth_getBlockByNumber' ? v
        : p[0] === 'latest' ? latest : p[0] === 'finalized' ? finalized : v
      await assert.rejects(f.check(), unavailable)
    }
    f.rewrite = null
    f.at(1200, 1800)
    f.tip = 1110
    assert.equal((await f.check()).state, 'confirming')
    f.at(1200, 0)
    assert.equal((await f.check()).state, 'funded')
    assert.deepEqual(f.errors, [])
  }
})

test('explicit BSC always requires fresh finalized data', async () => {
  for (const asset of [bsc, bscTether]) {
    const f = fixture(asset, 'direct')
    await f.issue()
    f.pay(21).at(1200, 91)
    await assert.rejects(f.check(), unavailable)
    f.at(1200, -1)
    await assert.rejects(f.check(), unavailable)
    f.at(1200, 90)
    assert.equal((await f.check()).state, 'funded')
    assert.ok(f.reads.every(([m, p]) => m !== 'eth_getBlockByNumber' || p[0] !== 'latest'))
  }
})

test('funds predating creation cannot be credited when the opening finalized tip was behind', async () => {
  for (const mode of modes) {
    const f = fixture(arbitrum, mode)
    await f.issue()
    f.pay(-1).at(999)
    assert.equal((await f.check()).state, 'review')
    f.at(1200)
    assert.equal((await f.check()).state, 'review')
    f.at(3000)
    assert.equal((await f.check()).state, 'review')
    const g = fixture(base, mode)
    await g.issue()
    g.pay(0).at(1200)
    assert.equal((await g.check()).state, 'funded')
    g.rewrite = (m, p, v) => m === 'eth_call' && p[1] === blockAt(-1).number ? null : v
    assert.equal((await g.check()).state, 'review')
    assert.deepEqual([...f.errors, ...g.errors], [])
  }
})

test('late finality never releases early, and payment at the cutoff is late on all three paths', async () => {
  for (const mode of modes) {
    const f = fixture(base, mode, '1.234567')
    await f.issue()
    f.at(1850)
    const waiting = await f.check()
    assert.equal(waiting.state, 'confirming')
    assert.equal(waiting.reason, 'awaiting_finality')
    f.at(3000)
    assert.equal((await f.check()).state, 'expired')
    for (const [second, expected] of [[1799, 'funded'], [1800, 'review']]) {
      const g = fixture(base, mode, '1.234567')
      await g.issue()
      g.pay(second).at(1850)
      assert.equal((await g.check()).state, 'confirming')
      g.at(3000)
      const result = await g.check()
      assert.equal(result.state, expected)
      if (expected === 'review') assert.equal(result.reason, 'late_payment')
      else {
        assert.equal(result.received, '1234567')
        assert.equal(result.time, g.saved.expiresAt - 1000)
        g.pay(1800, 1n)
        const extra = await g.check()
        assert.equal(extra.state, 'funded')
        assert.equal(extra.reason, 'additional_payment')
        assert.equal(extra.deadlineReceived, '1234567')
        assert.equal(extra.received, '1234568')
      }
      assert.deepEqual(g.errors, [])
    }
  }
})

test('delegated plain JSON-RPC applies base units and separates partial, excess and expired funds', async () => {
  for (const asset of [ethereum, bsc, arbitrum]) {
    for (const delta of [-1n, 1n]) {
      const f = fixture(asset, 'delegated', '0.100001')
      f.options.rpcUrl = 'https://rpc.vendor.org/evm'
      await f.issue()
      const expected = asset.decimals === 6 ? 100001n : 100001000000000000n
      f.pay(21, expected + delta).at(1200)
      const result = await f.check()
      assert.equal(result.received, String(expected + delta))
      assert.equal(result.state, delta < 0n ? 'partial' : 'review')
      f.at(3000)
      assert.equal((await f.check()).reason, delta < 0n ? 'underpaid' : 'overpaid')
      assert.deepEqual(f.errors, [])
    }
  }
})

test('a receipt from a different token or a non-final block cannot add merchant net or tx', async () => {
  const f = fixture(ethereum)
  await f.issue()
  f.pay(21).sweep(22).at(1200)
  const clean = structuredClone(f.receipt)
  for (const change of [
    (r) => { r.logs[0].address = tether.token },
    (r) => { r.logs[1].address = bscTether.token },
    (r) => { r.logs[2].topics[2] = '0x' + tether.token.slice(2).padStart(64, '0') },
    (r) => { r.blockNumber = blockAt(f.final + 1).number },
  ]) {
    f.receipt = structuredClone(clean)
    change(f.receipt)
    const result = await f.check()
    assert.equal(result.state, 'collected')
    assert.equal(result.net, undefined)
    assert.equal(result.tx, undefined)
  }
  assert.deepEqual(f.errors, [])
})
