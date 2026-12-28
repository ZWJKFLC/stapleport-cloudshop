import assert from 'node:assert/strict'
import test from 'node:test'
import { beijingTime, salePayload, saleStatus, stopsSale } from '../public/admin/sale.js'
import { bulkPayload } from '../public/admin/bulk.js'
import { error, local, merchant, store } from './shop-fixture.js'

const item = { source: 'local', id: 'p_' + '1'.repeat(32), version: 4, price: '5.25' }
const now = Date.UTC(2030, 11, 31, 16)
const values = { price: '1.000001', startsAt: '2030-12-31T23:59:59.999', endsAt: '2031-01-01T00:00:00.01' }
const sale = { price: values.price, startsAt: now - 1, endsAt: now + 10 }

test('Beijing sale times round-trip milliseconds across midnight independently of the browser timezone', () => {
  assert.equal(beijingTime(null), '')
  assert.equal(beijingTime(0), '1970-01-01T08:00')
  assert.equal(beijingTime(now), '2031-01-01T00:00')
  assert.equal(beijingTime(sale.startsAt), values.startsAt)
  assert.equal(beijingTime(sale.endsAt), values.endsAt)
  const payload = salePayload({ ...item, instructions: 'private' }, { ...values, codes: ['private'] }, now)
  assert.deepEqual(payload, { productId: item.id, version: item.version, sale })
  for (const ms of [0, 1, 1234, now, now + 5000, 253402300799998]) {
    const input = { ...values, startsAt: beijingTime(ms), endsAt: beijingTime(ms + 1) }
    assert.deepEqual(salePayload(item, input, ms).sale, { price: values.price, startsAt: ms, endsAt: ms + 1 })
  }
})

test('the start is inclusive, the end exclusive and only a valid future end can be saved', () => {
  assert.equal(saleStatus(null, now), '未设置')
  assert.equal(saleStatus(sale, sale.startsAt - 1), '未开始')
  assert.equal(saleStatus(sale, sale.startsAt), '进行中')
  assert.equal(saleStatus(sale, sale.endsAt - 1), '进行中')
  assert.equal(saleStatus(sale, sale.endsAt), '已结束')
  const check = (change) => salePayload(item, { ...values, ...change }, now)
  for (const startsAt of [null, '', 0, '1970-01-01T07:59:59.999', '2030-02-29T10:00',
    '2030-04-31T10:00', '2030-04-30T24:00', '2030-12-31T12:00Z', '2030-01-01T08:00:00.1234'])
    assert.throws(() => check({ startsAt }), /北京时间/)
  for (const endsAt of ['', '2031-01-01T10:00+08:00', '10000-01-01T08:00'])
    assert.throws(() => check({ endsAt }), /北京时间/)
  assert.throws(() => check({ endsAt: beijingTime(now) }), /晚于当前/)
  for (const startsAt of [values.endsAt, '2031-01-01T00:01'])
    assert.throws(() => check({ startsAt }), /晚于开始/)
  assert.equal(check({ startsAt: beijingTime(now + 1) }).sale.startsAt, now + 1)
})

test('sale prices are exact, at least 0.1 USDT and strictly below the saved retail price', () => {
  const payload = (price, product = item) => salePayload(product, { ...values, price }, now).sale.price
  for (const price of ['1', '1.00', '5.249999']) assert.equal(payload(price), price)
  for (const price of ['', 1, '1e0', '01', '0.099999', '1.0000001', '5.25', '5.250000', '5.250001'])
    assert.throws(() => payload(price))
  assert.throws(() => payload('1', { ...item, price: '1' }))
  assert.equal(payload('999999.999999', { ...item, price: '1000000' }), '999999.999999')
})

test('only an existing local product and a valid version can start or cancel an activity', () => {
  const manual = { ...item, fulfillment: 'manual', version: 0 }
  assert.deepEqual(salePayload(manual, values, now), { productId: item.id, version: 0, sale })
  assert.deepEqual(salePayload(manual, null), { productId: item.id, version: 0, sale: null })
  for (const change of [{ source: 'peer' }, { source: 'dujiao' }, { id: '' }, { id: undefined },
    ...[undefined, -1, '4', 4.1, Number.MAX_SAFE_INTEGER].map((version) => ({ version }))]) {
    for (const input of [values, null]) assert.throws(() => salePayload({ ...item, ...change }, input, now))
  }
})

test('price change warnings apply to active or scheduled sales and ignore equal decimal prices', () => {
  const product = { ...item, sale }
  assert.equal(stopsSale(item, '6', now), false)
  assert.equal(stopsSale(product, '5.250000', now), false)
  assert.equal(stopsSale(product, '5.250001', now), true)
  assert.equal(stopsSale(product, '5', sale.startsAt - 1), true)
  assert.equal(stopsSale(product, '5', sale.endsAt), false)
  const { items } = bulkPayload([product], { action: 'price', mode: 'fixed', price: '4' })
  assert.deepEqual(items, [{ id: item.id, version: item.version, price: '4' }])
  assert.equal(stopsSale(product, items[0].price, now), true)
})

test('saved settings return through the dashboard and cancellation requires its latest revision', async (t) => {
  const shop = await store(t)
  const first = await shop.open(merchant({ firstProduct: local() }))
  const second = await shop.admin('product', { name: '预约', fulfillment: 'manual', price: '4.5' })
  const time = shop.sim.clock()
  const input = { ...values, startsAt: beijingTime(time - 1), endsAt: beijingTime(time + 60000) }
  for (const { id } of [first, second]) {
    const find = async () => (await shop.dash()).products.find((product) => product.id === id)
    const before = await find()
    const payload = salePayload(before, input, time)
    assert.deepEqual(await shop.admin('sale', payload), { ok: true })
    const saved = await find()
    assert.deepEqual(saved.sale, payload.sale)
    assert.equal(saved.price, before.price)
    assert(saved.version > before.version)
    await error(shop.request('/api/admin/sale', salePayload(before, null), 'admin'), 409, 'conflict')
    await shop.admin('sale', salePayload(saved, null))
    assert.equal((await find()).sale, undefined)
  }
})
