import assert from 'node:assert/strict'
import test from 'node:test'
import { one } from '../src/basic.js'
import { listProducts } from '../src/retail.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

const product = async (s, id) => (await s.dash()).products.find((p) => p.id === id)
const publicItems = async (s) => (await s.data('/api/shop')).products
const edit = (s, id, fields) => s.admin('product', local({ id, codes: [], ...fields }))
const ids = (items) => items.map((p) => p.id)

test('the dashboard never decrypts guides and only the shop owner can read one product at a time', async (t) => {
  const s = await store(t)
  const other = await store(t)
  const first = await s.open(merchant({ firstProduct: local({ instructions: 'PRIVATE-FIRST' }) }))
  const second = await s.admin('product', local({ active: false, instructions: 'PRIVATE-SECOND', codes: [] }))
  const blank = await s.admin('product', local({ codes: [] }))
  await other.open(merchant({ firstProduct: local({ instructions: 'PRIVATE-OTHER' }) }))
  const decrypt = t.mock.method(crypto.subtle, 'decrypt')
  const dashboard = await s.dash()
  const find = ({ id }) => dashboard.products.find((p) => p.id === id)
  assert.equal(find(first).hasInstructions, true)
  assert.equal(find(second).hasInstructions, true)
  assert.equal('hasInstructions' in find(blank), false)
  assert.doesNotMatch(JSON.stringify(dashboard), /"instructions"|PRIVATE-/)
  assert.doesNotMatch(JSON.stringify(await publicItems(s)), /[Ii]nstructions|PRIVATE-/)
  const route = ({ id }) => '/api/admin/products/' + id + '/instructions'
  const read = (item) => s.request(route(item), undefined, 'admin')
  await error(s.request(route(first)), 401, 'unauthorized')
  await error(other.request(route(first), undefined, 'admin'), 404, 'not_found')
  await error(s.request(route(first) + '?all=1', undefined, 'admin'), 400, 'bad_request')
  await error(s.request(route(first), {}, 'admin'), 404, 'not_found')
  await error(read({ id: 'p_basket' }), 404, 'not_found')
  assert.deepEqual(await (await read(blank)).json(), { version: find(blank).version, instructions: '' })
  assert.equal(decrypt.mock.callCount(), 0)
  const response = await read(second)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(await response.json(), { version: find(second).version, instructions: 'PRIVATE-SECOND' })
  assert.equal(decrypt.mock.callCount(), 1)
})

test('the selected variant leads its active siblings while the catalogue ranks all visible products', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const add = (variant, rank, extra) => s.admin('product', local({
    group: 'Atlas', variant, rank, codes: [variant], stockDisplay: 'status', ...extra,
  }))
  const small = await add('Small', 1, { maxQuantity: 2, codes: ['S1', 'S2'] })
  const medium = await add('Medium', 2, { group: 'atlas', codes: [] })
  const large = await add('Large', 4, { group: 'ATLAS', price: '9.5' })
  const other = await add('Small', 3, { group: 'Poster', codes: ['P1'] })
  const hidden = await add('Draft', 5, { active: false })
  const detail = (pid) => listProducts({ db: s.env.DB, env: s.env }, false, pid)
  const items = await publicItems(s)
  assert.deepEqual(ids(items), [large.id, other.id, medium.id, small.id])
  assert.deepEqual(ids(await detail(small.id)), [small.id, large.id, medium.id])
  assert.deepEqual(ids(await detail(medium.id)), [medium.id, large.id, small.id])
  assert.deepEqual(ids(await detail(other.id)), [other.id])
  assert.deepEqual(ids(await detail(hidden.id)), [])
  assert.deepEqual(items.map((p) => p.stock), [null, null, 0, null])
  assert.equal(items.at(-1).maxQuantity, 2)
  assert.equal(items[0].price, '9.5')
  assert.equal((await product(s, small.id)).stock, 2)
  assert.equal((await product(s, hidden.id)).stock, 1)
  await error(s.request('/api/orders', purchase(hidden.id), proof()), 404, 'not_found')
  await error(s.request('/api/orders', purchase(medium.id), proof()), 409, 'out_of_stock')
  await error(s.request('/api/orders', purchase(large.id), proof()), 409, 'price_changed')
  assert.equal(s.sim.records.size, 0)
})

test('variant names are unique per group and a conflicting edit rolls back its price and stock', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ group: 'Book', variant: 'PDF' }) }))
  const save = (extra) => s.request('/api/admin/product', local({ codes: ['new-code'], ...extra }), 'admin')
  for (const extra of [{ group: 'Book' }, { variant: 'EPUB' }, { group: ' ', variant: 'EPUB' }])
    await error(save(extra), 400, 'invalid_variant')
  for (const extra of [
    { group: 'Book\nX', variant: 'v1' }, { group: 'Book', variant: 'v\t2' },
    { rank: -1 }, { rank: 10000 }, { maxQuantity: 0 }, { maxQuantity: 1.5 }, { maxQuantity: 11 },
    { stockDisplay: 'invalid' }, { instructions: 'x'.repeat(2001) },
    { seoTitle: 'y'.repeat(81) }, { seoDescription: 'a\nb' },
  ]) await error(save(extra), 400, 'bad_request')
  const duplicate = { group: ' book ', variant: ' pdf ' }
  await error(save(duplicate), 409, 'variant_conflict')
  const other = await s.admin('product', local({ group: 'Book', variant: 'EPUB', codes: [] }))
  const before = await product(s, other.id)
  await error(save({ ...duplicate, id: other.id, price: '6' }), 409, 'variant_conflict')
  const after = await product(s, other.id)
  assert.equal(after.version, before.version)
  assert.equal(after.price, before.price)
  assert.equal(after.variant, 'EPUB')
  assert.equal(after.stock, 0)
  assert.equal((await s.dash()).products.length, 2)
  assert.equal((await s.admin('stock', { id, codes: ['new-code'] })).added, 1)
})

test('omitted retail settings survive edits, explicit blanks clear them and earlier orders keep their snapshot', async (t) => {
  const s = await store(t)
  const settings = {
    group: '画册', variant: '电子版', rank: 8, maxQuantity: 3, stockDisplay: 'status',
    instructions: '请在此处兑换\nPRIVATE-REDEEM-GUIDE', seoTitle: '画册下载', seoDescription: '电子版说明',
  }
  const { id } = await s.open(merchant({ firstProduct: local({ ...settings, codes: ['A', 'B'] }) }))
  const [original] = await publicItems(s)
  assert.equal('instructions' in original, false)
  assert.equal('hasInstructions' in original, false)
  const key = proof()
  const order = purchase(id, { version: original.version, expectedAmount: '5.25' })
  const pending = await s.order(key, order)
  assert.equal('instructions' in pending, false)
  assert.equal(pending.variant, settings.variant)
  const snapshot = await one(s.env.DB, 'SELECT revision,instructions FROM order_options WHERE order_id=?', pending.id)
  assert.equal(snapshot.revision, original.version)
  assert(snapshot.instructions && !snapshot.instructions.includes('PRIVATE-REDEEM-GUIDE'))
  await edit(s, id, { name: '画册修订版' })
  const edited = await product(s, id)
  const { instructions, ...visible } = settings
  for (const [field, value] of Object.entries(visible)) assert.equal(edited[field], value, field)
  assert.equal('instructions' in edited, false)
  assert.equal(edited.hasInstructions, true)
  const guide = () => s.admin('products/' + id + '/instructions')
  assert.deepEqual(await guide(), { version: edited.version, instructions })
  assert(edited.version > original.version)
  await error(s.request('/api/quote', order), 409, 'price_changed')
  await error(s.request('/api/orders', order, proof()), 409, 'price_changed')
  await edit(s, id, {
    name: '新版', price: '8', group: '', variant: '', rank: 0, maxQuantity: 10,
    stockDisplay: 'exact', instructions: ' ', seoTitle: '', seoDescription: '',
  })
  const current = await product(s, id)
  for (const field of ['group', 'variant', 'rank', 'instructions', 'hasInstructions', 'seoTitle', 'seoDescription'])
    assert.equal(field in current, false, field)
  assert.deepEqual(await guide(), { version: current.version, instructions: '' })
  assert.equal(current.maxQuantity, 10)
  assert.equal((await publicItems(s))[0].stock, 1)
  assert.equal((await s.order(key, order)).id, pending.id)
  s.sim.fund(pending.address)
  s.sim.step()
  const delivered = await s.refresh(key)
  assert.equal(delivered.state, 'delivered')
  assert.deepEqual(delivered.codes, ['A'])
  assert.equal(delivered.instructions, settings.instructions)
  assert.equal(delivered.group, settings.group)
  assert.equal(delivered.variant, settings.variant)
  assert.equal(delivered.name, original.name)
  assert.equal(delivered.amount, original.price)
  assert.equal('instructions' in await s.details(pending.id), false)
  const next = proof()
  const second = await s.order(next, purchase(id, { price: '8', version: current.version }))
  s.sim.fund(second.address)
  s.sim.step()
  const secondView = await s.refresh(next)
  assert.deepEqual(secondView.codes, ['B'])
  assert.equal('instructions' in secondView, false)
  assert.equal('variant' in secondView, false)
})

test('per-variant limits apply to quotes, tiers and orders, and competing buyers cannot split the last batch', async (t) => {
  const s = await store(t)
  const firstProduct = local({
    codes: ['A1', 'A2', 'A3'], group: 'Voucher', variant: 'A', maxQuantity: 2, stockDisplay: 'status',
  })
  const { id } = await s.open(merchant({ firstProduct }))
  const other = await s.admin('product', local({ group: 'Voucher', variant: 'B', codes: ['B1'] }))
  const excess = purchase(id, { quantity: 3 })
  await error(s.request('/api/quote', excess), 409, 'quantity_limit')
  await error(s.request('/api/orders', excess, proof()), 409, 'quantity_limit')
  const tiers = (quantity) => ({ productId: id, tiers: [{ quantity, price: '4' }] })
  await error(s.request('/api/admin/tiers', tiers(3), 'admin'), 400, 'bad_request')
  await s.admin('tiers', tiers(2))
  const body = purchase(id, { quantity: 2, expectedAmount: '8' })
  const keys = [proof(), proof()]
  const results = await Promise.all(keys.map((key) => s.request('/api/orders', body, key)))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  await error(results.find((r) => !r.ok), 409, 'out_of_stock')
  const winner = keys[results.findIndex((r) => r.ok)]
  const order = await s.lookup(winner)
  const reserved = await product(s, id)
  assert.deepEqual([reserved.stock, reserved.held, reserved.sold], [1, 2, 0])
  assert.equal((await product(s, other.id)).stock, 1)
  assert.equal(s.sim.records.size, 1)
  await edit(s, id, { maxQuantity: 1 })
  await error(s.request('/api/orders', body, proof()), 409, 'quantity_limit')
  await edit(s, id, { maxQuantity: 2 })
  assert.equal('tiers' in await product(s, id), false)
  assert.equal((await s.order(winner, body)).id, order.id)
  s.sim.fund(order.address)
  s.sim.step()
  assert.deepEqual((await s.refresh(winner)).codes, ['A1', 'A2'])
  const final = await s.order(proof(), purchase(id))
  assert.equal((await publicItems(s)).find((p) => p.id === id).stock, 0)
  s.sim.step(final.expiresAt - s.sim.clock())
  await s.admin('orders/' + final.id + '/refresh', {})
  assert.equal((await publicItems(s)).find((p) => p.id === id).stock, null)
  const restored = await product(s, id)
  assert.deepEqual([restored.stock, restored.held, restored.sold], [1, 0, 2])
})

test('supplier variants keep single-unit purchasing and private instructions across catalogue refreshes', async (t) => {
  const source = createSupplyFixture()
  const s = await store(t, { options: { vendorFetch: source.fetch } })
  await s.open(merchant())
  const supplier = await s.admin('supplier', source.supplier)
  const { productId, skuId, price, currency } = source.item
  const sync = () => s.admin('suppliers/' + supplier.id + '/import', {
    productId, skuId, currency, expectedCost: price, price: '5.25',
  })
  const { id } = await sync()
  for (const fields of [
    { fulfillment: 'manual' }, { capacity: 2 }, { prompt: '需求' }, { maxQuantity: 2 },
    { wholesale: '2' }, { codes: ['local-only'] },
  ]) {
    const body = local({ id, codes: [], ...fields })
    await error(s.request('/api/admin/product', body, 'admin'), 400, 'bad_request')
  }
  await error(s.request('/api/admin/stock', { id, codes: ['local-only'] }, 'admin'), 400, 'bad_request')
  const settings = { group: '订阅', variant: '月卡', instructions: '兑换须知', stockDisplay: 'status' }
  await edit(s, id, settings)
  assert.equal((await sync()).id, id)
  const [p] = await publicItems(s)
  assert.equal(p.stock, null)
  assert.equal(p.maxQuantity, 1)
  assert.equal(p.variant, settings.variant)
  assert.deepEqual(await s.admin('products/' + id + '/instructions'), {
    version: p.version, instructions: settings.instructions,
  })
  for (const field of ['instructions', 'supplierId', 'cost', 'upstreamId']) assert.equal(field in p, false)
  const extra = purchase(id, { quantity: 2 })
  await error(s.request('/api/quote', extra), 400, 'bad_request')
  await error(s.request('/api/orders', extra, proof()), 400, 'bad_request')
  const buyer = proof()
  const row = await s.order(buyer, purchase(id, { version: p.version }))
  assert.equal('instructions' in row, false)
  assert.equal(source.orders.size, 0)
  await edit(s, id, { instructions: '新的兑换须知' })
  s.sim.fund(row.address)
  s.sim.step()
  const delivered = await s.refresh(buyer)
  assert.deepEqual(delivered.codes, [source.code])
  assert.equal(delivered.instructions, settings.instructions)
  assert.equal(source.orders.size, 1)
})
