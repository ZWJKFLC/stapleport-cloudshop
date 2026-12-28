import assert from 'node:assert/strict'
import test from 'node:test'
import { createSchema as legacy } from '../migrations/upgrade.js'
import { createSchema } from '../migrations/retail-v3.js'
import { all, one, run, sql, tag } from '../src/basic.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'
import { submitBasket } from './basket-fixture.js'

const route = '/api/admin/retail/minimum'
const payload = (s) => ({ key: s.key, minimum: '0.1' })
const upgrade = (s) => s.admin('retail/minimum', payload(s))

async function legacyShop(t, options = {}) {
  const s = await store(t)
  const db = s.env.DB
  const fingerprint = await tag({ env: s.env }, 'schema', 'v1')
  await db.batch([
    ...legacy.map((q) => sql(db, q)),
    sql(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,2,?)', fingerprint),
  ])
  const { id } = await s.open(merchant({ firstProduct: local(options) }))
  return { s, db, id }
}

async function snapshot(db) {
  const tables = [
    'products', 'product_sales', 'product_tiers', 'orders', 'order_options', 'codes', 'cart_lines',
    'totals', 'coupons', 'loyalty_members', 'loyalty_settings', 'shop_changes',
  ]
  return Promise.all(tables.map((table) => all(db, 'SELECT rowid,* FROM ' + table + ' ORDER BY rowid')))
}

test('v2 preserves the original floor across quote, checkout and admin until explicit confirmation', async (t) => {
  const { s, db, id } = await legacyShop(t, { price: '1' })
  await s.login()
  assert.equal((await s.dash()).retailMinimum, '1')
  await error(s.request(route, payload(s)), 401, 'unauthorized')
  await error(s.request(route, { ...payload(s), key: '' }, 'admin'), 403, 'invalid_key')
  await error(s.request(route, { ...payload(s), minimum: 0.1 }, 'admin'), 400, 'bad_request')
  await error(s.request('/api/admin/product', local({ price: '0.999999' }), 'admin'), 400, 'bad_request')
  await error(s.request('/api/admin/tiers', { productId: id, tiers: [{ quantity: 2, price: '0.49' }] }, 'admin'), 400, 'bad_request')
  await s.admin('coupon', { code: 'EXACT', discount: '0.9', limit: 1 })
  const body = purchase(id, { price: '1', coupon: 'EXACT' })
  await error(s.request('/api/quote', body), 409, 'invalid_coupon')
  await error(s.request('/api/orders', body, proof()), 409, 'invalid_coupon')
  assert.equal(s.sim.records.size, 0)
  assert.equal((await one(db, 'SELECT version FROM app_meta')).version, 2)
  const results = await Promise.all([upgrade(s), upgrade(s), upgrade(s)])
  for (const result of results) assert.deepEqual(result, { ok: true, minimum: '0.1' })
  assert.equal((await one(db, 'SELECT version FROM app_meta')).version, 3)
  assert.equal((await s.dash()).retailMinimum, '0.1')
  assert.equal((await s.data('/api/quote', body)).amount, '0.1')
  assert.equal((await s.order(proof(), body)).amount, '0.1')
  assert.equal(s.sim.records.size, 1)
})

test('v3 preserves historic cards, held codes, rowids, pricing rules and counters exactly', async (t) => {
  const { s, db, id } = await legacyShop(t, { codes: ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'] })
  const basket = await submitBasket(s, id)
  s.sim.fund(basket.row.address)
  s.sim.step()
  assert.equal((await s.refresh(basket.buyer)).state, 'delivered')
  await s.admin('loyalty', { version: 0, active: true, levels: [{ name: 'reader', minimum: '1', percent: '5' }] })
  const member = await s.data('/api/order/loyalty', {}, basket.buyer)
  const paid = await s.lookup(basket.buyer)
  const token = proof()
  const pending = await s.order(token, purchase(id))
  const version = (await s.dash()).products.find((p) => p.id === id).version
  await s.admin('sale', { productId: id, version, sale: {
    price: '1', startsAt: s.sim.clock() + 10000, endsAt: s.sim.clock() + 60000,
  } })
  const before = await snapshot(db)
  await upgrade(s)
  await upgrade(s)
  assert.deepEqual(await snapshot(db), before)
  assert.deepEqual(await all(db, 'PRAGMA foreign_key_check'), [])
  assert.deepEqual(await all(db, "SELECT name FROM sqlite_master WHERE name LIKE 'retail_v3_%'"), [])
  assert.deepEqual(await s.lookup(basket.buyer), paid)
  assert.deepEqual(await s.data('/api/order/loyalty', {}, basket.buyer), member)
  assert.deepEqual(await s.lookup(token), pending)
  s.sim.fund(pending.address)
  s.sim.step()
  assert.deepEqual((await s.refresh(token)).codes, ['THREE'])
  assert.equal((await s.order(token, purchase(id))).id, pending.id)
  const triggers = await all(db, "SELECT sql FROM sqlite_master WHERE type='trigger'")
  assert.deepEqual(triggers.map((row) => row.sql).sort(),
    createSchema.filter((q) => q.startsWith('CREATE TRIGGER')).map((q) => q.replace(' IF NOT EXISTS ', ' ')).sort())
})

for (const [name, ddl] of [
  ['unknown index', 'CREATE INDEX custom_product ON products(price)'],
  ['unknown foreign key', 'CREATE TABLE custom_stock(p TEXT REFERENCES products(id) ON DELETE CASCADE)'],
  ['late rollback', "CREATE TRIGGER stop_upgrade BEFORE UPDATE OF version ON app_meta BEGIN SELECT RAISE(ABORT,'stop'); END"],
]) {
  test('v3 refuses ' + name + ' and leaves the original shop usable', async (t) => {
    const { s, db, id } = await legacyShop(t)
    const token = proof()
    const pending = await s.order(token, purchase(id))
    await run(db, ddl)
    const rows = await snapshot(db)
    const schema = await all(db, 'SELECT type,name,sql FROM sqlite_master ORDER BY name')
    await error(s.request(route, payload(s), 'admin'), 409, 'retail_upgrade_failed')
    assert.deepEqual(await snapshot(db), rows)
    assert.deepEqual(await all(db, 'SELECT type,name,sql FROM sqlite_master ORDER BY name'), schema)
    assert.equal((await one(db, 'SELECT version FROM app_meta')).version, 2)
    assert.equal((await s.dash()).retailMinimum, '1')
    s.sim.fund(pending.address)
    s.sim.step()
    assert.deepEqual((await s.refresh(token)).codes, ['SEA-LICENSE-01'])
  })
}

test('existing unstamped tables cannot be silently marked as a fresh v3 database', async (t) => {
  const s = await store(t)
  const db = s.env.DB
  await db.batch(legacy.map((q) => sql(db, q)))
  await error(s.request('/api/admin/login', { key: s.key }), 503, 'key_mismatch')
  assert.equal(await one(db, 'SELECT * FROM app_meta'), null)
})
