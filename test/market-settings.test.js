import assert from 'node:assert/strict'
import test from 'node:test'
import { createSchema } from '../migrations/upgrade.js'
import { enableMarkets } from '../migrations/payment-markets.js'
import { all, one, run, sql, tag } from '../src/basic.js'
import { listSweep } from '../src/settlement.js'
import { orders } from '../src/views.js'
import { defaultMarket, marketCatalog } from '../src/markets.js'
import { marketCatalog as walletMarkets } from '../public/admin/sweep-markets.js'
import { basketCase } from './basket-fixture.js'
import { error, local, proof, merchant, purchase, store, treasury } from './shop-fixture.js'

const base = marketCatalog.find((m) => m.chainId === 8453)
const main = defaultMarket.id
const both = [main, base.id]
const path = '/api/admin/payment-markets'
const bscRpc = 'https://nodes.vendor.org/bsc'
const baseRpc = 'https://nodes.vendor.org/base'
const settings = (s, extra = {}) => ({
  version: 0, acknowledged: true, enabled: both, treasury, paymentMode: 'hosted', key: s.key, ...extra,
})
const update = (s, extra) => s.admin('payment-markets', settings(s, extra))
const fail = (s, extra, status, code) => error(s.request(path, settings(s, extra), 'admin'), status, code)
const version = async (s) => (await one(s.env.DB, 'SELECT version FROM app_meta')).version

async function shop(t, options) {
  const s = await store(t, options)
  const { id } = await s.open(merchant({ firstProduct: local({ codes: ['ONE', 'TWO', 'THREE'] }) }))
  return { s, id }
}

test('wallet sweep and server allow-lists match on all networks and token decimals', () => {
  assert.equal(marketCatalog.length, 7)
  const sorted = (rows) => [...rows].sort((a,b) => a.id.localeCompare(b.id))
  assert.deepEqual(sorted(walletMarkets), sorted(marketCatalog))
  assert.equal(new Set(marketCatalog.map((m) => m.id)).size, 7)
  assert.equal(new Set(marketCatalog.map((m) => m.chainId)).size, 4)
})

test('default store remains BSC only and refuses buyer network overrides', async (t) => {
  const { s, id } = await shop(t)
  const dash = await s.dash()
  assert.equal(dash.paymentMarkets.version, 0)
  assert.deepEqual(dash.paymentMarkets.enabled, [main])
  assert.equal('markets' in dash.shop, false)
  assert.equal('markets' in (await s.data('/api/shop')).shop, false)
  assert.equal('market' in (await s.data('/api/quote', purchase(id))), false)
  await error(s.request('/api/quote', purchase(id, { marketId: base.id })), 409, 'market_changed')
  await error(s.request('/api/quote', purchase(id, { chainId: 8453 })), 400, 'invalid_market')
  await error(s.request(path, settings(s)), 401, 'unauthorized')
  await error(s.request(path, settings(s), 'admin', { origin: 'https://other.example' }), 403, 'forbidden')
  await fail(s, { key: '' }, 403, 'invalid_key')
  await fail(s, { acknowledged: false }, 400, 'bad_request')
  await fail(s, { version: '0' }, 400, 'bad_request')
  await fail(s, { version: 1 }, 409, 'market_changed')
  await fail(s, { paymentMode: 'direct' }, 409, 'market_changed')
  await fail(s, { treasury: base.token }, 409, 'market_changed')
  for (const enabled of [null, true, [], [main], [base.id], [main, main], [...both, base.id],
    [main, base], [main, base.id.toUpperCase()], [main, '56/' + base.token]]) {
    await fail(s, { enabled }, 400, 'invalid_market')
  }
  assert.equal(await version(s), 3)
  assert.equal(s.sim.records.size, 0)
})

test('v2 opt-in is separate, migrating with a pending legacy invoice keeps its payment and delivery', async (t) => {
  const s = await store(t)
  const db = s.env.DB
  await db.batch([
    ...createSchema.map((q) => sql(db, q)),
    sql(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,2,?)', await tag({ env: s.env }, 'schema', 'v1')),
  ])
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const buyer = proof()
  const row = await s.order(buyer, purchase(id))
  assert.equal('paymentMarkets' in await s.dash(), false)
  await fail(s, {}, 409, 'market_upgrade_required')
  assert.equal(await version(s), 2)
  await s.admin('retail/minimum', { key: s.key, minimum: '0.1' })
  assert.equal(await version(s), 3)
  await update(s)
  await s.login()
  assert.equal(await version(s), 4)
  assert.deepEqual(await s.lookup(buyer), row)
  assert.deepEqual(await s.order(buyer, purchase(id)), row)
  s.sim.fund(row.address)
  s.sim.step()
  const done = await s.refresh(buyer)
  assert.deepEqual(done.codes, ['SEA-LICENSE-01'])
  assert.equal('market' in done, false)
  assert.equal('market' in (await s.admin('sweep')).rows[0], false)
  assert.deepEqual(await all(db, 'PRAGMA foreign_key_check'), [])
  assert.equal((await s.dash()).paymentMarkets.version, 1)
  const stale = { db, marketSchema: false }
  await assert.rejects(listSweep(stale), /market_changed/)
  await assert.rejects(orders(stale), /market_changed/)
})

test('v4 migration checks current mode and key, rolls back stale or interrupted changes atomically', async (t) => {
  const { s, id } = await shop(t)
  const db = s.env.DB
  const before = await all(db, 'SELECT type,name,sql FROM sqlite_schema ORDER BY name')
  const saved = (await s.dash()).shop
  const key = await tag({ env: s.env }, 'schema', 'v1')
  for (const [fingerprint, config] of [[key, { ...saved, paymentMode: 'direct' }], ['bad', saved]]) {
    await assert.rejects(enableMarkets(db, fingerprint, config, JSON.stringify(both)), /market_revision/)
    assert.deepEqual(await all(db, 'SELECT type,name,sql FROM sqlite_schema ORDER BY name'), before)
  }
  await run(db, "CREATE TRIGGER reject_upgrade BEFORE UPDATE OF version ON app_meta BEGIN SELECT RAISE(ABORT,'stop'); END")
  await fail(s, {}, 503, 'unavailable')
  assert.equal(await version(s), 3)
  assert.equal((await s.order(proof(), purchase(id))).state, 'pending')
  assert.equal((await s.dash()).paymentMarkets.version, 0)
})

test('two screens cannot both enable or replace the active payment selection', async (t) => {
  const { s } = await shop(t)
  const submit = (extra) => s.request(path, settings(s, extra), 'admin')
  for (const n of [0,1]) {
    const replies = await Promise.all([submit({ version: n }), submit({ version: n, enabled: marketCatalog.map((m) => m.id) })])
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409])
    assert.equal((await replies.find((r) => r.status === 409).json()).error, 'market_changed')
    assert.equal((await s.dash()).paymentMarkets.version, n+1)
  }
  assert.equal((await s.dash()).paymentMarkets.enabled[0], main)
  assert.equal(await version(s), 4)
})

test('changing payout and mode invalidates stale approvals and delegated mode needs one RPC per selected chain', async (t) => {
  const { s } = await shop(t, { env: { SHOP_RPC_URL: bscRpc } })
  await update(s)
  const wallet = '0x' + 'b'.repeat(40)
  const change = { key: s.key, treasury: wallet }
  await error(s.request('/api/admin/treasury', change, 'admin'), 409, 'market_change_treasury')
  const delegated = merchant({ paymentMode: 'delegated' })
  await error(s.request('/api/admin/shop', delegated, 'admin'), 409, 'market_unavailable')
  s.env.SHOP_RPC_URL_8453 = baseRpc
  await s.admin('shop', delegated)
  await fail(s, { version: 1, paymentMode: 'delegated' }, 409, 'market_changed')
  const dash = await s.dash()
  assert.equal(dash.paymentMarkets.version, 2)
  assert.deepEqual(dash.paymentMarkets.supported, marketCatalog.filter((m) => [56,8453].includes(m.chainId)).map((m) => m.id))
  assert.ok(!JSON.stringify(dash).includes('nodes.vendor'))
  const all = marketCatalog.map((m) => m.id)
  await fail(s, { version: 2, paymentMode: 'delegated', enabled: all }, 409, 'market_unavailable')
  await update(s, { version: 2, paymentMode: 'delegated', enabled: [main] })
  await s.admin('treasury', change)
  await fail(s, { version: 3, paymentMode: 'delegated', treasury: wallet }, 409, 'market_changed')
  await fail(s, { version: 4, paymentMode: 'delegated' }, 409, 'market_changed')
  assert.equal((await s.dash()).paymentMarkets.version, 4)
  await s.admin('treasury', { ...change, treasury: base.token })
  await fail(s, { version: 5, paymentMode: 'delegated', treasury: base.token }, 409, 'market_unavailable')
})

test('buyer cannot inject network fields or skip selection, and both product and basket quote include the asset', async (t) => {
  const { s, id } = await shop(t)
  const basket = await basketCase(s, id)
  await update(s)
  const selected = { marketId: base.id }
  const invalid = { market: base, token: base.token, decimals: 6, mode: 'hosted', symbol: 'USDC',
    network: 'Base', chainId: 8453, chain_id: 8453, rpcUrl: baseRpc, marketId: 'unknown' }
  for (const product of [purchase(id), basket]) {
    await error(s.request('/api/quote', product), 400, 'market_required')
    for (const [key, value] of Object.entries(invalid)) {
      const body = { ...product, ...selected, [key]: value }
      await error(s.request('/api/quote', body), 400, 'invalid_market')
    }
    const quote = await s.data('/api/quote', { ...product, ...selected })
    assert.deepEqual(quote.market, base)
    assert.equal(quote.amount, product.expectedAmount ?? product.price)
  }
  await error(s.request('/api/orders', purchase(id, selected), proof()), 400, 'bad_request')
  assert.equal(s.sim.records.size, 0)
})

test('storefront, HTML and llms reflect the active assets only and never include admin settings', async (t) => {
  const { s, id } = await shop(t)
  await update(s)
  for (const url of ['/api/shop', '/api/shop?summary=1']) {
    const { shop } = await s.data(url)
    assert.deepEqual(shop.markets, [defaultMarket, base])
    for (const k of ['marketVersion', 'treasury', 'paymentMode', 'key', 'rpcUrl']) assert.equal(k in shop, false)
  }
  for (const path of ['/', '/p/' + id, '/llms.txt']) {
    const body = await (await s.request(path)).text()
    assert.ok(body.includes('Base USDC'), path)
    assert.ok(!body.includes('仅支持 BNB Smart Chain'), path)
    assert.ok(!body.includes('Arbitrum One'), path)
    assert.ok(!body.includes(s.key) && !body.includes(treasury))
  }
  await update(s, { version: 1, enabled: [main] })
  assert.ok(!(await (await s.request('/llms.txt')).text()).includes('Base USDC'))
})
