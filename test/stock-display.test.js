import assert from 'node:assert/strict'
import test from 'node:test'
import { tables } from '../migrations/0001.js'
import { id, one, run, sql, tag } from '../src/basic.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

const visible = async (s) => (await s.data('/api/shop')).products
const dashboard = async (s) => (await s.dash()).products
const select = (products) => products.map(({ id, version }) => ({ id, version }))
const change = (products, stockDisplay) => ({ action: 'stockDisplay', stockDisplay, items: select(products) })
const submit = (s, body) => s.request('/api/admin/products/bulk', body, 'admin')

async function pageItems(s, path) {
  const response = await s.request(path)
  assert.equal(response.status, 200)
  const html = await response.text()
  return JSON.parse(html.match(/id="store-data"[^>]*>(.*?)<\/script>/s)[1]).products
}

function checkStock(product, mode, stock, band) {
  assert.equal(product.stockDisplay, mode === 'exact' ? undefined : mode)
  assert.equal(product.stock, stock)
  assert.equal(product.stockBand, band)
  if (!band) assert.equal('stockBand' in product, false)
}

test('catalogue and hydrated product variants expose only the selected stock precision at every cutoff', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const cases = [
    ['exact', 7], ['status', 8], ['hidden', 9], ['hidden', 0], ['status', 0], ['range', 0],
    ['range', 1, 'low'], ['range', 5, 'low'], ['range', 6, 'medium'], ['range', 20, 'medium'],
    ['range', 21, 'high'],
  ]
  const variants = new Map()
  for (const [stockDisplay, count, band] of cases) {
    const variant = stockDisplay + count
    const codes = Array.from({ length: count }, (_, i) => variant + '-' + i)
    const { id } = await s.admin('product', local({ group: 'Atlas', variant, codes, stockDisplay }))
    variants.set(id, [stockDisplay, count, band])
  }
  const chosen = [...variants.keys()][2]
  for (const items of [await visible(s), await pageItems(s, '/'), await pageItems(s, '/p/' + chosen)]) {
    assert.equal(items.length, variants.size)
    for (const product of items) {
      const [mode, count, band] = variants.get(product.id)
      checkStock(product, mode, mode === 'exact' || !count ? count : null, band)
    }
  }
  for (const product of await dashboard(s)) {
    const [mode, count] = variants.get(product.id)
    checkStock(product, mode, count)
  }
})

test('hidden listings still enforce real stock and follow reservations, replenishment and a return to exact', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ stockDisplay: 'hidden' }) }))
  checkStock((await visible(s))[0], 'hidden', null)
  const two = purchase(id, { quantity: 2 })
  await error(s.request('/api/quote', two), 409, 'out_of_stock')
  await error(s.request('/api/orders', two, proof()), 409, 'out_of_stock')
  await s.order(proof(), purchase(id))
  checkStock((await visible(s))[0], 'hidden', 0)
  await s.admin('product', local({ id, codes: ['Z1', 'Z2'] }))
  checkStock((await visible(s))[0], 'hidden', null)
  const [product] = await dashboard(s)
  assert.deepEqual([product.stock, product.held], [2, 1])
  await s.admin('products/bulk', change([product], 'exact'))
  checkStock((await visible(s))[0], 'exact', 2)
  await error(s.request('/api/quote', purchase(id, { version: product.version })), 409, 'price_changed')
})

test('a mixed batch sets defaults on missing options and leaves unlimited or blocked items unbanded', async (t) => {
  const source = createSupplyFixture({ stock: null })
  const s = await store(t, { options: { vendorFetch: source.fetch } })
  const { id: auto } = await s.open(merchant({ firstProduct: local() }))
  const { id: manual } = await s.admin('product', local({ codes: [], fulfillment: 'manual', capacity: null }))
  const { id: draft } = await s.admin('product', local({ active: false, codes: [] }))
  await run(s.env.DB, "INSERT INTO manual_products(product,prompt) VALUES(?, 'Size')", draft)
  const supplier = await s.admin('supplier', source.supplier)
  const { productId, skuId, currency, price } = source.item
  const { id: remote } = await s.admin('suppliers/' + supplier.id + '/import', {
    productId, skuId, currency, expectedCost: price, price: '5.25',
  })
  const before = await dashboard(s)
  assert.deepEqual(await s.admin('products/bulk', change(before, 'range')), { ok: true, updated: 4 })
  const after = await dashboard(s)
  for (const [key, limit] of [[auto, 10], [manual, 1], [draft, 1], [remote, 1]]) {
    const current = after.find((p) => p.id === key)
    const prev = before.find((p) => p.id === key)
    assert.equal(current.maxQuantity, limit)
    assert(current.version > prev.version)
    assert.equal((await one(s.env.DB, 'SELECT quantity_limit FROM product_options WHERE product=?', key)).quantity_limit, limit)
    assert.deepEqual(current, { ...prev, stockDisplay: 'range', updatedAt: current.version, version: current.version })
  }
  const items = await visible(s)
  assert.equal(items.length, 3)
  for (const p of items) checkStock(p, 'range', null, p.id === auto ? 'low' : undefined)
  const sync = async (options) => {
    s.options.vendorFetch = createSupplyFixture(options).fetch
    await s.admin('products/' + remote + '/sync', {})
    return (await visible(s)).find((p) => p.id === remote)
  }
  checkStock(await sync({ stock: 25 }), 'range', null, 'high')
  checkStock(await sync({ stock: 25, price: '9.00' }), 'range', 0)
  const blocked = (await dashboard(s)).find((p) => p.id === remote)
  assert.equal(blocked.stockIssue, 'price_changed')
  checkStock(blocked, 'range', 25)
  await s.admin('products/bulk', change([blocked], 'hidden'))
  checkStock((await visible(s)).find((p) => p.id === remote), 'hidden', 0)
})

test('a peer can read wholesale stock while the two shops choose retail visibility independently', async (t) => {
  const supplier = await store(t, { origin: 'https://warehouse.example' })
  const firstProduct = local({ stockDisplay: 'hidden', wholesale: '2', codes: ['A', 'B', 'C'] })
  await supplier.open(merchant({ firstProduct }))
  const { key, secret } = await supplier.admin('dealer', { name: 'Dealer' })
  const s = await store(t, { sim: supplier.sim, options: { vendorFetch: supplier.remote } })
  await s.open(merchant())
  const connection = await s.admin('supplier', { kind: 'peer', name: 'Warehouse', origin: supplier.origin, key, secret })
  const path = 'suppliers/' + connection.id + '/'
  const reference = id()
  const pending = await s.admin(path + 'topup', { amount: '10', reference })
  s.sim.fund(pending.address)
  s.sim.step()
  await supplier.tick()
  assert.equal((await s.admin(path + 'topup/' + reference)).state, 'delivered')
  const [item] = (await s.admin(path + 'catalogue')).items
  assert.equal(item.stock, 3)
  await s.admin(path + 'import', {
    productId: item.productId, skuId: item.skuId, currency: item.currency, expectedCost: item.price, price: '5.25',
  })
  await s.admin('products/bulk', change(await dashboard(s), 'range'))
  checkStock((await visible(supplier))[0], 'hidden', null)
  checkStock((await visible(s))[0], 'range', null, 'low')
  const [dealerItem] = await dashboard(s)
  assert.deepEqual([dealerItem.source, dealerItem.maxQuantity, dealerItem.cost, dealerItem.stock], ['peer', 1, '2', 3])
  assert.equal((await one(s.env.DB, 'SELECT quantity_limit FROM product_options')).quantity_limit, 1)
})

test('batch display changes keep private instructions, translated variants, price tiers, sales and inventory intact', async (t) => {
  const s = await store(t)
  const firstProduct = local({
    group: 'Book', variant: 'PDF', rank: 3, maxQuantity: 4, stockDisplay: 'status',
    seoTitle: 'Guide', seoDescription: 'Preview', instructions: 'PRIVATE-GUIDE',
    wholesale: '2', codes: ['A', 'B', 'C', 'D'],
  })
  const { id } = await s.open(merchant({ firstProduct }))
  const product = async () => (await dashboard(s))[0]
  await s.admin('tiers', { productId: id, tiers: [{ quantity: 3, price: '3' }] })
  await s.admin('sale', { productId: id, version: (await product()).version,
    sale: { price: '4', startsAt: 0, endsAt: s.sim.clock() + 60000 } })
  await s.admin('english', { id, productVersion: (await product()).version, version: 0, enabled: true,
    name: 'Atlas', variant: 'PDF', description: 'A map book', category: 'Books', seoTitle: '', seoDescription: '' })
  const buyer = proof()
  const pending = await s.order(buyer, purchase(id, { price: '4' }))
  const before = await product()
  assert.deepEqual([before.price, before.held, before.stock], ['5.25', 1, 3])
  await s.admin('products/bulk', change([before], 'range'))
  const updated = await product()
  assert.deepEqual(updated, { ...before, stockDisplay: 'range', version: updated.version, updatedAt: updated.version })
  const [translated] = await pageItems(s, '/en/p/' + id)
  checkStock(translated, 'range', null, 'low')
  assert.deepEqual(await s.admin('products/' + id + '/instructions'), {
    version: updated.version, instructions: firstProduct.instructions,
  })
  s.sim.fund(pending.address)
  s.sim.step()
  const delivered = await s.refresh(buyer)
  assert.deepEqual([delivered.codes, delivered.instructions, delivered.amount], [['A'], firstProduct.instructions, '4'])
})

test('validation, stale or missing products and a failed option write leave the entire selection untouched', async (t) => {
  const s = await store(t)
  await s.open(merchant({ firstProduct: local() }))
  await s.admin('product', local({ codes: [], stockDisplay: 'status' }))
  const before = await dashboard(s)
  const body = change(before, 'hidden')
  const [a, b] = body.items
  await error(s.request('/api/admin/products/bulk', body), 401, 'unauthorized')
  for (const stockDisplay of [undefined, null, '', 1, 'LOW', 'status ', ['range'], 'unknown']) {
    await error(submit(s, { ...body, stockDisplay }), 400, 'bad_request')
    if (stockDisplay !== undefined)
      await error(s.request('/api/admin/product', local({ id: a.id, codes: [], stockDisplay }), 'admin'), 400, 'bad_request')
  }
  for (const extra of [
    { action: 'publish' }, { category: 'extra' }, { items: [] }, { items: [a, a] },
    { items: [{ ...a, price: '9' }] }, { items: [{ ...a, stockDisplay: 'range' }] },
    { items: Array.from({ length: 51 }, () => ({ id: id('p_'), version: 0 })) },
  ]) await error(submit(s, { ...body, ...extra }), 400, 'bad_request')
  for (const other of [{ ...b, version: b.version - 1 }, { ...b, id: id('p_') }])
    await error(submit(s, { ...body, items: [a, other] }), 409, 'conflict')
  await run(s.env.DB, `CREATE TRIGGER reject_options BEFORE INSERT ON product_options
    WHEN NEW.stock_display='hidden' BEGIN SELECT RAISE(ABORT,'stale_quote'); END`)
  await error(submit(s, body), 409, 'conflict')
  assert.deepEqual(await dashboard(s), before)
  assert.equal((await one(s.env.DB, 'SELECT count(*) AS n FROM product_options')).n, 1)
})

test('v1 products default to exact and only one competing 50-product display change succeeds after upgrade', async (t) => {
  const s = await store(t)
  const db = s.env.DB
  await db.batch(tables.map((query) => sql(db, query)))
  await run(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,1,?)', await tag({ env: s.env }, 'schema', 'v1'))
  await run(db, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<50)
    INSERT INTO products(id,name,category,description,price,active,origin,created,updated,stock)
    SELECT 'p_'||printf('%032x',i), 'Atlas', '', '', 1000000,1,'local',1,1,7 FROM n`)
  await s.open(merchant())
  for (const p of await visible(s)) checkStock(p, 'exact', 7)
  const before = await dashboard(s)
  const modes = ['range', 'hidden']
  const requests = await Promise.all(modes.map((mode) => submit(s, change(before, mode))))
  assert.deepEqual(requests.map((r) => r.status).sort(), [200, 409])
  const winner = requests.findIndex((r) => r.ok)
  assert.deepEqual(await requests[winner].json(), { ok: true, updated: 50 })
  await error(requests[1 - winner], 409, 'conflict')
  const items = await visible(s)
  assert.equal(items.length, 50)
  for (const p of items) checkStock(p, modes[winner], null, modes[winner] === 'range' ? 'medium' : undefined)
})
