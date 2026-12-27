import assert from 'node:assert/strict'
import test from 'node:test'
import { all, id, one, run, WEEK } from '../src/basic.js'
import { basketCase, submitBasket } from './basket-fixture.js'
import { error, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'

async function setup(t, codes = ['A-01', 'A-02', 'A-03']) {
  const s = await store(t)
  const first = await s.open(merchant({ firstProduct: local({ codes, instructions: 'GUIDE-A' }) }))
  return { s, first: first.id, db: s.env.DB }
}

const countState = async (db, state) =>
  (await one(db, 'SELECT count(*) AS n FROM codes WHERE state=?', state)).n

test('a combined purchase preserves variants, guides, amounts and one ticket after edits and sweep', async (t) => {
  const { s, first, db } = await setup(t)
  const { row, buyer, body } = await submitBasket(s, first)
  assert.equal(row.state, 'pending')
  assert.equal(s.sim.records.size, 1)
  assert.equal(await countState(db, 'held'), 3)
  assert.equal((await s.dash()).coupons[0].used, 1)
  assert.equal((await s.admin('orders')).orders[0].quantity, 3)
  const lines = await all(db, 'SELECT * FROM cart_lines ORDER BY position')
  assert.equal(lines.length, 2)
  assert(!JSON.stringify(lines).includes('GUIDE'))
  await s.admin('product', local({ id: first, active: false, codes: [], price: '2', instructions: 'NEW' }))
  await s.admin('product', local({ id: body.items[1].productId, variant: '月版', codes: [] }))
  assert.equal((await s.order(buyer, body)).id, row.id)
  await error(s.request('/api/orders', purchase(first), buyer), 409, 'conflict')
  const funds = s.sim.fund(row.address)
  s.sim.step()
  const paid = await s.refresh(buyer)
  assert.equal(paid.state, 'delivered')
  assert.deepEqual(paid.codes, ['A-01', 'A-02', 'SECOND-KEY'])
  assert.deepEqual(paid.items.map((l) => l.instructions), ['GUIDE-A', 'SECOND-GUIDE'])
  assert.equal(paid.items[1].variant, '年版')
  assert.equal(paid.items[1].name, '双语字典')
  assert.equal(paid.amount, '9.900002')
  assert.equal(paid.discount, '3.599998')
  assert.equal(paid.items[0].price, '5.25')
  assert(!JSON.stringify(await s.details(row.id)).includes('GUIDE'))
  assert.equal((await s.dash()).stats.unswept, '9.900002')
  await s.data('/api/order/ticket', { body: 'Need help with the second item' }, buyer)
  await s.admin('orders/' + row.id + '/ticket', { body: 'Here is how' })
  funds.state = 'collected'
  funds.swept = funds.received
  s.sim.step(120000)
  await s.tick()
  assert.equal((await s.dash()).stats.unswept, '0')
  const copy = await s.order(buyer, body)
  assert.deepEqual(copy.items, paid.items)
  assert.equal(copy.ticket.messages.length, 2)
  assert.equal((await s.dash()).stats.delivered, 1)
  s.sim.step(WEEK)
  await error(s.request('/api/order', undefined, buyer), 404, 'not_found')
  await s.login()
  assert.equal((await s.details(row.id)).ticketExpired, true)
  await error(s.request('/api/admin/orders/' + row.id + '/ticket', { body: 'Late' }, 'admin'), 409, 'ticket_expired')
  await s.admin('orders/' + row.id + '/ticket', { close: true })
  assert.equal((await s.details(row.id)).ticket.status, 'closed')
})

test('empty expiry releases all rows and the global coupon once, late retries stay expired', async (t) => {
  const { s, first, db } = await setup(t)
  const { row, buyer, body } = await submitBasket(s, first)
  s.sim.step(1800100)
  assert.equal((await s.refresh(buyer)).state, 'expired')
  assert.equal((await s.order(buyer, body)).id, row.id)
  assert.equal((await s.refresh(buyer)).state, 'expired')
  assert.equal(await countState(db, 'free'), 4)
  assert.equal((await s.dash()).coupons[0].used, 0)
  const again = await s.order(proof(), body)
  assert.notEqual(again.address, row.address)
  assert.equal(await countState(db, 'held'), 3)
})

test('interruption on the last product rolls back verification and every code, then retries once', async (t) => {
  const { s, first, db } = await setup(t)
  const { row, buyer } = await submitBasket(s, first)
  await run(db, `CREATE TRIGGER simulation_failure AFTER UPDATE OF state ON codes
    WHEN NEW.state='sent' AND (SELECT count(*) FROM codes WHERE state='sent')=3
    BEGIN SELECT RAISE(ABORT,'offline'); END`)
  s.sim.fund(row.address)
  s.sim.step()
  const delayed = await s.refresh(buyer)
  assert.equal(delayed.state, 'pending')
  assert.deepEqual(delayed.codes, [])
  assert.equal(await countState(db, 'sent'), 0)
  assert.equal(await countState(db, 'held'), 3)
  assert.equal((await s.dash()).stats.sales, '0')
  await run(db, 'DROP TRIGGER simulation_failure')
  s.sim.step(32000)
  await Promise.all([s.refresh(buyer), s.tick(), s.refresh(buyer)])
  assert.deepEqual((await s.lookup(buyer)).codes, ['A-01', 'A-02', 'SECOND-KEY'])
  assert.equal(await countState(db, 'sent'), 3)
  const { stats, coupons } = await s.dash()
  assert.deepEqual([stats.delivered, stats.sales, coupons[0].used], [1, '9.900002', 1])
})

test('two carts contending for a single unit cannot strand reservations on the other product', async (t) => {
  const { s, first, db } = await setup(t, ['A-01', 'A-02', 'A-03', 'A-04'])
  const body = { ...await basketCase(s, first), coupon: null, expectedAmount: '11.000002' }
  const attempts = await Promise.all([proof(), proof()].map((token) => s.request('/api/orders', body, token)))
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409])
  assert.equal((await attempts.find((r) => r.status === 409).json()).error, 'out_of_stock')
  assert.equal((await one(db, 'SELECT count(*) AS n FROM cart_lines')).n, 2)
  assert.equal(await countState(db, 'free'), 2)
  assert.equal(await countState(db, 'held'), 3)
  assert.equal(s.sim.records.size, 1)
})

test('reject malformed, stale, unsupported, unconfirmed and ambiguous purchases before reserving', async (t) => {
  const { s, first, db } = await setup(t)
  const body = await basketCase(s, first)
  const [a, b] = body.items
  await s.admin('coupon', { code: 'ITEM', productId: first, limit: 1, discount: '1' })
  await s.admin('product', local({ fulfillment: 'manual', codes: [], name: 'Manual' }))
  const manual = (await s.data('/api/shop')).products.find((p) => p.fulfillment)
  assert.equal(manual.basket, undefined)
  for (const change of [
    { items: [] }, { items: [a] }, { items: [a, a] }, { items: [a, null] }, { items: [a, ...Array(10).fill(b)] },
    { items: [a, { ...b, version: undefined }] }, { items: [a, { ...b, quantity: 0 }] }, { quantity: 3 },
    { price: '13.5' }, { productId: first }, { answer: 'unexpected' }, { expectedAmount: undefined },
  ]) await error(s.request('/api/orders', { ...body, ...change }, proof()), 400, 'bad_request')
  for (const [change, code] of [
    [{ items: [a, { ...b, quantity: 9 }] }, 'quantity_limit'],
    [{ items: [a, { ...b, price: '3.000001' }] }, 'price_changed'],
    [{ items: [a, { ...b, version: b.version + 1 }] }, 'price_changed'],
    [{ items: [a, { ...b, productId: manual.id }] }, 'basket_unavailable'],
    [{ expectedAmount: '9.9' }, 'price_changed'],
    [{ coupon: 'ITEM' }, 'invalid_coupon'],
  ]) await error(s.request('/api/orders', { ...body, ...change }, proof()), 409, code)
  assert.equal(await countState(db, 'free'), 4)
  assert.equal(s.sim.records.size, 0)
  assert.equal((await s.dash()).coupons.every((c) => c.used === 0), true)
})

test('SQL rejects stale versions, arbitrary subtotals and insufficient inventory with the coupon intact', async (t) => {
  const { s, first, db } = await setup(t)
  const { items } = await basketCase(s, first)
  const [a, b] = items.map((l, i) => ({ ...l, price: i ? 3000000 : 5250000, amount: i ? 3000000 : 8000002 }))
  const insert = (lines, amount = 9900002, price = 13500000) => run(db,
    `INSERT INTO orders(id,proof,name,amount,price,qty,discount,coupon,origin,payment_mode,channel,treasury,
      created,expires,updated,reference) VALUES(?,?,'Cart',?,?,1,?,'ALL10','local','hosted',?,?,1,2,1,?)`,
    id('o_'), id(), amount, price, price - amount, id(), treasury, JSON.stringify(lines))
  await assert.rejects(insert([a, { ...b, version: 0 }]), /stale_product/)
  await assert.rejects(insert([a, { ...b, amount: 3100000 }], 9990002), /stale_product/)
  await assert.rejects(insert([a, b], 9900002, 13500001), /stale_product/)
  await assert.rejects(insert([a, a]), /basket_unavailable/)
  await assert.rejects(insert([a, { ...b, quantity: 9 }]), /basket_unavailable/)
  await assert.rejects(insert([a, { ...b, quantity: 2, amount: 6000000 }], 12600002, 16500000), /out_of_stock/)
  assert.equal((await s.dash()).coupons[0].used, 0)
  assert.equal(await countState(db, 'held'), 0)
  assert.equal((await one(db, 'SELECT count(*) AS n FROM orders')).n, 0)
  assert.equal((await one(db, 'SELECT count(*) AS n FROM cart_lines')).n, 0)
})

test('ten distinct items with high-precision amounts still use one invoice', async (t) => {
  const { s } = await setup(t)
  for (let i = 0; i < 9; i++) await s.admin('product', local({ codes: ['UNIQUE-' + i], price: '999999.999999' }))
  const items = (await s.data('/api/shop')).products.map(({ id, version, price }) =>
    ({ productId: id, version, price, quantity: 1 }))
  await s.admin('coupon', { code: 'MICRO', percent: '0.01', limit: 3 })
  const input = { productId: 'p_basket', items, coupon: 'MICRO' }
  const quote = await s.data('/api/quote', input)
  assert.equal(quote.unitPrice, '9000005.249991')
  assert.equal(quote.couponDiscount, '900.000524')
  const buyer = proof()
  const row = await s.order(buyer, { ...input, expectedAmount: quote.amount })
  assert.equal(row.amount, '8999105.249467')
  s.sim.fund(row.address)
  s.sim.step()
  const result = await s.refresh(buyer)
  assert.equal(result.state, 'delivered')
  assert.equal(new Set(result.codes).size, 10)
  assert.equal(s.sim.records.size, 1)
})
