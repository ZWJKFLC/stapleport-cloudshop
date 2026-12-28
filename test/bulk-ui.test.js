import assert from 'node:assert/strict'
import test from 'node:test'
import { bulkFilter, bulkPayload, bulkPrice } from '../public/admin/bulk.js'
import { local, merchant, store } from './shop-fixture.js'

const sample = (n, options) => ({
  id: 'p_' + n.toString(16).padStart(32, '0'), name: '商品' + n, category: '指南', active: false,
  source: 'local', stock: 3, price: '5.25', version: n, ...options,
})
const publish = { action: 'publish' }
const fixed = { action: 'price', mode: 'fixed', price: '2' }
const change = (price, percent, mode = 'increase') => bulkPrice(price, { percent, mode })

test('migration, availability, fulfillment, exact category and text filters are applied together', () => {
  const fresh = sample(1, { migrationSku: 'REF-012', group: '夏季', variant: 'Plus' })
  const old = sample(2, { active: true, migrationSku: 'REF-013' })
  const manual = sample(3, { fulfillment: 'manual', category: '', stock: null })
  const peer = sample(4, { source: 'peer', category: '指南二' })
  const dujiao = sample(5, { source: 'dujiao' })
  const list = [fresh, old, manual, peer, dujiao]
  for (const query of ['商品1', '夏季', '  PLUS ', fresh.id, 'ref-01', '指南']) {
    const shown = bulkFilter(list, { source: 'migrated', status: 'inactive', query, category: '指南' })
    assert.deepEqual(shown, [fresh])
  }
  assert.deepEqual(bulkFilter(list, { source: 'migrated', status: 'active' }), [old])
  assert.deepEqual(bulkFilter(list, { category: '' }), [manual])
  assert.deepEqual(bulkFilter(list, { source: 'local' }), [fresh, old, manual])
  assert.deepEqual(bulkFilter(list, { source: 'manual' }), [manual])
  assert.deepEqual(bulkFilter(list, { source: 'automatic' }), [fresh, old])
  assert.deepEqual(bulkFilter(list, { source: 'supply', category: '指南' }), [dujiao])
  assert.deepEqual(bulkFilter(list, { source: 'peer', query: '指南' }), [peer])
})

test('markup and markdown round the final price half up at the sixth decimal', () => {
  assert.equal(change('2.00005', '1'), '2.020051')
  assert.equal(change('2.00005', '1', 'decrease'), '1.98005')
  assert.equal(change('10.005', '0.01'), '10.006001')
  assert.equal(change('999999.999999', '99.99', 'decrease'), '100')
  assert.equal(change('10000', '99.99', 'decrease'), '1')
  assert.equal(change('1', '99999900'), '1000000')
  for (const percent of [null, 1, '', '0', '0.00', '00.1', '-1', '+1', '1.005', '1e1', '10%'])
    assert.throws(() => change('5', percent), /比例/)
  for (const percent of ['100', '100.01']) assert.throws(() => change('5', percent, 'decrease'), /比例/)
  assert.throws(() => change('0.1', '0.01', 'decrease'), { code: 'invalid_amount' })
  assert.throws(() => change('1000000', '0.01'), { code: 'invalid_amount' })
  assert.throws(() => change('5', '1', 'multiply'), /调价方式/)
  for (const price of [1, '.9', '0.099999', '1000000.000001', '1.0000001', '1e5', '2 USDT'])
    assert.throws(() => bulkPayload([sample(1)], { ...fixed, price }), /商品1.*新零售价/)
})

test('one incompatible item or invalid selection rejects the batch before preview', () => {
  const many = Array.from({ length: 51 }, (_, i) => sample(i))
  assert.equal(bulkPayload(many.slice(1), publish).items.length, 50)
  for (const items of [[], many]) assert.throws(() => bulkPayload(items, publish), /1 至 50/)
  const [p] = many
  assert.throws(() => bulkPayload([p, p], publish), /刷新/)
  for (const value of [
    { id: 'bad' }, { id: [p.id] }, { version: -1 }, { version: '0' }, { version: 0.1 },
    { version: Number.MAX_SAFE_INTEGER },
  ]) assert.throws(() => bulkPayload([{ ...p, ...value }], publish), /刷新/)
  assert.throws(() => bulkPayload([p], { action: 'unknown' }), /批量操作/)
  for (const patch of [{ active: true }, { stock: 0 }, { source: 'peer', stock: null, stockIssue: 'price_changed' }])
    assert.throws(() => bulkPayload([p, sample(2, patch)], publish), /商品2.*请先调整选择/)
  assert.throws(() => bulkPayload([p], { action: 'unpublish' }), /已下架/)
  for (const source of ['dujiao', 'peer'])
    assert.throws(() => bulkPayload([p, sample(2, { source })], fixed), /上游/)
})

test('only explicit fields are serialized, including an empty category when clearing it', () => {
  const p = sample(0, {
    stock: null, fulfillment: 'manual', description: 'PRIVATE', instructions: 'PRIVATE', cost: '3',
    wholesale: '2', migrationSku: 'SKU', codes: ['PRIVATE'],
  })
  const item = { id: p.id, version: 0 }
  const options = { ...fixed, category: '指南', percent: '20' }
  for (const action of ['publish', 'unpublish']) {
    const sent = bulkPayload([{ ...p, active: action === 'unpublish' }], { ...options, action })
    assert.deepEqual(sent, { action, items: [item] })
  }
  assert.deepEqual(bulkPayload([p], options), { action: 'price', items: [{ ...item, price: '2' }] })
  const rename = (category) => bulkPayload([p], { ...options, action: 'category', category })
  for (const value of ['', '  图集 ', '册'.repeat(32)])
    assert.deepEqual(rename(value), { action: 'category', items: [item], category: value.trim() })
  for (const value of [null, 1, '册'.repeat(33), 'a\nb', 'a\tb', 'a\u2029b', 'a\u202eb'])
    assert.throws(() => rename(value), /分类/)
})

test('the preview payload updates only matching migrated products and respects later revisions', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ active: false, wholesale: '1.5' }) }))
  for (const [sku, price] of [['GUIDE-1', '2.00005'], ['GUIDE-2', '5.25']])
    await s.admin('migration', { ...local({ price, codes: [sku + '-A'] }), sku, description: '' })
  const migrated = async () => bulkFilter((await s.dash()).products, { source: 'migrated' })
  const before = await migrated()
  assert.equal(before.length, 2)
  const post = (payload) => s.admin('products/bulk', payload)
  await post(bulkPayload(before, publish))
  const active = await migrated()
  assert(active.every((p) => p.active && p.stock === 1))
  const draft = bulkPayload(active, { action: 'price', mode: 'decrease', percent: '1' })
  assert.deepEqual(draft.items.map((item) => item.price).sort(), ['1.98005', '5.1975'])
  await post(draft)
  const after = await migrated()
  assert.deepEqual(after.map((p) => p.price).sort(), ['1.98005', '5.1975'])
  await post(bulkPayload([after[0]], { action: 'category', category: '试读' }))
  const stale = bulkPayload(after, { action: 'unpublish' })
  assert.equal((await s.request('/api/admin/products/bulk', stale, 'admin')).status, 409)
  assert((await migrated()).every((p) => p.active && p.stock === 1))
  const untouched = (await s.dash()).products.find((p) => p.id === id)
  assert.deepEqual([untouched.active, untouched.price, untouched.wholesale, untouched.stock], [false, '5.25', '1.5', 1])
})
