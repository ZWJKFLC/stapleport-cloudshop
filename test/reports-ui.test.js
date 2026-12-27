import assert from 'node:assert/strict'
import test from 'node:test'
import { inventorySummary } from '../public/admin/overview.js'
import { reportParams, reports } from '../public/admin/reports.js'
import { requestReport } from '../public/admin/reports-query.js'
import { periods } from '../public/admin/reports-trend.js'
import { ordersFile } from '../public/admin/reports-csv.js'
import { Element } from './basket-browser-fixture.js'

const product = 'p_' + 'f'.repeat(32)
const id = (n) => 'o_' + n.toString(16).padStart(32, '0')
const cursor = (n) => '1700000000000.' + id(n)

test('each report grid header and data cell renders as a distinct element', async (t) => {
  globalThis.Node = Element
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
  }
  t.after(() => {
    delete globalThis.document
    delete globalThis.Node
  })
  const date = '2026-01-01'
  const summary = { orders: 1, verified: 1, quantity: 3, sales: '9.45', received: '9.45' }
  const coupon = { ...summary, code: '@VIP', couponDiscount: '1.05', expired: 0, unpaid: 0, unconfirmed: 0 }
  const sku = { ...summary, productId: product, name: '手册 · 电子书', group: '手册', variant: '电子版' }
  const order = {
    ...sku, id: id(1), createdAt: Date.parse(date), state: 'delivered', coupon: '@VIP', couponDiscount: '1.05',
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    filters: { from: date, to: date }, offset: 0, cartOrders: order.lines ? 1 : 0, coupons: [coupon],
    totals: { ...summary, quotedCosts: [], delivered: 1, manualPending: 0, review: 0, discount: '1.05' },
    trend: [{ ...summary, date }],
    products: [sku],
    orders: [order],
  }))
  const data = { products: [], coupons: [{ code: '!hidden' }, { code: 'VIP' }] }
  const view = await reports({ params: new URLSearchParams(), data })
  assert.doesNotMatch(view.textContent, /@VIP|!hidden/)
  const choices = view.querySelectorAll('option')
  assert(choices.some((cell) => cell.value === '@VIP' && cell.textContent === '会员折扣'))
  assert(choices.some((cell) => cell.value === 'VIP' && cell.textContent === 'VIP'))
  function grid(name, count) {
    const row = view.nodes.find((cell) => cell.attrs.class === name)
    assert.equal(row.children.length, count)
    assert(row.children.every((cell) => cell instanceof Element), name)
    return row.children.map((cell) => cell.textContent)
  }
  assert.deepEqual(grid('report-product muted', 4), ['商品', '成交 / 订单', '成交件数', '成交额 (USDT)'])
  assert.deepEqual(grid('report-product', 4), ['手册 · 电子书 · 电子版ffffffff', '1 / 1', '3', '9.45'])
  grid('report-metrics', 4)
  assert.match(grid('report-order', 5)[0], /会员折扣 · 减免 1.05 USDT/)
  assert.match(grid('report-coupon', 5)[0], /^会员折扣/)
  grid('report-readout row', 3)
  order.name = '购物车 · 2 款商品'
  order.lines = [
    { ...sku, quantity: 2, tierDiscount: '0', couponDiscount: '0.7', amount: '6.3' },
    { name: '纸质手册', quantity: 1, tierDiscount: '0', couponDiscount: '0.35', amount: '3.15' },
  ]
  const basket = await reports({ params: new URLSearchParams(), data })
  const lines = basket.querySelector('.report-cart').textContent
  assert.match(lines, /分摊会员减免 0.7 USDT/)
  assert.match(lines, /分摊会员减免 0.35 USDT/)
  assert.doesNotMatch(lines, /分摊券额|@VIP/)
})

test('only calendar dates and public order filters pass from the report hash into the request', () => {
  const valid = new URLSearchParams({
    from: '2024-01-01', to: '2024-12-31', status: 'manual', product, cursor: cursor(25),
  })
  assert.deepEqual([...reportParams(valid)], [...valid])
  for (const input of [
    'from=2025-02-29', 'to=2026-06-31', 'to=2026-00-01', 'to=0001-01-01', 'to=2026-1-1',
    'from=2024-01-01&to=2025-01-01', 'from=2024-01-02&to=2024-01-01',
    'to=2024-01-01&to=2024-01-02', 'product=d_1', 'status=unknown', 'cursor=2.o_1',
    'proof=private', '__proto__=toString', 'constructor=1', 'status=verified%26proof%3Dsecret',
    'coupon=PRIVATE', 'promo=PRIVATE',
  ]) {
    assert.throws(() => reportParams(new URLSearchParams(input)), { code: 'bad_request' })
  }
})

test('chart combines exact USDT micro amounts for day, seven-day and calendar month periods', () => {
  const days = Array.from({ length: 92 }, (_, i) => ({
    date: new Date(Date.UTC(2024, 0, 31 + i)).toISOString().slice(0, 10),
    verified: i < 2 ? 1 : 0,
    sales: i === 0 ? '9007199254.740993' : i === 1 ? '0.999999' : '0',
  }))
  assert.deepEqual(periods([]), [])
  const single = periods(days.slice(0, 31))
  assert.equal(single.length, 31)
  assert.equal(single[0].sales, '9007199254.740993')
  const weeks = periods(days.slice(0, 91))
  assert.equal(weeks.length, 13)
  assert.equal(weeks[0].sales, '9007199255.740992')
  assert.equal(weeks[0].verified, 2)
  assert.equal(weeks.at(-1).sales, '0')
  const months = periods(days)
  assert.deepEqual(months.map((p) => [p.from, p.to]), [
    ['2024-01-31', '2024-01-31'], ['2024-02-01', '2024-02-29'],
    ['2024-03-01', '2024-03-31'], ['2024-04-01', '2024-04-30'], ['2024-05-01', '2024-05-01'],
  ])
  assert.equal(months[1].sales, '0.999999')
})

test('manual capacity is actionable only for limited active products', () => {
  const manual = { source: 'local', active: true, fulfillment: 'manual' }
  const unlimited = { ...manual, stock: null }
  const limited = { ...manual, stock: 5 }
  const closed = { ...manual, stock: 0 }
  const inactive = { ...manual, active: false, stock: 0 }
  assert.deepEqual(inventorySummary([unlimited, limited, closed, inactive]), {
    available: 2, total: 3, scarce: [closed, limited],
  })
})

function batch(count, next, { rows = count, first = 1, header = '订单号,商品名称' } = {}) {
  const lines = Array.from({ length: rows }, (_, i) => '"' + id(first + i) + '","商品"')
  const headers = { 'content-type': 'text/csv; charset=utf-8', 'x-report-rows': String(count) }
  if (next) headers['x-report-next'] = next
  return new Response('\ufeff' + [header, ...lines].join('\r\n') + '\r\n', { headers })
}

test('a coupon stays in same-origin headers across summary and all CSV batches, never in the URL', async (t) => {
  const coupon = 'PRIVATE-TEST'
  const filters = new URLSearchParams({ status: 'delivered', product })
  const queue = [Response.json({ couponFilter: coupon }), batch(500, cursor(500)), batch(1, null, { first: 501 })]
  for (const batch of queue.slice(1)) batch.headers.set('x-report-scope', 'coupon')
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert(!url.includes(coupon))
    assert(!url.includes('coupon'))
    assert.equal(init.headers['X-Report-Coupon'], coupon)
    assert.equal(init.redirect, 'error')
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.equal(init.cache, 'no-store')
    return queue.shift()
  })
  await assert.rejects(requestReport(new URLSearchParams({ coupon })), { code: 'bad_request' })
  await assert.rejects(ordersFile(new URLSearchParams({ coupon }), 1), { code: 'bad_request' })
  await assert.rejects(requestReport(filters, coupon + '\r\n'), { code: 'bad_request' })
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await requestReport(filters, coupon), { couponFilter: coupon })
  const file = await ordersFile(filters, 501, undefined, coupon)
  assert.equal((await file.text()).trimEnd().split('\r\n').length, 502)
  assert.equal(fetch.mock.callCount(), 3)
  queue.push(Response.json({ couponFilter: null }), batch(1), new Response(null, { status: 401 }))
  await assert.rejects(requestReport(filters, coupon), { code: 'conflict' })
  await assert.rejects(ordersFile(filters, 1, undefined, coupon), { code: 'conflict' })
  await assert.rejects(requestReport(filters, coupon), { code: 'unauthorized', status: 401 })
})

test('CSV download rejects expired sessions and invalid page content without returning partial files', async (t) => {
  const queue = []
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    assert(queue.length > 0)
    return queue.shift()
  })
  const filters = new URLSearchParams({ status: 'manual', product })
  const read = (n) => ordersFile(filters, n)
  for (const count of [0, -1, 0.5, 5001]) await assert.rejects(read(count), { code: 'unavailable' })
  assert.equal(fetch.mock.callCount(), 0)
  queue.push(new Response(null, { status: 401 }), new Response('<html>login</html>'))
  await assert.rejects(read(1), { code: 'unauthorized', status: 401 })
  await assert.rejects(read(1), { code: 'unavailable' })
  for (const response of [
    batch(1), batch(0), batch(2, null, { rows: 1 }), batch(1, cursor(1)), batch(3),
  ]) {
    queue.push(response)
    await assert.rejects(read(2), { code: 'conflict' })
  }
  for (const next of ['bogus', cursor(499), cursor(500) + '&proof=private']) {
    queue.push(batch(500, next))
    await assert.rejects(read(501), { code: 'conflict' })
  }
  for (const last of [batch(1), batch(1, null, { first: 501, header: 'other' })]) {
    queue.push(batch(500, cursor(500)), last)
    await assert.rejects(read(501), { code: 'conflict' })
  }
  const progress = []
  queue.push(batch(500, cursor(500)), batch(1, null, { first: 501 }))
  const file = await ordersFile(filters, 501, (n) => progress.push(n))
  assert.deepEqual(progress, [500, 501])
  const csv = Buffer.from(await file.arrayBuffer()).toString()
  assert(csv.startsWith('\ufeff订单号,商品名称\r\n'))
  assert.equal(csv.split('\ufeff').length, 2)
  assert.equal(csv.split('订单号').length, 2)
  assert.equal(queue.length, 0)
  const [url, opts] = fetch.mock.calls.at(-1).arguments
  assert.equal(url, '/api/admin/reports/orders.csv?' + filters + '&cursor=' + cursor(500))
  assert.equal(opts.mode, 'same-origin')
  assert.equal(opts.referrerPolicy, 'no-referrer')
  assert.equal(opts.headers.Accept, 'text/csv')
})
