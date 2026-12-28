import assert from 'node:assert/strict'
import test from 'node:test'
import { all, one, run, WEEK } from '../src/basic.js'
import { quotePromotion } from '../src/promotions.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'
import { basketCase } from './basket-fixture.js'

const levels = [
  { name: '读者', minimum: '1', percent: '5' },
  { name: '常客', minimum: '10.2375', percent: '8.25' },
]
const program = (version = 0, active = true) => ({ active, version, levels })
const claim = (s, buyer) => s.data('/api/order/loyalty', {}, buyer)
const claimError = (s, buyer) => error(s.request('/api/order/loyalty', {}, buyer), 409, 'loyalty_unavailable')
const confirm = async (s, pending, buyer) => {
  s.sim.fund(pending.address)
  s.sim.step()
  return s.refresh(buyer)
}
async function setup(t, enabled = true) {
  const s = await store(t)
  const codes = Array.from({ length: 10 }, (_, i) => 'STOCK' + i)
  const { id } = await s.open(merchant({ firstProduct: local({ codes }) }))
  if (enabled) await s.admin('loyalty', program())
  const buyer = proof()
  const first = await s.order(buyer, purchase(id))
  return { s, id, db: s.env.DB, buyer, first }
}
async function issued(t) {
  const fixture = await setup(t)
  const { s, buyer, first } = fixture
  await confirm(s, first, buyer)
  return { ...fixture, card: await claim(s, buyer) }
}

test('loyalty is opt-in and versioned, with distinct single-line names and increasing USDT thresholds and rates', async (t) => {
  const { s } = await setup(t, false)
  const base = { active: false, version: 0, levels: [], issued: 0, repeatOrders: 0 }
  assert.deepEqual(await s.admin('loyalty'), base)
  const [a, b] = levels
  for (const invalid of [
    [], [...levels, ...levels, ...levels], [null], [{ ...a, name: 'one\ntwo' }], [{ ...a, name: 'a'.repeat(33) }],
    [{ ...a, minimum: '1.01' }], [a, { ...b, minimum: '1' }], [a, { ...b, minimum: '10000000.000001' }],
    [a, { ...b, name: ' 读者' }], [a, { ...b, percent: '4.99' }], [a, { ...b, percent: '5' }],
    [{ ...a, percent: '100' }], [{ ...a, percent: '0' }], [{ ...a, percent: '0.001' }],
  ]) {
    await error(s.request('/api/admin/loyalty', { ...program(), levels: invalid }, 'admin'), 400, 'bad_request')
  }
  await error(s.request('/api/admin/loyalty', { ...program(), active: 1 }, 'admin'), 400, 'bad_request')
  assert.deepEqual(await s.admin('loyalty'), base)
  const writes = await Promise.all([1, 2].map(() => s.request('/api/admin/loyalty', program(), 'admin')))
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409])
  assert.deepEqual(await s.admin('loyalty'), { ...base, ...program(1) })
  assert.deepEqual(await s.admin('loyalty', program(1, false)), { ok: true, version: 2 })
  assert.deepEqual(await s.admin('loyalty'), { ...base, ...program(2, false) })
})

test('only an authenticated browser can request a code after delivery, once per order including simultaneous claims', async (t) => {
  const { s, db, buyer, first } = await setup(t, false)
  await claimError(s, buyer)
  assert(!('loyalty' in await confirm(s, first, buyer)))
  await claimError(s, buyer)
  await s.admin('loyalty', program())
  const order = await s.lookup(buyer)
  assert.equal(order.loyalty, true)
  await error(s.request('/api/order/loyalty', {}), 404, 'not_found')
  await error(s.request('/api/order/loyalty', { order: first.id }, buyer), 400, 'bad_request')
  await error(s.request('/api/order/loyalty', {}, buyer, { 'user-agent': 'Telegram' }), 403, 'open_in_browser')
  await error(s.request('/api/order/loyalty', undefined, buyer), 405, 'method_not_allowed')
  assert.equal((await s.admin('loyalty')).issued, 0)
  const cards = await Promise.all(Array.from({ length: 8 }, () => claim(s, buyer)))
  assert.equal(new Set(cards.map((r) => r.code)).size, 1)
  const { code } = cards[0]
  assert.match(code, /^VIP-[A-F0-9]{20}$/)
  assert.deepEqual(cards[0], { code, name: '读者', percent: '5' })
  assert.deepEqual(await s.admin('loyalty'), { ...program(1), issued: 1, repeatOrders: 0 })
  const rows = await all(db, 'SELECT * FROM loyalty_members')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].credit, 5250000)
  assert.match(rows[0].code, /^![a-f0-9]{64}$/)
  assert(!JSON.stringify(rows).includes(code))
  for (const data of [await s.dash(), await s.details(first.id), await s.lookup(buyer), await s.data('/api/shop')]) {
    assert(!JSON.stringify(data).includes(code))
    assert(!JSON.stringify(data).includes(rows[0].code))
  }
  assert.equal((await s.dash()).coupons.length, 0)
  await error(s.request('/api/order', undefined, code), 404, 'not_found')
  s.sim.step(WEEK)
  await error(s.request('/api/order/loyalty', {}, buyer), 404, 'not_found')
})

test('paid manual work earns credit only on completion, and redemption reuses the first code after upgrade', async (t) => {
  const { s, db, buyer, card } = await issued(t)
  const item = await s.admin('product', local({ codes: [], fulfillment: 'manual', prompt: '需求' }))
  const body = purchase(item.id, { coupon: card.code.toLowerCase(), answer: '简洁', expectedAmount: '4.9875' })
  const next = proof()
  const pending = await s.order(next, body)
  await claimError(s, next)
  const paid = await confirm(s, pending, next)
  assert.equal(paid.state, 'paid')
  assert(!('loyalty' in paid))
  await claimError(s, next)
  assert.deepEqual(await claim(s, buyer), card)
  const deliver = () => s.admin('orders/' + pending.id + '/deliver', { key: s.key, content: '交付说明' })
  await deliver()
  assert.deepEqual(await claim(s, next), { ...card, name: '常客', percent: '8.25' })
  assert.deepEqual(await claim(s, buyer), await claim(s, next))
  assert.equal((await s.order(next, body)).amount, '4.9875')
  assert.equal((await s.refresh(next)).amount, '4.9875')
  assert.deepEqual(await s.admin('loyalty'), { ...program(1), issued: 1, repeatOrders: 1 })
  assert.equal((await one(db, 'SELECT credit FROM loyalty_members')).credit, 10237500)
  await error(s.request('/api/orders', body, proof()), 409, 'price_changed')
  const quote = await s.data('/api/quote', { ...body, expectedAmount: undefined })
  assert.equal(quote.couponDiscount, '0.433125')
  assert.equal(quote.amount, '4.816875')
})

test('combined orders apply member rates after quantity tiers, freeze at checkout and still credit when paused', async (t) => {
  const { s, id, card, buyer, db } = await issued(t)
  const body = { ...await basketCase(s, id), coupon: card.code, expectedAmount: '10.450002' }
  const quote = await s.data('/api/quote', body)
  assert.equal(quote.tierDiscount, '2.499998')
  assert.equal(quote.couponDiscount, '0.55')
  const next = proof()
  const pending = await s.order(next, body)
  await s.admin('loyalty', program(1, false))
  assert.equal((await s.order(next, body)).id, pending.id)
  await claimError(s, buyer)
  await error(s.request('/api/quote', purchase(id, { coupon: card.code })), 409, 'invalid_coupon')
  const done = await confirm(s, pending, next)
  assert.equal(done.codes.length, 3)
  assert(!('loyalty' in done))
  assert.equal((await one(db, 'SELECT credit FROM loyalty_members')).credit, 15700002)
  await s.admin('loyalty', program(2))
  assert.deepEqual(await claim(s, next), { ...card, name: '常客', percent: '8.25' })
  assert.equal((await s.admin('loyalty')).repeatOrders, 1)
  assert.deepEqual((await s.dash()).coupons.map((c) => c.code), ['ALL10'])
})

test('invalid member codes, upstream products, tiny totals and missing confirmed prices cannot create a discount', async (t) => {
  const { s, card, db, id } = await issued(t)
  const bad = 'VIP-' + '0'.repeat(20)
  await error(s.request('/api/quote', purchase(id, { coupon: bad })), 409, 'invalid_coupon')
  await error(s.request('/api/admin/coupon', { code: bad, discount: '1', limit: 2 }, 'admin'), 400, 'invalid_coupon')
  await error(s.request('/api/orders', purchase(id, { coupon: card.code }), proof()), 400, 'bad_request')
  const key = (await one(db, 'SELECT code FROM loyalty_members')).code
  for (const origin of ['peer', 'dujiao', 'deposit']) {
    await assert.rejects(quotePromotion({ db }, { origin, id, price: 5250000 }, 1, key), { code: 'invalid_coupon' })
  }
  const cheap = await s.admin('product', local({ price: '0.1', codes: ['MIN'] }))
  await error(s.request('/api/quote', purchase(cheap.id, { price: '0.1', coupon: card.code })), 409, 'invalid_coupon')
  assert.equal((await one(db, 'SELECT count(*) AS n FROM orders')).n, 1)
})

test('a new rate between quote and reservation cancels atomically before issuing any payment or holding stock', async (t) => {
  const { s, card, db } = await issued(t)
  const item = await s.admin('product', local({ codes: [], fulfillment: 'manual', capacity: 1, prompt: '需求' }))
  const body = purchase(item.id, { coupon: card.code, answer: '测试', expectedAmount: '4.9875' })
  const batch = db.batch
  db.batch = async (items) => {
    db.batch = batch
    await s.admin('loyalty', { ...program(1), levels: [{ ...levels[0], percent: '4' }] })
    return batch(items)
  }
  await error(s.request('/api/orders', body, proof()), 409, 'invalid_coupon')
  assert.equal(s.sim.records.size, 1)
  assert.equal((await one(db, 'SELECT used FROM coupons')).used, 0)
  assert.equal((await one(db, 'SELECT stock FROM products WHERE id=?', item.id)).stock, 1)
  const current = { ...body, expectedAmount: '5.04' }
  const next = proof()
  const pending = await s.order(next, current)
  assert.equal(pending.amount, current.expectedAmount)
  s.sim.step(1810000)
  assert.equal((await s.refresh(next)).state, 'expired')
  assert.equal((await one(db, 'SELECT used FROM coupons')).used, 0)
  assert.equal((await s.admin('loyalty')).repeatOrders, 0)
})

test('the merchant limit excludes membership and preserves pre-existing coupons in reserved format', async (t) => {
  const { s, id, db, first, buyer } = await setup(t)
  const legacy = 'VIP-' + '1'.repeat(20)
  await run(db, 'INSERT INTO coupons(code,discount,cap,active) VALUES (?,1500000,5,1)', legacy)
  await run(db, `WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<499)
    INSERT INTO coupons(code,discount,cap,active) SELECT 'BONUS'||n,1000000,5,1 FROM nums`)
  await s.admin('coupon', { code: legacy, discount: '1.25', limit: 3 })
  await error(s.request('/api/admin/coupon', { code: 'FULL', discount: '1', limit: 2 }, 'admin'), 409, 'shop_limit')
  await confirm(s, first, buyer)
  const card = await claim(s, buyer)
  assert.equal((await s.dash()).coupons.length, 500)
  assert.equal((await s.data('/api/quote', purchase(id, { coupon: legacy }))).amount, '4')
  assert.equal((await s.data('/api/quote', purchase(id, { coupon: card.code }))).amount, '4.9875')
})
