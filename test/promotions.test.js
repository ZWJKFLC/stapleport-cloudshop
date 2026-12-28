import assert from 'node:assert/strict'
import test from 'node:test'
import { id, one, run } from '../src/basic.js'
import { promotionDetails, withTiers } from '../src/promotions.js'
import { error, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'

async function setup(t, options = {}) {
  const s = await store(t)
  const codes = Array.from({ length: 10 }, (_, i) => 'tier-' + i)
  const { id: productId } = await s.open(merchant({ firstProduct: local({ codes, ...options }) }))
  const tiers = (values) => s.admin('tiers', { productId, tiers: values })
  const quote = (extra) => s.data('/api/quote', purchase(productId, extra))
  const product = async () => (await s.data('/api/shop')).products.find((p) => p.id === productId)
  const ctx = { db: s.env.DB, clock: s.sim.clock }
  return { s, productId, tiers, quote, product, ctx }
}

function reserve(ctx, pid, qty, discount, coupon, now = ctx.clock()) {
  return run(
    ctx.db,
    `INSERT INTO orders(id,proof,product,name,amount,price,qty,discount,coupon,origin,
       payment_mode,channel,treasury,created,expires,updated)
     SELECT ?,?,id,name,price*?-?,price,?,?,?,origin,'hosted',?,?,?,?,? FROM products WHERE id=?`,
    id('o_'), id(), qty, discount, qty, discount, coupon, id(), treasury, now, now + 1800000, now, pid,
  )
}

test('legacy fixed coupons and historical orders need no promotion rules or recalculation', async (t) => {
  const { s, productId, ctx, quote } = await setup(t)
  await run(ctx.db, "INSERT INTO coupons(code,discount,cap,active) VALUES('OLD',4250000,1,1)")
  const legacy = { code: 'OLD', discount: '4.25', limit: 1, active: true, used: 0 }
  assert.deepEqual((await s.dash()).coupons, [legacy])
  assert.equal((await quote({ coupon: 'old' })).amount, '1')
  const row = await s.order(proof(), purchase(productId, { coupon: 'old' }))
  assert.equal(row.amount, '1')
  assert.equal(row.couponDiscount, '4.25')
  assert.equal(row.tierDiscount, '0')
  assert.deepEqual(await promotionDetails(ctx, { id: 'historical', price: 5250000, qty: 2, discount: 1250000 }), {
    unitPrice: '5.25', tierDiscount: '0', couponDiscount: '1.25',
  })
  await s.admin('coupon', { code: 'old', discount: '5.150001', limit: 2 })
  await error(s.request('/api/quote', purchase(productId, { coupon: 'old' })), 409, 'invalid_coupon')
  await assert.rejects(reserve(ctx, productId, 1, 5150001, 'OLD'), /invalid_coupon/)
  assert.equal((await s.dash()).coupons[0].used, 1)
})

test('tier pricing stacks with a scoped percentage after the minimum and survives rule edits', async (t) => {
  const { s, productId, product, tiers, quote } = await setup(t)
  const original = await product()
  assert(!('tiers' in original))
  const schedule = [{ quantity: 2, price: '4.000001' }, { quantity: 5, price: '3.005' }]
  await tiers(schedule)
  const current = await product()
  assert.deepEqual(current.tiers, schedule)
  assert(current.version > original.version)
  assert.equal((await quote({ quantity: 1 })).amount, '5.25')
  assert.equal((await quote({ quantity: 4 })).amount, '16.000004')
  assert.equal((await quote({ quantity: 5 })).amount, '15.025')
  const code = 'COMBINED'
  const rule = { code, percent: '12.75', productId, limit: 2, minimum: '12.000003' }
  await s.admin('coupon', rule)
  assert.deepEqual((await s.dash()).coupons, [{ ...rule, used: 0, active: true }])
  assert(!JSON.stringify(await s.data('/api/shop')).includes(code))
  const expected = {
    unitPrice: '4.000001', amount: '10.470003', discount: '5.279997', tierDiscount: '3.749997', couponDiscount: '1.53',
  }
  const data = purchase(productId, { quantity: 3, coupon: code, version: current.version })
  assert.deepEqual(await quote(data), expected)
  assert.equal((await s.dash()).coupons[0].used, 0)
  await error(s.request('/api/orders', { ...data, expectedAmount: '10.470004' }, proof()), 409, 'price_changed')
  const key = proof()
  const body = { ...data, expectedAmount: expected.amount }
  const saved = await s.order(key, body)
  await tiers([])
  assert(!('tiers' in await product()))
  await s.admin('coupon', { code, discount: '0.1', limit: 2 })
  await error(s.request('/api/orders', data, proof()), 409, 'price_changed')
  assert.equal((await quote({ quantity: 3, coupon: code })).amount, '15.65')
  for (const row of [saved, await s.lookup(key), await s.details(saved.id), await s.order(key, body)]) {
    assert.equal(row.id, saved.id)
    for (const [k, value] of Object.entries(expected)) assert.equal(row[k], value)
  }
  assert.equal((await s.dash()).coupons[0].used, 1)
})

test('quote and reservation both enforce coupon scope, timing, active status, minimum and current amount', async (t) => {
  const { s, productId, ctx, tiers, quote } = await setup(t)
  const { id: other } = await s.admin('product', local())
  const startsAt = ctx.clock() + 1000
  const endsAt = startsAt + 1000
  const rule = { code: 'WINDOW', productId, percent: '25', minimum: '8', limit: 4, startsAt, endsAt }
  await tiers([{ quantity: 2, price: '4' }])
  await s.admin('coupon', rule)
  const body = purchase(productId, { quantity: 2, coupon: rule.code })
  const denied = async () => {
    await error(s.request('/api/quote', body), 409, 'invalid_coupon')
    await assert.rejects(reserve(ctx, productId, 2, 4500000, rule.code), /invalid_coupon/)
  }
  await denied()
  s.sim.step(1000)
  assert.equal((await quote(body)).amount, '6')
  await assert.rejects(reserve(ctx, productId, 2, 4500000, rule.code, endsAt), /invalid_coupon/)
  await s.admin('coupon', { ...rule, minimum: '8.000001' })
  await denied()
  await s.admin('coupon', { ...rule, productId: other })
  await denied()
  await s.admin('coupon', { ...rule, active: false })
  await denied()
  await s.admin('coupon', { ...rule, percent: '24.99' })
  await assert.rejects(reserve(ctx, productId, 2, 4500000, rule.code), /invalid_coupon/)
  await s.admin('coupon', rule)
  await assert.rejects(reserve(ctx, productId, 2, 0, null), /stale_product/)
  await assert.rejects(reserve(ctx, productId, 2, 2500001, null), /stale_product/)
  await reserve(ctx, productId, 2, 2500000, null)
  await reserve(ctx, productId, 2, 4500000, rule.code)
  s.sim.step(1000)
  await denied()
  assert.deepEqual((await s.dash()).coupons, [{ ...rule, used: 1, active: true }])
})

test('high-value percentage rounds down once in integer micro-units in both quote and SQLite', async (t) => {
  const price = '999999.999989'
  const { s, productId, quote } = await setup(t, { price })
  await s.admin('coupon', { code: 'BIG', percent: '98.99', limit: 1 })
  const body = purchase(productId, { price, quantity: 9, coupon: 'BIG' })
  const exact = await quote(body)
  assert.equal(exact.couponDiscount, '8909099.999901')
  assert.equal(exact.amount, '90900')
  assert.equal((await s.order(proof(), body)).amount, exact.amount)
})

test('only one buyer reserves the last coupon slot, unpaid expiry frees it and payment consumes it', async (t) => {
  const { s, productId, ctx } = await setup(t)
  const rule = { code: 'LAST', productId, percent: '10', limit: 1 }
  await s.admin('coupon', rule)
  const keys = [proof(), proof()]
  const body = purchase(productId, { coupon: rule.code })
  const results = await Promise.all(keys.map((k) => s.request('/api/orders', body, k)))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  await error(results.find((r) => !r.ok), 409, 'invalid_coupon')
  const winner = keys[results.findIndex((r) => r.ok)]
  await assert.rejects(reserve(ctx, productId, 1, 525000, rule.code), /invalid_coupon/)
  assert.equal((await s.dash()).products[0].stock, 9)
  s.sim.step(1800100)
  await s.tick()
  assert.equal((await s.refresh(winner)).state, 'expired')
  assert.equal((await s.dash()).coupons[0].used, 0)
  const key = proof()
  const row = await s.order(key, body)
  s.sim.fund(row.address)
  s.sim.step()
  assert.equal((await s.refresh(key)).state, 'delivered')
  s.sim.step(1800100)
  await s.tick()
  assert.equal((await s.dash()).coupons[0].used, 1)
  assert.equal((await one(ctx.db, 'SELECT count(*) AS n FROM order_promotions')).n, 2)
})

test('failed reservations or a cap below existing usage never mutate the rules', async (t) => {
  const { s, ctx, productId } = await setup(t, { codes: ['first', 'last'] })
  const rule = { code: 'LOCKED', productId, percent: '10.01', minimum: '2', limit: 3 }
  await s.admin('coupon', rule)
  for (let i = 0; i < 2; i++) await s.order(proof(), purchase(productId, { coupon: rule.code }))
  await assert.rejects(reserve(ctx, productId, 1, 525525, rule.code), /out_of_stock/)
  const proposed = { code: rule.code, discount: '4', limit: 1, active: false }
  await error(s.request('/api/admin/coupon', proposed, 'admin'), 409, 'conflict')
  assert.deepEqual((await s.dash()).coupons, [{ ...rule, active: true, used: 2 }])
  assert.equal((await one(ctx.db, 'SELECT count(*) AS n FROM order_promotions')).n, 2)
})

test('invalid coupon combinations are rejected and the smallest valid rate is exact', async (t) => {
  const { s, quote } = await setup(t)
  const submit = (data) => s.request('/api/admin/coupon', { code: 'NEW', limit: 1, ...data }, 'admin')
  for (const percent of ['0', '0.00', '0.001', '99.999', '100', '-1', '1e1', '5%', 1, true, '', undefined])
    await error(submit({ percent }), 400, 'bad_request')
  for (const data of [
    { percent: '2' }, { minimum: '-1' }, { minimum: '10000000.000001' },
    { startsAt: 1, endsAt: 1 }, { startsAt: 2, endsAt: 1 }, { startsAt: -1 },
    { endsAt: 253402300800000 }, { startsAt: '123' }, { limit: 0 }, { limit: 1.5 },
  ]) await error(submit({ discount: '1', ...data }), 400, 'bad_request')
  await error(submit({ discount: '1', productId: 'missing' }), 404, 'not_found')
  assert.deepEqual((await s.dash()).coupons, [])
  await s.admin('coupon', { code: 'NEW', percent: '0.01', startsAt: 0, limit: 1 })
  assert.equal((await quote({ coupon: 'NEW' })).couponDiscount, '0.000525')
  assert.equal((await s.dash()).coupons[0].startsAt, 0)
})

test('invalid schedules never replace existing prices and threshold totals cannot fall below 0.1 USDT', async (t) => {
  const { s, productId, product, tiers, quote } = await setup(t)
  const small = { quantity: 2, price: '0.5' }
  await tiers([small])
  assert.equal((await quote({ quantity: 2 })).amount, '1')
  const pending = await s.order(proof(), purchase(productId, { quantity: 2 }))
  assert.equal(pending.tierDiscount, '9.5')
  assert.equal(pending.couponDiscount, '0')
  assert.equal(pending.unitPrice, '0.5')
  await s.admin('coupon', { code: 'SMALL', percent: '90.01', limit: 1 })
  await error(s.request('/api/quote', purchase(productId, { quantity: 2, coupon: 'SMALL' })), 409, 'invalid_coupon')
  for (const invalid of [
    null, {}, [null], [{ quantity: 1, price: '4' }], [{ quantity: 11, price: '3' }],
    [{ quantity: '2', price: '3' }], [{ quantity: 2, price: '5.25' }],
    [{ quantity: 2, price: '0.049999' }], [{ quantity: 2, price: '1.0000001' }],
    [small, { quantity: 2, price: '0.4' }], [small, { quantity: 3, price: '0.5' }],
    [{ quantity: 4, price: '2' }, small],
  ]) await error(s.request('/api/admin/tiers', { productId, tiers: invalid }, 'admin'), 400, 'bad_request')
  assert.deepEqual((await product()).tiers, [small])
  const { id: manual } = await s.admin('product', local({ fulfillment: 'manual', codes: [], capacity: 1 }))
  await error(s.request('/api/admin/tiers', { productId: manual, tiers: [small] }, 'admin'), 404, 'not_found')
})

test('lower limits and base prices retire unreachable tiers permanently and guard stale inserts', async (t) => {
  const { s, ctx, productId, product, tiers } = await setup(t)
  const edit = (maxQuantity, price = '5.25') =>
    s.admin('product', local({ id: productId, codes: [], maxQuantity, price }))
  const schedule = [
    { quantity: 2, price: '4' }, { quantity: 3, price: '3.5' },
    { quantity: 4, price: '3' }, { quantity: 10, price: '2' },
  ]
  await tiers(schedule)
  const current = await product()
  const [limited] = await withTiers(ctx, [{ ...current, maxQuantity: 2 }])
  assert.deepEqual(limited.tiers, schedule.slice(0, 1))
  await edit(4)
  assert.deepEqual((await product()).tiers, schedule.slice(0, 3))
  await edit(3, '4')
  assert.deepEqual((await product()).tiers, [schedule[1]])
  await error(s.request('/api/admin/tiers', { productId, tiers: [schedule[2]] }, 'admin'), 400, 'bad_request')
  const insert = (qty, price) => run(
    ctx.db, 'INSERT INTO product_tiers(product,quantity,price,active) VALUES(?,?,?,1)', productId, qty, price,
  )
  await assert.rejects(insert(5, 2000000), /stale_quote/)
  await assert.rejects(insert(2, 4000000), /stale_quote/)
  await edit(10)
  assert.deepEqual((await product()).tiers, [schedule[1]])
  await edit(1)
  assert(!('tiers' in await product()))
  await edit(10)
  assert(!('tiers' in await product()))
})
