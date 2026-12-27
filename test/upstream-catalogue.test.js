import assert from 'node:assert/strict'
import test from 'node:test'
import { one, run } from '../src/basic.js'
import { catalogue, quote } from '../src/supply/index.js'
import { client } from '../src/supply/transport.js'
import { local, merchant, proof, purchase, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

async function shop(t, options = {}) {
  const s = await store(t, { options })
  s.sim.step(-10000)
  await s.open(merchant())
  const dealer = await s.admin('dealer', { kind: 'dujiao', name: 'PRIVATE-DEALER' })
  const supplier = { origin: s.origin, key: dealer.key, secret: dealer.secret }
  const signed = client(supplier, { fetch: s.remote })
  const read = (path) => signed(path, 1048576)
  const save = (fields) => s.admin('product', local({ wholesale: '2.10', codes: [], ...fields }))
  return { s, dealer, supplier, read, save }
}

test('signed catalogue and quotes expose one public wholesale SKU without writing to the shop', async (t) => {
  const { s, dealer, supplier, read, save } = await shop(t)
  const { id } = await save({
    name: '数字手册', description: '下载授权', codes: ['PRIVATE-CODE'], instructions: 'PRIVATE-INSTRUCTIONS',
  })
  const db = s.env.DB
  await run(db, 'UPDATE dealers SET balance=? WHERE id=?', 8999999999999999, dealer.id)
  const changes = () => one(db, 'SELECT total_changes() AS n')
  const before = await changes()
  const ping = await read('/ping')
  assert.deepEqual(ping, {
    ok: true, user_id: 1, site_name: merchant().name, protocol_version: '1.0',
    balance: '8999999999.999999', currency: 'USDT', member_level: null,
  })
  const categories = await read('/categories')
  assert.equal(categories.product_category_filter, true)
  assert.equal(categories.product_updated_after_filter, true)
  assert.equal(categories.categories.length, 1)
  assert.equal(categories.categories[0].id, 1)
  assert.equal(categories.categories[0].parent_id, 0)
  assert.ok(categories.categories[0].name['zh-CN'])
  const page = await read('/products')
  assert.equal(page.total, 1)
  assert.equal(page.includes_inactive, false)
  const [item] = page.items
  assert.ok(Number.isSafeInteger(item.id) && item.id > 0)
  assert.equal(item.category_id, 1)
  assert.equal(item.title['zh-CN'], '数字手册')
  assert.equal(item.description['zh-CN'], '下载授权')
  assert.equal(item.price_amount, '2.10')
  assert.equal(item.currency, 'USDT')
  assert.equal(item.min_purchase_quantity, 1)
  assert.equal(item.max_purchase_quantity, 10)
  assert.equal(item.created_at, new Date(s.sim.clock()).toISOString())
  assert.equal(item.updated_at, new Date(item.updated_at).toISOString())
  assert.deepEqual(item.skus, [{
    id: item.id, sku_code: 'DEFAULT', spec_values: {}, price_amount: '2.10',
    stock_status: 'low_stock', stock_quantity: 1, is_active: true,
  }])
  assert.deepEqual(await read('/products/' + item.id), { ok: true, product: item })
  const data = JSON.stringify({ ping, categories, page })
  for (const hidden of [id, 'PRIVATE-', dealer.id, dealer.key, dealer.secret, merchant().treasury, merchant().support])
    assert.ok(!data.includes(hidden))
  assert.doesNotMatch(data, /"wholesale"|"cost"|"price"|"held"|"sold"|"origin"|"supplier"|"sealed"|"instructions"/)
  const ref = { productId: String(item.id), skuId: String(item.id) }
  const offer = { ...ref, name: '数字手册', price: '2.10', stock: 1, currency: 'USDT' }
  const result = await catalogue(supplier, { fetch: s.remote })
  assert.deepEqual(result.items, [offer])
  assert.equal(result.balance, ping.balance)
  assert.deepEqual(await quote(supplier, ref, { fetch: s.remote }), { ...offer, balance: ping.balance })
  assert.deepEqual(await changes(), before)
})

test('the directory omits drafts, manual goods, imports and prices that cannot be represented in cents', async (t) => {
  const vendor = createSupplyFixture()
  const { s, read, save } = await shop(t, { vendorFetch: vendor.fetch })
  const connected = await s.admin('supplier', vendor.supplier)
  const { productId, skuId, price, currency } = vendor.item
  await s.admin('suppliers/' + connected.id + '/import', {
    productId, skuId, price: '9.50', active: true, expectedCost: price, currency,
  })
  await save({ wholesale: null, fulfillment: 'manual', prompt: 'PRIVATE-FORM', capacity: 10 })
  await save({ wholesale: null })
  await save({ wholesale: '2.100001' })
  await save({ wholesale: '0.009999' })
  const draft = await save({ active: false })
  assert.deepEqual((await read('/products?include_inactive=true')).items, [])
  await save({ id: draft.id, active: true, wholesale: '0.01' })
  const [item] = (await read('/products')).items
  assert.equal(item.price_amount, '0.01')
  assert.equal(item.skus[0].stock_status, 'out_of_stock')
  assert.equal(item.skus[0].stock_quantity, 0)
  await s.admin('stock', { id: draft.id, codes: Array.from({ length: 20 }, (_, i) => 'key-' + i) })
  const detail = async () => (await read('/products/' + item.id)).product.skus[0]
  assert.equal((await detail()).stock_status, 'low_stock')
  await s.admin('stock', { id: draft.id, codes: ['extra'] })
  assert.equal((await detail()).stock_status, 'in_stock')
  assert.equal((await detail()).stock_quantity, 21)
  await s.order(proof(), purchase(draft.id))
  assert.equal((await detail()).stock_quantity, 20)
})

test('Go pagination echoes category, page and bounded size and applies RFC3339 cursors before counting', async (t) => {
  const { s, read, save } = await shop(t)
  for (const name of ['A', 'B', 'C']) {
    await save({ name })
    s.sim.step(1000)
  }
  const first = await read('/products?category_id=1&page_size=1&page=1')
  assert.equal(first.category_id, 1)
  assert.equal(first.total, 3)
  assert.equal(first.items[0].title['zh-CN'], 'C')
  const second = await read('/products?page=2&page_size=1')
  assert.equal(second.page, 2)
  assert.equal(second.page_size, 1)
  assert.equal(second.items[0].title['zh-CN'], 'B')
  const beyond = await read('/products?page=4&page_size=1')
  assert.equal(beyond.total, 3)
  assert.deepEqual(beyond.items, [])
  const defaults = await read('/products?page=-1&page_size=201')
  assert.equal(defaults.page, 1)
  assert.equal(defaults.page_size, 50)
  assert.equal((await read('/products?page_size=200')).page_size, 200)
  const other = await read('/products?category_id=2')
  assert.equal(other.category_id, 2)
  assert.deepEqual(other.items, [])
  assert.equal(other.total, 0)
  for (const category of ['0', '-1', '1.2', 'x', '9007199254740992'])
    await assert.rejects(read('/products?category_id=' + category), { code: 'supplier_rejected' })
  const boundary = second.items[0].updated_at
  const localTime = new Date(Date.parse(boundary) + 8 * 3600000).toISOString().replace('Z', '+08:00')
  for (const after of [boundary, localTime, encodeURIComponent(localTime)]) {
    const filtered = await read('/products?updated_after=' + after)
    assert.equal(filtered.total, 1)
    assert.deepEqual(filtered.items, first.items)
  }
  for (const after of ['malformed', '2099-02-30T00:00:00Z', '2099-01-01T24:00:00Z'])
    assert.equal((await read('/products?updated_after=' + after)).total, 3)
})

test('withdrawn wholesale prices leave only a paginated inactive ID for stock sync', async (t) => {
  const { s, read, save } = await shop(t)
  const { id } = await save({ name: 'First' })
  const [first] = (await read('/products')).items
  await save({ id, name: 'PRIVATE-REVISION', description: 'PRIVATE-TEXT', wholesale: null })
  await save({ name: 'Second' })
  const before = await one(s.env.DB, 'SELECT total_changes() AS n')
  const visible = await read('/products?category_id=1&include_inactive=false&page_size=1')
  assert.equal(visible.total, 1)
  assert.equal(visible.items[0].title['zh-CN'], 'Second')
  const page = await read('/products?category_id=1&include_inactive=true&page_size=1&page=2')
  assert.equal(page.total, 2)
  assert.deepEqual(page.items, [{ id: first.id, is_active: false }])
  await assert.rejects(read('/products/' + first.id), { code: 'product_unavailable' })
  assert.deepEqual(await one(s.env.DB, 'SELECT total_changes() AS n'), before)
})

test('incremental sync detects stock-only changes, retired prices, delisting and shop pauses', async (t) => {
  const { s, read, save } = await shop(t)
  const { id } = await save({ name: 'A' })
  const sync = (after) => read('/products?include_inactive=true&updated_after=' + after)
  const [first] = (await read('/products')).items
  assert.equal((await sync(first.updated_at)).total, 0)
  await s.admin('stock', { id, codes: ['PRIVATE-CODE'] })
  const [stock] = (await sync(first.updated_at)).items
  assert.equal(stock.skus[0].stock_quantity, 1)
  assert.ok(stock.updated_at > first.updated_at)
  s.sim.step(20000)
  await save({ id, name: 'A', wholesale: '3' })
  const [second] = (await read('/products')).items
  assert.notEqual(second.id, first.id)
  assert.equal(second.price_amount, '3.00')
  const retired = { id: first.id, is_active: false }
  const changed = await sync(stock.updated_at)
  assert.equal(changed.includes_inactive, true)
  assert.deepEqual(changed.items, [second, retired])
  await assert.rejects(read('/products/' + first.id), { code: 'product_unavailable' })
  await assert.rejects(read('/products/99999'), { code: 'product_not_found' })
  await save({ id, name: 'PRIVATE-HIDDEN', wholesale: '3', active: false })
  const stopped = [{ id: second.id, is_active: false }, retired]
  assert.deepEqual((await sync(second.updated_at)).items, stopped)
  assert.deepEqual((await read('/products')).items, [])
  await assert.rejects(read('/products/' + second.id), { code: 'product_unavailable' })
  await save({ id, name: 'A' })
  const [restored] = (await read('/products')).items
  assert.equal(restored.id, first.id)
  s.sim.step(1000)
  await s.admin('shop', merchant({ open: false }))
  const closedAt = new Date(s.sim.clock()).toISOString()
  assert.deepEqual((await sync(restored.updated_at)).items, stopped)
  assert.deepEqual((await read('/products')).items, [])
  await assert.rejects(read('/products/' + first.id), { code: 'product_unavailable' })
  s.sim.step(1000)
  await s.admin('shop', merchant())
  assert.equal((await sync(closedAt)).items.find((item) => item.is_active).id, first.id)
})
