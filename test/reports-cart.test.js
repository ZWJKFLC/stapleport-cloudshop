import assert from 'node:assert/strict'
import test from 'node:test'
import { local, merchant, proof, store, treasury } from './shop-fixture.js'

test('admin coupon review and CSV reconcile the actual basket checkout before and after verification', async (t) => {
  const shop = await store(t)
  const product = (variant) => local({
    name: '工作手册', group: '手册', variant, price: '3',
    instructions: 'private-instruction-' + variant, codes: ['private-code-' + variant],
  })
  await shop.open(merchant({ firstProduct: product('A') }))
  for (const key of ['B', 'C']) await shop.admin('product', product(key))
  const coupon = 'BASKET-ROUND'
  await shop.admin('coupon', { code: coupon, discount: '0.000002', limit: 2 })
  const { products } = await shop.data('/api/shop')
  const items = products.sort((a, b) => b.id.localeCompare(a.id))
    .map(({ id, price, version }) => ({ productId: id, price, version, quantity: 1 }))
  const terms = { productId: 'p_basket', items, coupon }
  const { amount } = await shop.data('/api/quote', terms)
  assert.equal(amount, '8.999998')
  const receipt = proof()
  const order = await shop.order(receipt, { ...terms, expectedAmount: amount })
  const headers = { 'X-Report-Coupon': coupon }
  const filter = '?product=' + items[1].productId
  const report = () => shop.data('/api/admin/reports' + filter, undefined, 'admin', headers)
  const pending = await report()
  assert.equal(pending.cartOrders, 1)
  assert.equal(pending.totals.sales, '0')
  assert.equal(pending.coupons[0].unpaid, 1)
  assert.equal(pending.coupons[0].couponDiscount, '0')
  assert(pending.products.every((p) => p.sales === '0' && p.quantity === 0))

  shop.sim.fund(order.address)
  shop.sim.step()
  const delivered = await shop.refresh(receipt)
  assert.equal(delivered.state, 'delivered')
  const paid = await report()
  assert.equal(paid.totals.orders, 1)
  assert.equal(paid.totals.quantity, 3)
  assert.equal(paid.totals.sales, amount)
  assert.equal(paid.products.length, 3)
  assert.deepEqual(paid.coupons, [{
    code: coupon, orders: 1, verified: 1, unpaid: 0, expired: 0, unconfirmed: 0,
    received: amount, sales: amount, couponDiscount: '0.000002',
  }])
  const [detail] = paid.orders
  assert.equal(detail.id, order.id)
  assert.deepEqual(detail.lines.map((line) => line.productId), items.map((item) => item.productId))
  assert.deepEqual(detail.lines.map((line) => line.couponDiscount), ['0.000001', '0.000001', '0'])
  assert.deepEqual(detail.lines.map((line) => line.amount), ['2.999999', '2.999999', '3'])
  const response = await shop.request('/api/admin/reports/orders.csv' + filter, undefined, 'admin', headers)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-report-rows'), '1')
  const file = await response.text()
  const records = file.trimEnd().split('\r\n')
  assert.equal(records.length, 2)
  const start = records[1].lastIndexOf(',"[{')
  assert(start > 0)
  assert.deepEqual(JSON.parse(records[1].slice(start + 2, -1).replaceAll('""', '"')), detail.lines)
  const output = JSON.stringify([pending, paid]) + file
  for (const secret of ['private-', 'instructions', 'revision', 'codes', order.address, receipt, shop.key, treasury]) {
    assert(!output.includes(secret))
  }
})

test('full price and tier-only carts stay outside coupon attribution and use the original product amounts', async (t) => {
  const shop = await store(t)
  const firstProduct = local({ codes: ['A-1', 'A-2', 'A-3'] })
  const { id } = await shop.open(merchant({ firstProduct }))
  await shop.admin('product', local({ name: '手册附录', price: '3', codes: ['B-1', 'B-2'] }))
  const buy = async (quantity) => {
    const { products } = await shop.data('/api/shop')
    const items = products.map((p) => ({
      productId: p.id, price: p.price, version: p.version, quantity: p.id === id ? quantity : 1,
    }))
    const terms = { productId: 'p_basket', items }
    const { amount } = await shop.data('/api/quote', terms)
    const receipt = proof()
    const order = await shop.order(receipt, { ...terms, expectedAmount: amount })
    shop.sim.fund(order.address)
    shop.sim.step()
    await shop.refresh(receipt)
  }
  await buy(1)
  await shop.admin('tiers', { productId: id, tiers: [{ quantity: 2, price: '4.5' }] })
  await buy(2)
  const report = await shop.admin('reports?status=verified')
  assert.deepEqual(report.coupons, [])
  assert.equal(report.cartOrders, 2)
  assert.equal(report.totals.sales, '20.25')
  assert.equal(report.totals.quantity, 5)
  assert.equal(report.totals.discount, '1.5')
  assert.deepEqual(report.orders.map((o) => [o.amount, o.tierDiscount, o.couponDiscount]), [
    ['12', '1.5', '0'], ['8.25', '0', '0'],
  ])
  assert.deepEqual(report.products.map((p) => [p.quantity, p.sales]), [[3, '14.25'], [2, '6']])
  const headers = { 'X-Report-Coupon': 'UNUSED' }
  assert.equal((await shop.data('/api/admin/reports', undefined, 'admin', headers)).totals.orders, 0)
})
