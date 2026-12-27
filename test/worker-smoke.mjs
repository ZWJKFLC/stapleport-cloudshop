import { submitBasket } from './basket-fixture.js'
import assert from 'node:assert/strict'
import { bundle, runtime } from './runtime.js'
import { merchant, local, proof, purchase, error } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

const fixture = createSupplyFixture()
const worker = await runtime(bundle(), {
  outboundService: (request) =>
    new URL(request.url).origin === 'https://api.stapleport.com'
      ? new Response(null, { status: 503 })
      : fixture.fetch(request),
})
try {
  assert.equal((await worker.data('/api/shop')).shop, null)
  await error(worker.request('/api/admin/dashboard'), 401, 'unauthorized')
  const codes = Array.from({ length: 25 }, (_, i) => 'license-' + i)
  const product = await worker.open(merchant({ firstProduct: local({ codes }) }))
  assert.equal(product.added, 25)
  assert.equal((await worker.admin('stock', { id: product.id, codes })).added, 0)
  await worker.admin('coupon', { code: 'HALF', discount: '0.5', limit: 1, active: true })
  const p = proof()
  const request = purchase(product.id, { coupon: 'HALF', quantity: 10 })
  const row = await worker.order(p, request)
  assert.equal(row.state, 'creating')
  assert.equal(row.amount, '52')
  assert.equal((await worker.order(p, request)).id, row.id)
  await error(worker.request('/api/orders', request, proof()), 409, 'invalid_coupon')
  const dash = await worker.dash()
  assert.equal(dash.products[0].stock, 15)
  assert.equal(dash.products[0].held, 10)
  assert.equal(dash.coupons[0].used, 1)
  assert.equal(dash.stats.pending, 1)
  const fresh = await worker.db.prepare('SELECT COUNT(*) AS n FROM codes WHERE owner=?').bind(row.id).first()
  assert.equal(fresh.n, 10)
  await worker.data('/api/order/ticket', { body: '未付款，想咨询商品。' }, p)
  await worker.admin('orders/' + row.id + '/ticket', { body: '欢迎咨询。' })
  const reply = await worker.lookup(p)
  assert.equal(reply.ticket.status, 'replied')
  assert.equal(reply.ticket.messages[1].body, '欢迎咨询。')
  const supplier = await worker.admin('supplier', fixture.supplier)
  const catalogue = await worker.admin('suppliers/' + supplier.id + '/catalogue')
  const item = catalogue.items[0]
  assert.equal(item.skuId, '62')
  const imported = await worker.admin('suppliers/' + supplier.id + '/import', {
    productId: item.productId,
    skuId: item.skuId,
    price: '5.25',
    currency: item.currency,
    expectedCost: item.price,
    active: true,
  })
  assert(imported.id)
  const source = await worker.request('/p/' + imported.id)
  assert.match(await source.text(), /application\/ld\+json/)
  await worker.tick()
  assert.equal((await worker.dash()).products.length, 2)
  const sourceBatch = {
    ...local({ codes: codes.map((c) => 'EXAMPLE-ONLY-' + c) }),
    description: '用于演示',
    sku: 'SKU-1',
  }
  const migrated = await worker.admin('migration', sourceBatch)
  assert.equal(migrated.created, true)
  assert.equal(migrated.added, 25)
  assert.equal((await worker.admin('migration', sourceBatch)).added, 0)
  assert.equal((await worker.admin('migration', { ...sourceBatch, codes: ['EXAMPLE-ONLY-LAST'] })).added, 1)
  await error(
    worker.request('/api/admin/migration', { ...sourceBatch, price: '9' }, 'admin'),
    409,
    'conflict',
  )
  assert.equal((await worker.dash()).products.find((p) => p.id === migrated.id).stock, 26)
  assert.ok((await worker.data('/api/shop')).products.every((p) => p.id !== migrated.id))
  console.log('PASS workerd/D1 · 25-code migration, safe resume, new products private until approved')
  const basket = await submitBasket(worker, product.id)
  assert.equal(basket.row.state, 'creating')
  const held = await worker.db.prepare("SELECT count(*) AS n FROM codes WHERE owner=? AND state='held'")
    .bind(basket.row.id).first()
  assert.equal(held.n, 3)
  console.log('PASS workerd/D1 · multi-product checkout, tiers and one shared coupon reservation')
  assert.deepEqual(worker.unexpected, [])
  console.log(
    'PASS Wrangler bundle + workerd/D1 · first login, 25-code batch, duplicate, 10 holds, coupon, retry, ticket, supplier, cron, SSR',
  )
} finally {
  await worker.close()
}
