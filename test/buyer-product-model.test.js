import test from 'node:test'
import assert from 'node:assert/strict'
import {
  filterProducts,
  localQuote,
  sameGroup,
  validAnswer,
  validPricing,
  validQuote,
} from '../public/store/model.js'
import { requestQuote } from '../public/store/api.js'
import { stockLabel } from '../public/store/catalog.js'

const item = {
  id: 'p_example',
  name: '手册',
  group: 'Studio',
  variant: 'ＰＲＯ 30 天',
  stock: null,
  stockDisplay: 'status',
  maxQuantity: 6,
  price: '10.000001',
  tiers: [
    { quantity: 2, price: '4.999999' },
    { quantity: 5, price: '0.2' },
  ],
}

test('the highest eligible tier covers every unit and respects the stock and per-order limits', () => {
  assert.equal(stockLabel(item), '有货')
  assert.equal(stockLabel({ ...item, stock: 0 }), '已售罄')
  assert.equal(localQuote(item, 1).amount, '10.000001')
  assert.deepEqual(localQuote(item, 3), {
    unitPrice: '4.999999',
    amount: '14.999997',
    tierDiscount: '15.000006',
    couponDiscount: '0',
    discount: '15.000006',
  })
  assert.equal(localQuote(item, 4).amount, '19.999996')
  assert.equal(localQuote(item, 5).amount, '1')
  assert.equal(localQuote(item, 6).amount, '1.2')
  for (const quantity of [0, 2.2, NaN, 7, '2']) assert.equal(localQuote(item, quantity), null)
  assert.equal(localQuote({ ...item, stock: 2 }, 3), null)
  assert.equal(localQuote({ ...item, stock: 0 }, 1), null)
  assert.equal(localQuote({ price: '1000000', stock: 10, maxQuantity: 10 }, 10).amount, '10000000')
})

test('bad pricing data cannot produce a local total', () => {
  for (const price of ['1000000.000001', '0.099999', '02', '1e3', '1.0000001', null, 1]) {
    assert.equal(validPricing({ price }), false)
  }
  for (const tiers of [
    [null],
    {},
    null,
    [item.tiers[0], item.tiers[0]],
    [...item.tiers].reverse(),
    [{ quantity: 2, price: '0.049999' }],
    [{ quantity: 3, price: '11' }],
    [{ quantity: 11, price: '1' }],
    [{ quantity: 2, price: '4.0000001' }],
    [{ quantity: 2.5, price: '1' }],
  ]) {
    assert.equal(localQuote({ ...item, tiers }, 3), null)
  }
})

test('search includes normalized group and variant labels, while grouping follows SQLite NOCASE', () => {
  assert.deepEqual(filterProducts([item], null, 'pro 手册 STUDIO'), [item])
  assert.deepEqual(filterProducts([item], null, 'studio 60'), [])
  assert.equal(sameGroup(item, { group: 'STUDIO' }), true)
  assert.equal(sameGroup({}, {}), false)
  assert.equal(sameGroup({ group: 'Été' }, { group: 'été' }), false)
})

test('manual answers require short text and reject visible credentials and control characters', () => {
  assert.equal(validAnswer(' 用于中文排版 '), true)
  assert.equal(validAnswer('文'.repeat(240)), true)
  for (const value of [null, ' ', '文'.repeat(241), 'wc_' + 'f'.repeat(64), '0x' + '1'.repeat(64), 'a\u202eb']) {
    assert.equal(validAnswer(value), false)
  }
})

test('a quote must match the original subtotal, tier and coupon to the last micro-USDT', async (t) => {
  const input = { productId: item.id, price: item.price, quantity: 3, coupon: 'TEST' }
  const result = {
    ...localQuote(item, 3),
    couponDiscount: '0.000001',
    amount: '14.999996',
    discount: '15.000007',
  }
  assert.equal(validQuote(input, result), true)
  for (const change of [
    { amount: '14.999997' },
    { amount: '1e1' },
    { amount: '14.9999960' },
    { amount: 14.999996 },
    { unitPrice: item.price },
    { discount: '0' },
    { tierDiscount: '15' },
    { couponDiscount: '-1' },
  ]) {
    assert.equal(validQuote(input, { ...result, ...change }), false)
  }
  assert.equal(validQuote(input, localQuote(item, 3)), false)
  assert.equal(validQuote({ ...input, coupon: '' }, result), false)
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/quote')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, undefined)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.deepEqual(JSON.parse(options.body), input)
    return Response.json({ ...result, discount: '0' })
  })
  await assert.rejects(requestQuote({ ...input, proof: 'unused', answer: 'private', version: 1 }), {
    code: 'invalid_quote',
  })
})
