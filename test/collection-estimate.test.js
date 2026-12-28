import test from 'node:test'
import assert from 'node:assert/strict'
import { marketCatalog } from '../src/markets.js'
import { error, merchant, store } from './shop-fixture.js'

const path = '/api/admin/collection/estimate'
const second = 1800000000
const clock = () => second * 1000
const sample = (m, extra = {}) => ({ marketId: m.id, amount: '0.10', maxFee: '0.02', minNet: '0.08', maxBps: 150, ...extra })

function simulation(m) {
  const units = (micro) => String(BigInt(micro) * 10n ** BigInt(m.decimals - 6))
  return {
    success: true, chain_id: m.chainId, amount: units(100000),
    token: { address: m.token, symbol: m.symbol, decimals: m.decimals },
    threshold: { ok: true, reason: 'ok', min_amount: '0' },
    auto_collect: {
      ok: false, reason: 'below_threshold', min_amount: '0.378', share_bps: 150, quoted_at: new Date(clock()).toISOString(),
    },
    collection_preview: {
      status: 'quoted', advisory: true, chain_id: m.chainId, token: m.token, decimals: m.decimals,
      amount: units(100000), block: 456, rule_version: 21, quoted_at: second - 30, expires_at: second + 30,
      gas_units: '620000', gas_price_wei: '50000000', extra_fee_wei: m.chainId === 8453 ? '100' : '0',
      ...(m.chainId === 42161 && {
        extra_fee_wei: '50000000000', l1_fee_wei: '50000000000', l1_source: 'arbGasInfoEstimate', l1_gas: '1000',
      }),
      cost: units(5000), reserve: units(100), markup: units(1000), total_fee: units(6100),
      min_gross: units(100000), min_net: units(81000), max_fee: units(15000),
    },
  }
}

async function testShop(t, mode = 'hosted') {
  const service = { requests: [], respond: () => { throw new Error('offline') } }
  const s = await store(t, { options: { clock, payment: { now: clock, async fetch(url, params) {
    service.requests.push([url, params])
    return service.respond()
  } } } })
  await s.open(merchant({ paymentMode: mode }))
  return { s, service, check: (data) => s.admin('collection/estimate', data) }
}

for (const m of marketCatalog) {
  test(m.id + ' distinguishes the current auto threshold from a capped advisory estimate', async (t) => {
    const { s, service, check } = await testShop(t)
    const published = simulation(m)
    service.respond = () => Response.json(published)
    const response = await check(sample(m))
    assert.equal(service.requests.length, 1)
    const [[href, params]] = service.requests
    const url = new URL(href)
    assert.equal(url.origin + url.pathname, 'https://collect.invalid/v1/estimate')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      view: 'collection_quote', chain_id: String(m.chainId), token: m.token, amount: '0.1',
    })
    assert.equal([...url.searchParams].length, 4)
    assert.equal(params.method, 'GET')
    assert.equal(params.body, undefined)
    assert.equal(params.credentials, 'omit')
    assert.equal(params.redirect, 'manual')
    assert.deepEqual(response.market, m)
    assert.equal(response.checkedAt, clock())
    assert.deepEqual(response.live, { state: 'below_threshold', minimum: '0.378', shareBps: 150, quotedAt: clock() })
    assert.deepEqual(response.preview, {
      state: 'quoted', version: 21, quotedAt: clock()-30000, expiresAt: clock()+30000, block: 456,
      networkWei: String(620000n * 50000000n + (m.chainId === 8453 ? 100n : m.chainId === 42161 ? 50000000000n : 0n)),
      cost: '0.005', reserve: '0.0001', markup: '0.001', totalFee: '0.0061',
      ...(m.chainId === 42161 && { arbitrum: { execution: '0.004992', l1Data: '0.000008' } }),
      maxFee: '0.015', minNet: '0.081', minGross: '0.1', minimum: '0.406667', estimatedNet: null, reason: 'share_cap',
    })
    const eligible = await check(sample(m, { maxBps: 1000 }))
    assert.equal(eligible.preview.reason, 'ok')
    assert.equal(eligible.preview.minimum, '0.1')
    assert.equal(eligible.preview.estimatedNet, '0.0939')
    assert.deepEqual(eligible.live, response.live)
    const net = await check(sample(m, { maxBps: 1000, minNet: '0.095' }))
    assert.equal(net.preview.reason, 'min_net')
    assert.equal(net.preview.minimum, '0.1011')
    assert.equal(net.preview.estimatedNet, null)
    const cap = await check(sample(m, { maxBps: 1000, maxFee: '0.006099' }))
    assert.equal(cap.preview.reason, 'absolute_cap')
    assert.equal(cap.preview.minimum, null)
    assert.equal(cap.preview.maxFee, '0.006099')
    assert.equal((await s.dash()).paymentMarkets.version, 0)
    assert.equal((await s.dash()).orders.length, 0)
    assert.equal(s.sim.records.size, 0)
  })
}

test('only consistent Arbitrum L1 data is counted once and failed checks leave the official quote intact', async (t) => {
  const { service, check } = await testShop(t)
  for (const m of marketCatalog.filter((m) => m.chainId === 42161)) {
    const info = simulation(m)
    for (const override of [
      { l1_source: undefined }, { l1_source: 'nodeInterface' }, { l1_fee_wei: undefined }, { l1_gas: '999' },
      { l1_gas: 1000 }, { l1_fee_wei: '49999999999' }, { extra_fee_wei: '100000000000' },
      { extra_fee_wei: '0', l1_fee_wei: '0', l1_gas: '0' },
    ]) {
      service.respond = () => Response.json({ ...info, collection_preview: { ...info.collection_preview, ...override } })
      const response = await check(sample(m))
      assert.deepEqual(response.preview, { state: 'unavailable' })
      assert.equal(response.live.state, 'below_threshold')
    }
    service.respond = () => Response.json({ ...info, collection_preview: {
      ...info.collection_preview, extra_fee_wei: '50000000', l1_fee_wei: '50000000', l1_gas: '1',
    } })
    assert.deepEqual((await check(sample(m))).preview.arbitrum, { execution: '0.005', l1Data: '0' })
  }
  const base = marketCatalog.find((m) => m.chainId === 8453)
  const info = simulation(base)
  service.respond = () => Response.json({ ...info, collection_preview: { ...info.collection_preview, l1_gas: '1' } })
  assert.deepEqual((await check(sample(base))).preview, { state: 'unavailable' })
})

test('official estimates reject misleading stale, unpriced and misrounded minimums', async (t) => {
  const { service, check } = await testShop(t)
  const m = marketCatalog[0]
  const info = simulation(m)
  delete info.collection_preview
  service.respond = () => Response.json(info)
  const input = sample(m)
  assert.equal((await check(input)).preview, null)
  const live = async (edit) => {
    Object.assign(info.auto_collect, edit)
    return (await check(input)).live
  }
  assert.equal((await live({ min_amount: '0.100000000000000001' })).minimum, '0.100001')
  assert.equal((await live({ ok: true, reason: 'ok' })).state, 'unavailable')
  assert.equal((await live({ min_amount: '0.1' })).state, 'eligible')
  assert.equal((await live({ quoted_at: new Date(clock()-120000).toISOString() })).state, 'unavailable')
  assert.equal((await live({ quoted_at: new Date(clock()).toISOString(), min_amount: '1e-2' })).state, 'unavailable')
  assert.equal((await live({ ok: false, reason: 'gas_budget_exceeded' })).state, 'limited')
  assert.equal((await live({ ok: null, reason: 'quote_unavailable' })).state, 'unavailable')
  info.collection_mode = 'manual'
  assert.equal((await live({})).state, 'manual')
})

test('invalid estimates and expired policy documents cannot appear as current authorization', async (t) => {
  const { s, service, check } = await testShop(t)
  const m = marketCatalog[0]
  const info = simulation(m)
  for (const override of [
    { amount: '100' }, { chain_id: 1 }, { success: false }, { token: { ...info.token, decimals: 6 } },
    { token: { ...info.token, address: marketCatalog[1].token } }, { token: { ...info.token, symbol: 'USDC' } },
  ]) {
    service.respond = () => Response.json({ ...info, ...override })
    await error(s.request(path, sample(m), 'admin'), 503, 'estimate_unavailable')
  }
  for (const override of [
    { token: marketCatalog[1].token }, { chain_id: 1 }, { decimals: 6 }, { amount: '0' },
    { quoted_at: second+6 }, { expires_at: second }, { expires_at: second+300 },
    { rule_version: '1' }, { advisory: false }, { cost: '0' }, { markup: '+1' }, { reserve: 0 },
    { total_fee: '500' }, { extra_fee_wei: '1' }, { max_fee: '0' }, { min_net: '0' }, { gas_units: '0' },
  ]) {
    service.respond = () => Response.json({ ...info, collection_preview: { ...info.collection_preview, ...override } })
    const resp = await check(sample(m))
    assert.deepEqual(resp.preview, { state: 'unavailable' })
    assert.equal(resp.live.state, 'below_threshold')
  }
  service.respond = () => Response.json({ ...info, collection_preview: { status: 'paused' } })
  assert.deepEqual((await check(sample(m))).preview, { state: 'paused' })
})

test('store rejects unauthorized, invalid and non-hosted requests before contacting the estimator', async (t) => {
  const { s, service } = await testShop(t)
  const m = marketCatalog[0]
  const request = sample(m)
  await error(s.request(path, request), 401, 'unauthorized')
  await error(s.request(path, request, 'admin', { origin: 'https://wrong.example' }), 403, 'forbidden')
  for (const edit of [
    { token: m.token }, { treasury: 'hidden' }, { rpcUrl: 'unused' }, { amount: '0.099999' },
    { amount: 0.1 }, { maxFee: '0' }, { minNet: '-1' }, { maxBps: '150' }, { maxBps: 0 }, { maxBps: 10001 },
  ]) await error(s.request(path, sample(m, edit), 'admin'), 400, 'bad_request')
  await error(s.request(path, sample(m, { marketId: m.token }), 'admin'), 400, 'invalid_market')
  await s.admin('shop', merchant({ paymentMode: 'direct' }))
  await error(s.request(path, request, 'admin'), 409, 'market_unavailable')
  assert.deepEqual(service.requests, [])
  await s.admin('shop', merchant({ paymentMode: 'hosted' }))
  await error(s.request(path, request, 'admin'), 503, 'estimate_unavailable')
  service.respond = () => Response.json({}, { status: 429 })
  await error(s.request(path, request, 'admin'), 429, 'rate_limited')
  assert.equal(service.requests.length, 2)
})
