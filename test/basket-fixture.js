import assert from 'node:assert/strict'
import { error, local, proof } from './shop-fixture.js'

export async function basketCase(s, first, second = null) {
  const b = second ?? (await s.admin('product', local({
    name: '双语字典', group: '字典', variant: '年版', price: '3', codes: ['SECOND-KEY'],
    instructions: 'SECOND-GUIDE', stockDisplay: 'status',
  }))).id
  await s.admin('tiers', { productId: first, tiers: [{ quantity: 2, price: '4.000001' }] })
  await s.admin('coupon', { code: 'ALL10', percent: '10', minimum: '11', limit: 1 })
  const products = (await s.data('/api/shop')).products
  const items = [first, b].map((productId, i) => {
    const p = products.find((r) => r.id === productId)
    assert.equal(p.basket, true)
    return { productId, price: p.price, quantity: i ? 1 : 2, version: p.version }
  })
  return { productId: 'p_basket', items, coupon: 'ALL10', expectedAmount: '9.900002' }
}

export async function submitBasket(s, first) {
  const body = await basketCase(s, first)
  const quote = await s.data('/api/quote', body)
  assert.equal(quote.amount, body.expectedAmount)
  assert.equal(quote.unitPrice, '11.000002')
  assert.equal(quote.tierDiscount, '2.499998')
  assert.equal(quote.couponDiscount, '1.1')
  assert.equal(quote.discount, '3.599998')
  assert.equal(quote.items.length, 2)
  assert.deepEqual(quote.items.map((i) => i.amount), ['8.000002', '3'])
  assert.equal(JSON.stringify(quote).includes('SECOND-GUIDE'), false)
  const buyer = proof()
  const [row, retry] = await Promise.all([s.order(buyer, body), s.order(buyer, body)])
  assert.equal(row.id, retry.id)
  assert.equal(row.price, '13.5')
  assert.equal(row.quantity, 1)
  assert.equal(row.amount, quote.amount)
  assert.equal(row.items[1].variant, '年版')
  assert.equal(JSON.stringify(row).includes('SECOND-'), false)
  assert.deepEqual(row.items.flatMap((i) => i.codes), [])
  await error(s.request('/api/orders', { ...body, items: body.items.toReversed() }, buyer), 409, 'conflict')
  const details = await s.details(row.id)
  assert.deepEqual(details.items, quote.items)
  assert.equal(details.quantity, 3)
  const second = (await s.dash()).products.find((p) => p.id === body.items[1].productId)
  assert.deepEqual([second.stock, second.held, second.sold], [0, 1, 0])
  return { buyer, row, body }
}
