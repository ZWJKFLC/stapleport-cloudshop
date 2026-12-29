import assert from 'node:assert/strict'
import test from 'node:test'
import { costSchema } from '../migrations/costs.js'
import { referralSchema } from '../migrations/referrals.js'
import { tables } from '../migrations/0001.js'
import { basketSchema } from '../migrations/basket.js'
import { saleSchema } from '../migrations/sale.js'
import { promotionSchema } from '../migrations/promotions.js'
import { retailSchema } from '../migrations/retail.js'
import { digitalSchema } from '../migrations/digital.js'
import { all, DAY, id, run, sql } from '../src/basic.js'
import { ordersCsv, salesReport } from '../src/reports.js'
import { ordersFile } from '../public/admin/reports-csv.js'
import { database } from './database.js'
import { error, hash, local, merchant, proof, purchase, raw, store, treasury } from './shop-fixture.js'

const start = Date.parse('2026-01-31T00:00:00+08:00')
const range = { from: '2026-01-31', to: '2026-02-01' }
const product = id('p_')
const other = id('p_')

async function fixture(t, promotions = true) {
  const db = database()
  t.after(() => db.close())
  const extensions = [...retailSchema, ...saleSchema, ...basketSchema, ...promotionSchema, ...costSchema,
    ...referralSchema, ...digitalSchema]
  const schema = [...tables, ...extensions.filter((q) => promotions || !q.includes('snapshot_promotions'))]
  await db.batch(schema.map((q) => sql(db, q)))
  for (const pid of [product, other]) {
    await run(db, `INSERT INTO products(id,name,category,description,price,active,origin,created,updated)
      VALUES(?,'new-name','','',5250000,1,'local',?,?)`, pid, start, start)
  }
  const ctx = { db, clock: () => start + DAY }
  const params = (filters) => new URLSearchParams({ ...range, ...filters })
  const add = async (overrides = {}) => {
    const order = {
      id: id('o_'), product, proof: id(), channel: id(), address: '0x' + id() + '0'.repeat(8),
      amount: 5250000, price: 5250000, qty: 1, name: 'historical', origin: 'local', state: 'delivered',
      verified: start + DAY, created: start, expires: start + 1800000, updated: start + DAY,
      payment_mode: 'hosted', treasury, received: raw('5.25'), ip: 'private-ip',
      ...overrides,
    }
    const names = Object.keys(order)
    await run(db, `INSERT INTO orders(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`,
      ...Object.values(order))
    return order
  }
  return {
    db, ctx, add,
    report: (filters) => salesReport(ctx, params(filters)),
    csv: (filters) => ordersCsv(ctx, params(filters)),
  }
}

test('sales use verified retail face value while observed payments, swept amounts, net and quotes stay separate', async (t) => {
  const { db, report, csv, add } = await fixture(t)
  const retail = await add({
    qty: 2, discount: 1, amount: 10499999, received: '10499999000000000001', swept: raw('10.499999'),
  })
  await add({ state: 'partial', verified: null, received: raw('0.25'), created: start + DAY - 1 })
  const manual = await add({ state: 'paid', product: other, created: start + DAY })
  await run(db, `INSERT INTO order_options(order_id,revision,group_name,variant,instructions)
    VALUES(?,1,'standard','=large','private-instructions')`, manual.id)
  await run(db, `INSERT INTO manual_orders(order_id,prompt,answer,content)
    VALUES(?,'private-prompt','private-answer','private-content')`, manual.id)
  await add({
    origin: 'peer', cost: '1.23', currency: 'USDT', created: start + DAY,
    swept: raw('5.25'), net: '5000000000000000001', tx: hash(),
  })
  await add({
    origin: 'dujiao', state: 'review', cost: '123456789012345678.012345678900000001',
    currency: 'CNY', created: start + 2 * DAY - 1,
  })
  await run(db, `INSERT INTO dealers(id,name,tag,created) VALUES('d_test','private-dealer','private-tag',?)`, start)
  const deposit = await add({ origin: 'deposit', dealer: 'd_test', product: null, name: 'private-deposit' })
  await add({ created: start - 1 })
  await add({ created: start + 2 * DAY })
  const result = await report()
  assert.deepEqual(result.totals, {
    orders: 5, verified: 4, delivered: 2, quantity: 5, manualPending: 1, review: 1, sales: '26.249999',
    discount: '0.000001', received: '26.499999000000000001', swept: '15.749999',
    net: '5.000000000000000001', netOrders: 1,
    quotedCosts: [
      { currency: 'CNY', amount: '123456789012345678.012345678900000001' },
      { currency: 'USDT', amount: '1.23' },
    ],
  })
  assert.deepEqual(result.trend.map((p) => [p.date, p.orders, p.sales]), [
    [range.from, 2, '10.499999'], [range.to, 3, '15.75'],
  ])
  assert.deepEqual(result.products.map((p) => [p.productId, p.orders, p.sales]), [
    [product, 4, '20.999999'], [other, 1, '5.25'],
  ])
  const selected = await report({ product: other, status: 'manual' })
  assert.deepEqual(selected.orders.map((o) => o.id), [manual.id])
  assert.equal(selected.orders[0].manualPending, true)
  assert.equal(selected.orders[0].group, 'standard')
  assert.equal(selected.products[0].variant, '=large')
  assert.equal(selected.totals.net, null)
  assert.equal(selected.trend[0].orders, 0)
  assert.equal((await report({ product, status: 'verified' })).totals.orders, 3)
  assert.equal((await report({ product, status: 'partial' })).totals.sales, '0')
  assert.equal((await report({ status: 'review', to: range.from })).totals.orders, 0)
  const file = await (await csv()).text()
  assert.match(file, /待人工交付/)
  assert.match(file, /"standard","'=large"/)
  assert.match(file, /10\.499999000000000001/)
  assert.match(file, /123456789012345678\.012345678900000001/)
  const publicData = JSON.stringify(result) + file
  for (const secret of ['private-', 'new-name', 'proof', treasury, retail.address, retail.proof, retail.channel, deposit.id])
    assert(!publicData.includes(secret), secret)
})

test('coupon attribution uses verified retail receipts and immutable discounts including pre-tier orders', async (t) => {
  const { db, ctx, add, report } = await fixture(t, false)
  const coupon = '-PROMO'
  await run(db, `INSERT INTO coupons(code,discount,cap,active)
    VALUES(?,500000,20,1),('ALTERNATE',500000,20,1)`, coupon)
  const old = await add({
    coupon, amount: 4750000, discount: 500000, received: '4750000000000000001',
    origin: 'dujiao', cost: '9.01', currency: 'CNY',
  })
  await db.batch(promotionSchema.map((q) => sql(db, q)))
  await run(db, 'INSERT INTO product_tiers(product,quantity,price,active) VALUES(?,2,5000000,1)', product)
  const tiered = await add({
    coupon, qty: 2, amount: 9000000, discount: 1500000, received: raw('9'), created: start + DAY,
  })
  await add({ qty: 2, amount: 10000000, discount: 500000, received: raw('10') })
  await add({
    product: other, coupon, amount: 4250000, discount: 1000000, origin: 'peer',
    cost: '1.20', currency: 'USDT', received: raw('4.25'), created: start + DAY,
  })
  const open = { coupon, amount: 4750000, discount: 500000, verified: null, received: '0' }
  await add({ ...open, state: 'pending' })
  await add({ ...open, state: 'expired' })
  await add({ ...open, state: 'partial', received: raw('1') })
  await add({ ...open, state: 'pending', coupon: 'ALTERNATE' })
  await run(db, `INSERT INTO dealers(id,name,tag,created) VALUES('d_test','private-dealer','private-tag',?)`, start)
  await add({ origin: 'deposit', product: null, dealer: 'd_test', coupon, name: 'private-deposit' })
  await run(db, 'UPDATE coupons SET discount=100,active=0 WHERE code=?', coupon)
  await run(db, 'UPDATE product_tiers SET active=0 WHERE product=?', product)
  const summary = await report()
  assert.equal(summary.totals.orders, 8)
  assert.deepEqual(summary.coupons, [
    { code: coupon, orders: 6, verified: 3, unpaid: 1, expired: 1, unconfirmed: 1,
      received: '18.000000000000000001', sales: '18', couponDiscount: '2.5' },
    { code: 'ALTERNATE', orders: 1, verified: 0, unpaid: 1, expired: 0, unconfirmed: 0,
      received: '0', sales: '0', couponDiscount: '0' },
  ])
  const selected = await salesReport(ctx, new URLSearchParams(range), coupon)
  assert.equal(selected.totals.orders, 6)
  assert.equal(selected.totals.discount, '3')
  assert.equal(selected.totals.received, '19.000000000000000001')
  assert.deepEqual(selected.totals.quotedCosts, [
    { currency: 'USDT', amount: '1.2' }, { currency: 'CNY', amount: '9.01' },
  ])
  const filters = new URLSearchParams({ ...range, product, status: 'verified' })
  const filtered = await salesReport(ctx, filters, coupon)
  assert.deepEqual(filtered.orders.map((o) => [o.id, o.couponDiscount, o.tierDiscount]), [
    [tiered.id, '1', '0.5'], [old.id, '0.5', '0'],
  ])
  assert.equal(filtered.coupons[0].couponDiscount, '1.5')
  const response = await ordersCsv(ctx, filters, coupon)
  assert.equal(response.headers.get('x-report-scope'), 'coupon')
  assert(!response.headers.get('content-disposition').includes(coupon))
  const file = await response.text()
  assert.equal(file.trimEnd().split('\r\n').length, 3)
  assert(file.includes('"0.5","\'-PROMO","1"'))
  assert(!file.includes('ALTERNATE') && !file.includes('private-'))
  for (const get of [salesReport, ordersCsv]) {
    await assert.rejects(get(ctx, new URLSearchParams({ coupon })), { code: 'bad_request' })
    await assert.rejects(get(ctx, filters, 'bad,header'), { code: 'invalid_coupon' })
  }
})

test('shopping carts count once, preserve snapshot lines and allocate coupon rounding in position order', async (t) => {
  const { db, ctx, report, add } = await fixture(t)
  await run(db, "INSERT INTO coupons(code,discount,cap,active) VALUES('BASKET',1000001,2,1)")
  await run(db, 'INSERT INTO product_tiers(product,quantity,price,active) VALUES(?,2,4500000,1)', product)
  for (const [pid, variant] of [[product, 'A'], [other, 'B']]) {
    await run(db, `INSERT INTO product_options(product,group_name,variant,quantity_limit,stock_display,
      instructions,seo_title,seo_description) VALUES(?,'group',?,10,'exact','private-instructions','','')`,
      pid, variant)
    for (let i = 0; i < 2; i++) {
      await run(db, "INSERT INTO codes(product,fingerprint,sealed,state) VALUES(?,?,'private-card','free')", pid, id())
    }
  }
  const reference = JSON.stringify([
    { productId: product, quantity: 2, price: 5250000, version: start, amount: 9000000 },
    { productId: other, quantity: 1, price: 5250000, version: start, amount: 5250000 },
  ])
  const basket = await add({
    product: null, name: '购物车 · 2 款商品', reference, coupon: 'BASKET', created: start + DAY,
    price: 15750000, discount: 2500001, amount: 13249999, received: raw('13.249999'),
    swept: raw('13.249999'), net: raw('13'),
  })
  await add()
  await run(db, "UPDATE products SET name='renamed'")
  const full = await report()
  assert.equal(full.totals.orders, 2)
  assert.equal(full.totals.quantity, 4)
  assert.equal(full.totals.sales, '18.499999')
  const selected = await report({ product: other })
  assert.equal(selected.cartOrders, 1)
  assert.equal(selected.totals.orders, 1)
  assert.equal(selected.totals.quantity, 3)
  assert.equal(selected.totals.sales, '13.249999')
  assert.equal(selected.totals.net, '13')
  assert.equal(selected.coupons[0].couponDiscount, '1.000001')
  assert.deepEqual(selected.products.map((p) => [p.productId, p.quantity, p.sales, p.orders]), [
    [product, 2, '8.36842', 1], [other, 1, '4.881579', 1],
  ])
  const [detail] = selected.orders
  assert.equal(detail.id, basket.id)
  assert.equal(detail.price, null)
  assert.deepEqual(detail.lines.map((line) => [line.variant, line.tierDiscount, line.couponDiscount]), [
    ['A', '1.5', '0.63158'], ['B', '0', '0.368421'],
  ])
  const params = new URLSearchParams({ ...range, product: other, status: 'verified' })
  const response = await ordersCsv(ctx, params, 'BASKET')
  assert.equal(response.headers.get('x-report-rows'), '1')
  const text = await response.text()
  assert(text.includes('8.36842') && text.includes('4.881579'))
  const output = text + JSON.stringify(selected)
  for (const secret of ['private-', 'instructions', 'renamed', 'version', basket.channel, basket.address]) {
    assert(!output.includes(secret))
  }
})

test('CSV is private, single-line per record and neutralizes spreadsheet formulas after whitespace or invisible marks', async (t) => {
  const { csv, add } = await fixture(t)
  const names = ['=2+2', '+1', '＠link', '\ufeff-2', '  ＝cmd', '\t\u200b@evil', '\n=SUM(1,2)\r\n"quote"']
  for (const name of names) await add({ name })
  const response = await csv()
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.match(response.headers.get('content-disposition'), /attachment; filename="orders-2026-01-31-2026-02-01.csv"/)
  assert.match(response.headers.get('content-type'), /^text\/csv/)
  const text = Buffer.from(await response.arrayBuffer()).toString('utf8')
  assert(text.startsWith('\ufeff订单号,'))
  const lines = text.trimEnd().split('\r\n')
  assert.equal(lines.length, names.length + 1)
  for (const line of lines.slice(1)) assert.match(line, /,"'\s*[=+＠\-＝@]/)
  assert(text.includes('=SUM(1,2)  ""quote""'))
})

test('stable keyset pages preserve totals and CSV concatenation across equal-millisecond ties', async (t) => {
  const { db, report, ctx } = await fixture(t)
  await run(db, `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1001)
    INSERT INTO orders(id,proof,channel,product,name,amount,price,qty,discount,origin,state,payment_mode,
      treasury,received,created,verified,updated,expires)
    SELECT printf('o_%032x',i),i,i,?,'bulk',9999999999999,1000000000000,10,1,'local','delivered','direct',
      ?, '9999999999999000000000000', ?,?,?,? FROM n`, product, treasury, start, start, start, start + 1)
  const first = await report()
  assert.equal(first.orders.length, 30)
  assert.equal(first.totals.sales, '10009999999.998999')
  const second = await report({ cursor: first.next })
  assert.deepEqual(second.totals, first.totals)
  assert.equal(second.previous, null)
  const third = await report({ cursor: second.next })
  assert.equal(third.previous, first.next)
  assert.deepEqual((await report({ cursor: third.previous })).orders, second.orders)
  const ids = [...first.orders, ...second.orders, ...third.orders].map((o) => o.id)
  assert.equal(new Set(ids).size, 90)
  assert.deepEqual(ids, ids.slice().sort().reverse())
  const visits = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const request = new URL(url, 'https://example.test')
    assert.equal(request.pathname, '/api/admin/reports/orders.csv')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    visits.push(request.searchParams.get('cursor'))
    return ordersCsv(ctx, request.searchParams)
  })
  const blob = await ordersFile(new URLSearchParams({ ...range, cursor: first.next }), first.totals.orders)
  assert.equal(visits.length, 3)
  assert.equal(visits[0], null)
  const lines = (await blob.text()).trimEnd().split('\r\n')
  assert.equal(lines.length, 1002)
  const exported = lines.slice(1).map((line) => line.split(',')[0].slice(1, -1))
  assert.deepEqual(exported.slice(0, 90), ids)
  assert.equal(new Set(exported).size, 1001)
  await assert.rejects(ordersFile(new URLSearchParams(range), 1000), { code: 'conflict' })
})

test('CSV seeks by time and ID within the selected days even for a cursor from outside the range', async (t) => {
  const { csv, add } = await fixture(t)
  const end = start + 2 * DAY
  const orderId = (number) => 'o_' + number.toString(16).padStart(32, '0')
  const times = [start - 1, start, start + DAY, start + DAY, start + DAY, end - 1, end, end + 1]
  for (const [number, created] of times.entries()) await add({ id: orderId(number), created })
  const ids = async (ms, number) => {
    const response = await csv({ cursor: ms + '.' + orderId(number) })
    const rows = (await response.text()).trimEnd().split('\r\n').slice(1)
    return rows.map((line) => line.split(',')[0].slice(1, -1))
  }
  assert.deepEqual(await ids(end + 1, 8), [5, 4, 3, 2, 1].map(orderId))
  assert.deepEqual(await ids(end, 7), [5, 4, 3, 2, 1].map(orderId))
  assert.deepEqual(await ids(start + DAY, 4), [3, 2, 1].map(orderId))
  assert.deepEqual(await ids(start, 2), [orderId(1)])
  assert.deepEqual(await ids(start, 1), [])
  assert.deepEqual(await ids(start - 1, 8), [])
})

test('summary cap is explicit and does not silently truncate sales or CSV exports', async (t) => {
  const { db, report, csv } = await fixture(t)
  await run(db, `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5001)
    INSERT INTO orders(id,proof,channel,product,name,amount,price,qty,origin,state,payment_mode,treasury,
      created,updated,expires)
    SELECT printf('o_%032x',i),i,i,?,'bulk',1000000,1000000,1,'local',
      CASE WHEN i=5001 THEN 'expired' ELSE 'pending' END,'hosted',?,?,?,? FROM n`,
    product, treasury, start, start, start + 1)
  await assert.rejects(report(), { code: 'report_limit', status: 422 })
  assert.equal((await report({ status: 'pending' })).totals.orders, 5000)
  assert.equal((await report({ status: 'verified' })).totals.orders, 0)
  const response = await csv()
  assert.equal(response.headers.get('x-report-rows'), '500')
  assert.match(response.headers.get('x-report-next'), /^\d+\.o_[0-9a-f]{32}$/)
})

test('each summary and CSV batch uses one bounded, indexed time range query', async (t) => {
  const { db, ctx } = await fixture(t)
  const calls = []
  const tracked = {
    prepare(query) {
      return {
        bind(...args) {
          calls.push({ query, args })
          return db.prepare(query).bind(...args)
        },
      }
    },
  }
  for (const get of [salesReport, ordersCsv]) {
    for (const filters of [{}, { status: 'manual' }, { status: 'review' }, { product, status: 'verified' }]) {
      const params = new URLSearchParams({ ...range, ...filters, cursor: start + '.' + id('o_') })
      await get({ ...ctx, db: tracked }, params)
      assert.equal(calls.length, 1)
      const { query, args } = calls.pop()
      const plan = (await all(db, 'EXPLAIN QUERY PLAN ' + query, ...args)).map((r) => r.detail).join('\n')
      assert.match(plan, get === ordersCsv
        ? /SEARCH o USING INDEX .*created>\? AND \(created,id\)<\(\?,\?\)/
        : /SEARCH o USING INDEX .*created>\? AND created<\?/)
      assert.doesNotMatch(plan, /\bSCAN\b|USE TEMP B-TREE FOR ORDER BY/i)
      assert.match(query, get === ordersCsv ? /LIMIT 501$/ : /LIMIT 5001$/)
    }
  }
})

test('filters use a bounded UTC+8 calendar and reject duplicate, invalid or unexpected query fields', async (t) => {
  const { ctx } = await fixture(t)
  const result = await salesReport(ctx)
  assert.equal(result.trend.length, 30)
  assert.equal(result.filters.to, range.to)
  assert.equal(result.filters.from, '2026-01-03')
  const leap = new URLSearchParams({ from: '2024-01-01', to: '2024-12-31' })
  assert.equal((await salesReport(ctx, leap)).trend.length, 366)
  for (const field of [
    'from=2025-02-29', 'to=2025-02-31', 'from=2026-01-02&to=2026-01-01',
    'from=2024-01-01&to=2025-01-01', 'status=review&status=manual', 'status=not_paid',
    'product=wc_1', 'cursor=foo', 'cursor=12.x', 'other=123', 'from=12-27-2026',
  ]) {
    for (const get of [salesReport, ordersCsv]) {
      await assert.rejects(get(ctx, new URLSearchParams(field)), { code: 'bad_request', status: 400 })
    }
  }
})

test('admin report and CSV honor the same private coupon filter after editing a live percentage campaign', async (t) => {
  const shop = await store(t)
  const codes = ['private-card-one', 'private-card-two', 'private-card-three']
  const { id: productId } = await shop.open(merchant({ firstProduct: local({ codes }) }))
  const code = 'CAMPAIGN-10'
  const headers = { 'X-Report-Coupon': code }
  await shop.admin('tiers', { productId, tiers: [{ quantity: 2, price: '4.5' }] })
  await shop.admin('coupon', { code, percent: '10', limit: 3 })
  const secret = proof()
  const order = await shop.order(secret, purchase(productId, { quantity: 2, coupon: code }))
  shop.sim.fund(order.address)
  shop.sim.step()
  await shop.refresh(secret)
  const plain = await shop.order(proof(), purchase(productId))
  await shop.admin('coupon', { code, discount: '2', limit: 3, active: false })
  const report = await shop.data('/api/admin/reports', undefined, 'admin', headers)
  assert.equal(report.couponFilter, code)
  assert.equal(report.totals.orders, 1)
  assert.equal(report.coupons[0].couponDiscount, '0.9')
  assert.equal(report.coupons[0].received, '8.1')
  assert.equal(report.orders[0].tierDiscount, '1.5')
  for (const path of ['/api/admin/reports', '/api/admin/reports/orders.csv']) {
    await error(shop.request(path, undefined, secret, headers), 401, 'unauthorized')
    await error(shop.request(path + '?coupon=BAD', undefined, 'admin'), 400, 'bad_request')
    const response = await shop.request(path, undefined, 'admin', headers)
    assert.equal(response.status, 200)
    const content = await response.text()
    assert(content.includes(code) && content.includes(order.id))
    for (const text of [secret, shop.key, plain.id, treasury, order.address, ...codes]) assert(!content.includes(text))
  }
})

test('report and export routes require an admin session and omit buyer and payment secrets', async (t) => {
  const shop = await store(t)
  const { id } = await shop.open(merchant({ firstProduct: local() }))
  const receipt = proof()
  const order = await shop.order(receipt, purchase(id))
  shop.sim.fund(order.address)
  shop.sim.step()
  await shop.refresh(receipt)
  const [privateRow] = await all(shop.env.DB, 'SELECT proof,ip,channel FROM orders')
  for (const suffix of ['/reports', '/reports/orders.csv']) {
    const path = '/api/admin' + suffix
    await error(shop.request(path), 401, 'unauthorized')
    await error(shop.request(path, undefined, receipt), 401, 'unauthorized')
    const response = await shop.request(path, undefined, 'admin')
    assert.equal(response.status, 200)
    const value = await response.text()
    assert(value.includes(order.id))
    for (const secret of [receipt, shop.key, treasury, order.address, ...Object.values(privateRow), 'SEA-LICENSE-01'])
      assert(!value.includes(secret))
  }
})
