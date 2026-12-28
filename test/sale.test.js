import assert from 'node:assert/strict'
import test from 'node:test'
import { id, one, run } from '../src/basic.js'
import { validPricing } from '../public/store/model.js'
import { error, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'

async function fixture(t, extra = {}) {
  const shop = await store(t)
  const codes = Array.from({ length: 10 }, (_, i) => 'STOCK-' + i)
  const { id: productId } = await shop.open(merchant({ firstProduct: local({ codes, ...extra }) }))
  const base = shop.sim.clock()
  const sale = { price: '3.5', startsAt: base, endsAt: base + 60_000 }
  const admin = async () => (await shop.dash()).products.find((p) => p.id === productId)
  const visible = async () => (await shop.data('/api/shop')).products.find((p) => p.id === productId)
  const save = async (rule = sale) =>
    shop.admin('sale', { productId, version: (await admin()).version, sale: rule })
  return { shop, productId, base, sale, admin, visible, save }
}

test('scheduled prices are private until the start and order creation checks the exact cutoffs', async (t) => {
  const { shop, productId, base, sale, admin, visible, save } = await fixture(t)
  sale.startsAt += 1000
  const before = await visible()
  assert.deepEqual(await save(), { ok: true })
  const scheduled = await admin()
  assert.deepEqual(scheduled.sale, sale)
  assert.equal(scheduled.price, '5.25')
  assert(scheduled.version > before.version)
  assert.equal((await visible()).sale, undefined)
  const input = purchase(productId, { version: scheduled.version, price: sale.price })
  await error(shop.request('/api/quote', input), 409, 'price_changed')
  shop.sim.step(1000)
  const active = await visible()
  assert.equal(active.price, sale.price)
  assert.deepEqual(active.sale, { regularPrice: '5.25', endsAt: base + 60_000 })
  await error(shop.request('/api/orders', purchase(productId), proof()), 409, 'price_changed')
  assert.equal((await shop.data('/api/quote', input)).amount, '3.5')
  shop.sim.step(58999)
  const buyer = proof()
  const row = await shop.order(buyer, input)
  assert.equal(row.price, '3.5')
  shop.sim.step(1)
  const regular = await visible()
  assert.equal(regular.price, '5.25')
  assert.equal(regular.sale, undefined)
  assert.equal(regular.version, active.version)
  await error(shop.request('/api/orders', input, proof()), 409, 'price_changed')
  assert.equal((await shop.order(buyer, input)).id, row.id)
  assert.equal(shop.sim.records.size, 1)
  shop.sim.fund(row.address)
  shop.sim.step()
  const result = await shop.refresh(buyer)
  assert.equal(result.state, 'delivered')
  assert.equal(result.amount, '3.5')
  assert.equal(result.codes.length, 1)
})

test('tier prices undercut the sale only when cheaper and the coupon applies to the remainder', async (t) => {
  const { shop, productId, save, admin, visible } = await fixture(t)
  const tiers = [{ quantity: 2, price: '4' }, { quantity: 3, price: '2.75' }]
  await shop.admin('tiers', { productId, tiers })
  await shop.admin('coupon', { code: 'OFF', percent: '10', limit: 3 })
  await save()
  assert.deepEqual((await visible()).tiers, [tiers[1]])
  assert.deepEqual((await admin()).tiers, tiers)
  for (const [quantity, tierDiscount, amount, couponDiscount] of [[2, '0', '6.3', '0.7'], [3, '2.25', '7.425', '0.825']]) {
    const terms = purchase(productId, { price: '3.5', quantity, coupon: 'OFF', expectedAmount: amount })
    const quote = await shop.data('/api/quote', terms)
    const paid = await shop.order(proof(), terms)
    for (const row of [quote, paid]) assert.deepEqual([row.tierDiscount, row.amount, row.couponDiscount],
      [tierDiscount, amount, couponDiscount])
  }
  await save(null)
  assert.deepEqual((await visible()).tiers, tiers)
  assert.equal((await admin()).sale, undefined)
})

test('mixed sale cart lines preserve the price per product, tiers and expected amount after expiry', async (t) => {
  const { shop, productId, visible, save } = await fixture(t)
  await shop.admin('product', local({ codes: ['C', 'D'] }))
  await shop.admin('tiers', { productId, tiers: [{ quantity: 2, price: '4' }] })
  await save()
  const products = (await shop.data('/api/shop')).products
  const items = products.map(({ id, price, version }) => ({
    productId: id, price, version, quantity: id === productId ? 2 : 1,
  }))
  const input = { productId: 'p_basket', items, expectedAmount: '12.25' }
  const buyer = proof()
  const quote = await shop.data('/api/quote', input)
  assert.equal(quote.tierDiscount, '0')
  assert.equal(quote.amount, input.expectedAmount)
  const row = await shop.order(buyer, input)
  assert.deepEqual(row.items.map((p) => p.price), items.map((p) => p.price))
  assert.equal(row.price, '12.25')
  shop.sim.step(60_000)
  await error(shop.request('/api/orders', input, proof()), 409, 'price_changed')
  assert.equal((await shop.order(buyer, input)).id, row.id)
  shop.sim.fund(row.address)
  shop.sim.step()
  assert.equal((await shop.refresh(buyer)).codes.length, 3)
  assert.equal((await visible()).price, '5.25')
})

test('editing a nonprice field preserves a schedule, a new price stops it and stale edits conflict', async (t) => {
  const { shop, productId, admin, sale, save, visible } = await fixture(t)
  const original = await admin()
  await save()
  await error(shop.request('/api/admin/sale', { productId, version: original.version, sale: null }, 'admin'), 409, 'conflict')
  await shop.admin('product', local({ id: productId, name: 'New name', codes: [] }))
  assert.deepEqual((await admin()).sale, sale)
  await shop.admin('product', local({ id: productId, price: '9', codes: [] }))
  assert.equal((await admin()).sale, undefined)
  await save()
  const { id, version } = await admin()
  await shop.admin('products/bulk', { action: 'price', items: [{ id, version, price: '7' }] })
  assert.equal((await visible()).price, '7')
  assert.equal((await admin()).sale, undefined)
})

test('manual products take timed rates and keep the authorized order amount on cancellation', async (t) => {
  const { shop, productId, save, visible } = await fixture(t, {
    codes: [], fulfillment: 'manual', capacity: null, prompt: 'Choose a color',
  })
  await save()
  assert.equal((await visible()).price, '3.5')
  const row = await shop.order(proof(), purchase(productId, { price: '3.5', answer: 'blue' }))
  await save(null)
  assert.equal((await visible()).price, '5.25')
  assert.equal((await shop.details(row.id)).amount, '3.5')
})

test('invalid dates, missing fields, stale versions and foreign products do not publish a price', async (t) => {
  const { shop, productId, base, sale, admin } = await fixture(t)
  const { version } = await admin()
  const send = (changes) => shop.request('/api/admin/sale', { productId, version, ...changes }, 'admin')
  for (const candidate of [undefined, [], '3', {}, ...['0.099999', '5.25', '5.250001', '1.1234567', 1].map((price) => ({ ...sale, price })),
    { ...sale, startsAt: -1 }, { ...sale, startsAt: base + 60000 }, { ...sale, endsAt: base, startsAt: 0 },
    { ...sale, endsAt: base + 1.1 }, { ...sale, endsAt: 'later' }]) {
    await error(send({ sale: candidate }), 400, 'bad_request')
  }
  await error(send({ productId: 'p_' + id(), sale }), 404, 'not_found')
  await error(send({ version: version - 1, sale }), 409, 'conflict')
  assert.equal((await admin()).version, version)
  assert.equal((await admin()).sale, undefined)
})

test('SQL rejects a quote that crosses the sale deadline for single and grouped orders', async (t) => {
  const { shop, productId, sale, save } = await fixture(t)
  await shop.admin('product', local({ codes: ['B'] }))
  await save()
  const db = shop.env.DB
  const now = sale.endsAt
  await assert.rejects(run(db, `INSERT INTO orders(id,proof,product,name,amount,price,qty,discount,origin,
    payment_mode,channel,treasury,created,expires,updated)
    SELECT ?,?,id,name,3500000,3500000,1,0,origin,'hosted',?,?,?,?,? FROM products WHERE id=?`,
    id('o_'), id(), id(), treasury, now, now + 1, now, productId), /stale_product/)
  const lines = (await shop.data('/api/shop')).products.map(({ id, version }) => {
    const price = id === productId ? 3500000 : 5250000
    return { productId: id, version, price, quantity: 1, amount: price }
  })
  await assert.rejects(run(db, `INSERT INTO orders(id,proof,name,amount,price,qty,discount,origin,
    payment_mode,channel,treasury,created,expires,updated,reference)
    VALUES(?,?,'Cart',8750000,8750000,1,0,'local','hosted',?,?,?,?,?,?)`,
    id('o_'), id(), id(), treasury, now, now + 1, now, JSON.stringify(lines)), /stale_product/)
  assert.equal((await one(db, "SELECT count(*) AS n FROM codes WHERE state='held'")).n, 0)
  assert.equal((await one(db, 'SELECT count(*) AS n FROM orders')).n, 0)
})

test('public sale terms must include a greater valid regular price and an integer deadline', () => {
  const valid = { regularPrice: '3.000001', endsAt: Date.now() + 60_000 }
  assert(validPricing({ price: '3', sale: valid }))
  for (const sale of [null, [], { ...valid, regularPrice: '3' }, { ...valid, regularPrice: '2' },
    { ...valid, endsAt: -1 }, { ...valid, endsAt: Number.MAX_SAFE_INTEGER }, { ...valid, endsAt: 'later' }]) {
    assert(!validPricing({ price: '3', sale }))
  }
})
