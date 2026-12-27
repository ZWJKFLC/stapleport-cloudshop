import assert from 'node:assert/strict'
import test from 'node:test'
import { id, one, run } from '../src/basic.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'

const route = '/api/admin/products/bulk'
const admin = (s, body) => s.request(route, body, 'admin')
const selection = async (s) => (await s.dash()).products.map(({ id, version }) => ({ id, version }))
const batch = async (s, action, data) => s.admin('products/bulk', { action, items: await selection(s), ...data })

async function pair(t, enabled = false) {
  const s = await store(t)
  const a = await s.open(merchant({ firstProduct: local({ active: enabled, wholesale: '2', codes: ['A', 'B', 'C'] }) }))
  const b = await s.admin('product', local({ name: '第二款', active: enabled, codes: ['D'] }))
  return { s, a: a.id, b: b.id, db: s.env.DB }
}

test('bulk merchandising requires admin, bounded unique selections, explicit fields and valid prices', async (t) => {
  const { s } = await pair(t)
  const rows = await selection(s)
  const data = { action: 'publish', items: rows }
  await error(s.request(route, data), 401, 'unauthorized')
  for (const extra of [
    { items: [] }, { items: Array(51).fill(rows[0]) }, { items: [rows[0], rows[0]] },
    { items: [null] }, { items: [{ ...rows[0], version: -1 }] }, { items: [{ ...rows[0], category: '' }] },
    { key: 'extra' }, { action: '__proto__' }, { action: 'category' }, { action: 'price' },
    { action: 'category', category: 'two\nlines' }, { action: 'category', category: 'a'.repeat(33) },
    ...['0', '1000000.000001', '2.0000001', 5].map((price) => ({ action: 'price', items: [{ ...rows[0], price }] })),
  ]) await error(admin(s, { ...data, ...extra }), 400, 'bad_request')
  assert.deepEqual(await selection(s), rows)
})

test('publish or unpublish and rename categories all at once with a stale or missing row cancelling everything', async (t) => {
  const { s, a, b } = await pair(t)
  const initial = await selection(s)
  assert.deepEqual(await batch(s, 'category', { category: '演示' }), { ok: true, updated: 2 })
  assert((await s.dash()).products.every((p) => p.category === '演示'))
  const current = await selection(s)
  for (const item of [initial[1], { id: id('p_'), version: current[1].version }]) {
    await error(admin(s, { action: 'publish', items: [current[0], item] }), 409, 'conflict')
  }
  assert.equal((await s.data('/api/shop')).products.length, 0)
  const publish = { action: 'publish', items: current }
  const concurrent = await Promise.all([admin(s, publish), admin(s, publish)])
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409])
  assert.deepEqual(new Set((await s.data('/api/shop')).products.map((p) => p.id)), new Set([a, b]))
  await batch(s, 'category', { category: '' })
  assert((await s.dash()).products.every((p) => !p.category))
  await batch(s, 'unpublish')
  assert.equal((await s.data('/api/shop')).products.length, 0)
})

test('unavailable products block the whole publication, including reservations made after preview', async (t) => {
  const { s, b } = await pair(t, true)
  const buyer = proof()
  const order = await s.order(buyer, purchase(b))
  await batch(s, 'unpublish')
  const current = await selection(s)
  await error(admin(s, { action: 'publish', items: current }), 409, 'conflict')
  assert.deepEqual(await selection(s), current)
  s.sim.fund(order.address)
  s.sim.step()
  assert.deepEqual((await s.refresh(buyer)).codes, ['D'])
  await s.admin('stock', { id: b, codes: ['NEW'] })
  assert.equal((await batch(s, 'publish')).updated, 2)
})

test('bulk retail prices preserve held receipts, wholesale prices, stock, and only retire invalidated tiers', async (t) => {
  const { s, a, b } = await pair(t, true)
  await s.admin('tiers', { productId: a, tiers: [{ quantity: 2, price: '4' }, { quantity: 3, price: '3' }] })
  const buyer = proof()
  const pending = await s.order(buyer, purchase(a, { quantity: 2, expectedAmount: '8' }))
  const before = await selection(s)
  const items = before.map((item) => ({ ...item, price: item.id === a ? '3.000001' : '1000000' }))
  assert.equal((await batch(s, 'price', { items })).updated, 2)
  const products = (await s.dash()).products
  const first = products.find((p) => p.id === a)
  assert.equal(first.price, '3.000001')
  assert.equal(first.wholesale, '2')
  assert.deepEqual(first.tiers, [{ quantity: 3, price: '3' }])
  assert.deepEqual([first.held, first.stock], [2, 1])
  assert.equal(products.find((p) => p.id === b).price, '1000000')
  s.sim.fund(pending.address)
  s.sim.step()
  const done = await s.refresh(buyer)
  assert.deepEqual([done.amount, done.price, done.codes.length], ['8', '5.25', 2])
  const stale = before.find((p) => p.id === a)
  await error(s.request('/api/admin/product', local({ ...stale, codes: ['SHOULD NOT IMPORT'] }), 'admin'), 409, 'conflict')
  assert.equal((await s.dash()).products.find((p) => p.id === a).stock, 1)
})

test('a bulk edit racing a single product update rolls back the entire losing stock batch', async (t) => {
  const { s, db, a } = await pair(t, true)
  const stale = (await selection(s)).find((p) => p.id === a)
  const original = db.batch
  db.batch = async (statements) => {
    db.batch = original
    await batch(s, 'unpublish')
    return original(statements)
  }
  await error(s.request('/api/admin/product', local({ ...stale, codes: ['EXTRA'] }), 'admin'), 409, 'conflict')
  const item = await one(db, 'SELECT active,stock,wholesale FROM products WHERE id=?', a)
  assert.deepEqual({ ...item }, { active: 0, stock: 3, wholesale: 2000000 })
  assert.equal((await one(db, 'SELECT count(*) AS n FROM codes')).n, 4)
})

test('a 50-item batch uses one statement, accepts unlimited manual work and rejects a supplier price change', async (t) => {
  const { s, db } = await pair(t)
  await s.admin('product', local({ fulfillment: 'manual', codes: [], active: false, capacity: null }))
  await run(db, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<47)
    INSERT INTO products(id,name,category,description,price,active,origin,created,updated,stock)
    SELECT 'p_'||printf('%032x',i), '库存', '', '', 1000000,0,'local',1,1,1 FROM n`)
  assert.equal((await batch(s, 'publish')).updated, 50)
  const items = (await selection(s)).map((item) => ({ ...item, price: '99.999999' }))
  assert.equal((await batch(s, 'price', { items })).updated, 50)
  await run(db, `INSERT INTO suppliers(id,name,kind,origin,credentials,tag,currency,updated)
    VALUES('demo','demo','peer','https://shop.example','test','test','USDT',1)`)
  const foreign = items[0].id
  await run(db, `UPDATE products SET origin='peer',supplier='demo',upstream='1',sku='1',cost='1',
    currency='USDT',wholesale=NULL,stock_issue='price_changed' WHERE id=?`, foreign)
  const now = (await selection(s)).map((item) => ({ ...item, price: '2' }))
  await error(admin(s, { action: 'price', items: now }), 409, 'conflict')
  await batch(s, 'unpublish')
  await error(admin(s, { action: 'publish', items: await selection(s) }), 409, 'conflict')
  assert((await s.dash()).products.every((p) => p.price === '99.999999' && !p.active))
})
