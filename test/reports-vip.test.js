import assert from 'node:assert/strict'
import test from 'node:test'
import { all, run } from '../src/basic.js'
import { requestReport } from '../public/admin/reports-query.js'
import { ordersFile } from '../public/admin/reports-csv.js'
import { basketCase } from './basket-fixture.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'

test('member discounts merge by category without exposing their keys, even beside an ordinary VIP coupon', async (t) => {
  const shop = await store(t)
  const codes = Array.from({ length: 8 }, (_, i) => 'private-card-' + i)
  const { id } = await shop.open(merchant({ firstProduct: local({ codes }) }))
  await shop.admin('tiers', { productId: id, tiers: [{ quantity: 2, price: '4.5' }] })
  await shop.admin('coupon', { code: 'VIP', discount: '1', limit: 5 })
  await shop.admin('loyalty', {
    active: true, version: 0, levels: [{ name: '普通会员', minimum: '1', percent: '5' }],
  })
  const buy = async (coupon, quantity = 1, paid = true) => {
    const bearer = proof()
    const terms = purchase(id, { quantity, coupon })
    const quote = await shop.data('/api/quote', terms)
    const order = await shop.order(bearer, { ...terms, expectedAmount: quote.amount })
    if (paid) {
      shop.sim.fund(order.address)
      shop.sim.step(20000)
      assert.equal((await shop.refresh(bearer)).state, 'delivered')
    }
    return { id: order.id, bearer }
  }
  const discounts = []
  for (let i = 0; i < 3; i++) {
    const receipt = await buy()
    const card = await shop.data('/api/order/loyalty', {}, receipt.bearer)
    assert.equal(card.name, '普通会员')
    assert.equal(card.percent, '5')
    discounts.push(card.code)
  }
  assert.equal(new Set(discounts).size, 3)
  const tiered = await buy(discounts[0], 2)
  const other = await buy(discounts[1])
  const plain = await buy('VIP')
  await buy(discounts[2], 1, false)
  const keys = (await all(shop.env.DB, "SELECT DISTINCT coupon FROM orders WHERE coupon GLOB '!*'"))
    .map((row) => row.coupon)
  assert.equal(keys.length, 3)
  for (const key of keys) assert.match(key, /^![a-f0-9]{64}$/)

  const path = '/api/admin/reports'
  const report = await shop.admin('reports')
  assert.deepEqual((await shop.dash()).coupons.map((c) => c.code), ['VIP'])
  assert.deepEqual(report.coupons.map((c) => c.code), ['@VIP', 'VIP'])
  assert.deepEqual(report.coupons[0], {
    code: '@VIP', orders: 3, verified: 2, unpaid: 1, expired: 0, unconfirmed: 0,
    couponDiscount: '0.7125', received: '13.5375', sales: '13.5375',
  })
  const ordinary = await shop.data(path, undefined, 'admin', { 'X-Report-Coupon': 'VIP' })
  assert.deepEqual(ordinary.orders.map((o) => o.id), [plain.id])
  const headers = { 'X-Report-Coupon': '@VIP' }
  const members = await shop.data(path, undefined, 'admin', headers)
  assert.equal(members.couponFilter, '@VIP')
  assert.equal(members.totals.orders, 3)
  assert.equal(members.totals.discount, '2.2125')
  assert(members.orders.every((o) => o.coupon === '@VIP'))
  const file = await (await shop.request(path + '/orders.csv', undefined, 'admin')).text()
  assert.equal(file.split('"会员折扣"').length - 1, 3)
  assert(file.includes('"VIP"'))
  assert(!file.includes('@VIP'))
  const output = JSON.stringify([report, members, ordinary]) + file
  for (const key of keys) assert(!output.includes(key.slice(1)))
  for (const value of [...discounts, ...codes, tiered.bearer, other.bearer]) assert(!output.includes(value))
  for (const url of [path, path + '/orders.csv']) {
    await error(shop.request(url + '?coupon=%40VIP', undefined, 'admin'), 400, 'bad_request')
    await error(shop.request(url, undefined, null, headers), 401, 'unauthorized')
    await error(shop.request(url, undefined, 'admin', { 'X-Report-Coupon': '@ANY' }), 400, 'invalid_coupon')
    for (const value of [keys[0], discounts[0]]) {
      const blocked = await shop.request(url, undefined, 'admin', { 'X-Report-Coupon': value })
      assert.equal(blocked.status, 400)
      assert(!(await blocked.text()).includes(value.slice(1)))
    }
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert(!url.includes('VIP'))
    assert.equal(opts.headers['X-Report-Coupon'], '@VIP')
    return shop.request(url, undefined, 'admin', opts.headers)
  })
  const filters = new URLSearchParams({ product: id, status: 'verified' })
  for (const code of [keys[0], '@OTHER', '@vip']) {
    await assert.rejects(requestReport(filters, code), { code: 'bad_request' })
  }
  assert.equal(fetch.mock.callCount(), 0)
  const filtered = await requestReport(filters, '@VIP')
  assert.deepEqual(filtered.orders.map((o) => o.id), [other.id, tiered.id])
  const csv = await (await ordersFile(filters, 2, undefined, '@VIP')).text()
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(csv.split('"会员折扣"').length - 1, 2)
  assert(!csv.includes(plain.id) && !csv.includes('VIP'))
  assert(csv.includes('"1.5","会员折扣","0.45"'))
  for (const key of keys) assert(!csv.includes(key.slice(1)))
})

test('a card-shaped report filter can only identify an existing merchant coupon', async (t) => {
  const shop = await store(t)
  const { id } = await shop.open(merchant({ firstProduct: local() }))
  const original = 'VIP-' + 'ABCDEF0123'.repeat(2)
  const unknown = 'VIP-' + '0000000000'.repeat(2)
  await run(shop.env.DB, 'INSERT INTO coupons(code,discount,cap,active) VALUES(?,250000,1,1)', original)
  const order = await shop.order(proof(), purchase(id, { coupon: original, expectedAmount: '5' }))
  await run(shop.env.DB, 'UPDATE coupons SET active=0 WHERE code=?', original)
  const path = '/api/admin/reports'
  for (const url of [path, path + '/orders.csv']) {
    const response = await shop.request(url, undefined, 'admin', { 'X-Report-Coupon': original })
    assert.equal(response.status, 200)
    const text = await response.text()
    assert(text.includes(original) && text.includes(order.id))
    for (const code of [unknown, unknown.toLowerCase()]) {
      await error(shop.request(url, undefined, 'admin', { 'X-Report-Coupon': code }), 400, 'invalid_coupon')
    }
  }
  const members = await shop.data(path, undefined, 'admin', { 'X-Report-Coupon': '@VIP' })
  assert.equal(members.totals.orders, 0)
})

test('a member basket retains its original discount and line allocation after loyalty is disabled', async (t) => {
  const shop = await store(t)
  const firstProduct = local({ codes: ['FIRST-CARD', 'SECOND-CARD', 'THIRD-CARD'] })
  const { id } = await shop.open(merchant({ firstProduct }))
  const level = { name: '普通会员', minimum: '1', percent: '5' }
  await shop.admin('loyalty', { active: true, version: 0, levels: [level] })
  const seed = proof()
  const original = await shop.order(seed, purchase(id))
  shop.sim.fund(original.address)
  shop.sim.step(20000)
  assert.equal((await shop.refresh(seed)).state, 'delivered')
  const { code } = await shop.data('/api/order/loyalty', {}, seed)
  const { productId, items } = await basketCase(shop, id)
  const body = { productId, items, coupon: code }
  const quote = await shop.data('/api/quote', body)
  assert.equal(quote.amount, '10.450002')
  const secret = proof()
  const basket = await shop.order(secret, { ...body, expectedAmount: quote.amount })
  shop.sim.fund(basket.address)
  shop.sim.step(20000)
  assert.equal((await shop.refresh(secret)).state, 'delivered')
  await shop.admin('loyalty', { active: false, version: 1, levels: [{ ...level, percent: '15' }] })
  const headers = { 'X-Report-Coupon': '@VIP' }
  const filter = '?product=' + items[1].productId
  const report = await shop.data('/api/admin/reports' + filter, undefined, 'admin', headers)
  assert.equal(report.cartOrders, 1)
  assert.equal(report.totals.quantity, 3)
  assert.equal(report.coupons[0].couponDiscount, '0.55')
  assert.equal(report.totals.sales, '10.450002')
  assert.equal(report.orders[0].tierDiscount, '2.499998')
  assert.deepEqual(report.orders[0].lines.map((line) => [line.couponDiscount, line.amount]), [
    ['0.400001', '7.600001'], ['0.149999', '2.850001'],
  ])
  const file = await (await shop.request('/api/admin/reports/orders.csv' + filter, undefined, 'admin', headers)).text()
  assert(file.includes('"会员折扣","0.55"') && file.includes('7.600001') && file.includes('2.850001'))
  const output = JSON.stringify(report) + file
  assert.doesNotMatch(output, /![a-f0-9]{64}|SECOND-|THIRD-CARD|ALL10/)
  for (const value of [seed, secret, code, basket.address]) assert(!output.includes(value))
})
