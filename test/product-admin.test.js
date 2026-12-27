import assert from 'node:assert/strict'
import test from 'node:test'
import { hasInventory, isManual, loadProductForEdit, productPayload } from '../public/admin/product-editor.js'
import { productsPage } from '../public/admin/products.js'
import { error, merchant, store } from './shop-fixture.js'

const local = { id: 'p_auto', source: 'local' }
const manual = { id: 'p_manual', source: 'local', fulfillment: 'manual' }
const fields = {
  name: ' 插画素材 ',
  category: '素材',
  description: '买家可见的说明',
  price: '12.000001',
  active: true,
  group: ' 插画 ',
  variant: ' 商用版 ',
  rank: '9999',
  stockDisplay: 'status',
  instructions: '第一步\n第二步',
  seoTitle: '插画素材商用版',
  seoDescription: '授权范围',
  fulfillment: 'auto',
  maxQuantity: '7',
  wholesale: '8.25',
  codes: 'sample',
  prompt: ' 需要哪种文件格式？ ',
  capacity: '4',
}

function payload(changes, item) {
  const values = { ...fields, ...changes }
  const elements = {
    namedItem: (key) => ({ value: values[key], checked: values[key] === true }),
  }
  return productPayload({ elements }, item)
}

test('automatic products keep precise prices and independently editable variant settings', () => {
  assert.deepEqual(payload({}), {
    name: '插画素材',
    category: '素材',
    description: '买家可见的说明',
    price: '12.000001',
    active: true,
    group: '插画',
    variant: '商用版',
    rank: 9999,
    stockDisplay: 'status',
    instructions: '第一步\n第二步',
    seoTitle: '插画素材商用版',
    seoDescription: '授权范围',
    maxQuantity: 7,
    wholesale: '8.25',
  })
  const cleared = payload({
    group: ' ', variant: '', rank: '', wholesale: '', maxQuantity: '10', stockDisplay: 'exact', active: false,
  }, local)
  assert.equal(cleared.id, local.id)
  assert.equal(cleared.rank, 0)
  assert.equal(cleared.maxQuantity, 10)
  assert.equal(cleared.stockDisplay, 'exact')
  assert.equal(cleared.active, false)
  for (const key of ['group', 'variant', 'wholesale']) assert.equal(cleared[key], '')
})

test('a manual listing only requests one non-sensitive answer and never sends card or wholesale fields', () => {
  for (const [value, expected] of [['', null], ['0', 0], ['999999', 999999]]) {
    const result = payload({ fulfillment: 'manual', capacity: value, wholesale: 'invalid' })
    assert.equal(result.fulfillment, 'manual')
    assert.equal(result.prompt, '需要哪种文件格式？')
    assert.equal(result.capacity, expected)
    assert.equal(result.maxQuantity, 1)
    for (const key of ['wholesale', 'codes', 'expectedStock', 'id']) assert.equal(key in result, false)
  }
})

test('unchanged hand-delivery capacity is omitted even when other fields change', () => {
  for (const stock of [null, 0, 4]) {
    const result = payload({ prompt: '', capacity: String(stock ?? '') }, { ...manual, stock })
    assert.equal(result.id, manual.id)
    assert.equal(result.prompt, '')
    assert.equal(result.fulfillment, 'manual')
    assert.equal(result.maxQuantity, 1)
    for (const key of ['capacity', 'expectedStock', 'wholesale', 'codes']) assert.equal(key in result, false)
  }
})

test('capacity edits include the previous dashboard value, including unlimited and zero', () => {
  for (const [stock, next] of [[null, 0], [0, null], [4, 1], [1, 999999], [4, null]]) {
    const result = payload({ capacity: String(next ?? '') }, { ...manual, stock })
    assert.equal(result.expectedStock, stock)
    assert.equal(result.capacity, next)
  }
  assert.throws(() => payload({ capacity: '3' }, manual), { code: 'conflict' })
})

test('existing products use their saved delivery type and only local automatic items can be replenished', () => {
  assert.equal(isManual(manual), true)
  assert.equal(hasInventory(manual), false)
  assert.equal(hasInventory(local), true)
  const edited = payload({ fulfillment: 'manual' }, local)
  assert.equal(edited.maxQuantity, 7)
  assert.equal(edited.wholesale, '8.25')
  for (const key of ['fulfillment', 'capacity', 'prompt']) assert.equal(key in edited, false)
  for (const source of ['peer', 'dujiao']) {
    const supplier = { id: 'p_supply', source }
    assert.equal(hasInventory(supplier), false)
    assert.equal(isManual(supplier), false)
    const result = payload({ fulfillment: 'manual', wholesale: 'invalid' }, supplier)
    assert.equal(result.id, supplier.id)
    assert.equal(result.maxQuantity, 1)
    assert.equal(result.variant, '商用版')
    for (const key of ['fulfillment', 'capacity', 'expectedStock', 'prompt', 'wholesale', 'codes'])
      assert.equal(key in result, false)
  }
})

test('the editor rejects incomplete variants, invalid choices and out-of-range integer settings', () => {
  for (const change of [{ group: ' ' }, { variant: '' }])
    assert.throws(() => payload(change), { code: 'invalid_variant' })
  for (const change of [
    { fulfillment: 'unknown' },
    { stockDisplay: 'unknown' },
    ...['-1', '1.5', '10000'].map((rank) => ({ rank })),
    ...['', '0', '1.2', '11'].map((maxQuantity) => ({ maxQuantity })),
    ...['-1', '2.5', '1000000'].map((capacity) => ({ capacity, fulfillment: 'manual' })),
  ])
    assert.throws(() => payload(change), { code: 'bad_request' })
})

test('the editor loads only a flagged guide, keeps the dashboard private and sends only explicit changes', async (t) => {
  const item = Object.freeze({ ...local, version: 4, hasInstructions: true })
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ version: 4, instructions: '第一步\r\n第二步' }),
  )
  assert.equal(await loadProductForEdit(local), local)
  assert.equal(request.mock.callCount(), 0)
  assert.throws(() => payload({ instructions: '' }, item), { code: 'conflict' })
  const editing = await loadProductForEdit(item)
  assert.equal(request.mock.callCount(), 1)
  const [path, options] = request.mock.calls[0].arguments
  assert.equal(path, '/api/admin/products/' + item.id + '/instructions')
  assert.equal(options.method, 'GET')
  assert.equal(options.cache, 'no-store')
  assert.equal('instructions' in item, false)
  assert.equal(editing.instructions, '第一步\r\n第二步')
  assert.equal('instructions' in payload({ name: '新名字' }, editing), false)
  assert.equal('instructions' in payload({ instructions: '' }, local), false)
  assert.equal(payload({ instructions: '  ' }, editing).instructions, '')
  assert.equal(payload({ instructions: '更新' }, editing).instructions, '更新')
})

test('failed, incomplete or stale guide reads prevent mounting an editable product', async (t) => {
  const item = { ...local, version: 4, hasInstructions: true }
  const ctx = { data: { products: [item] } }
  const responses = [
    () => { throw new Error('offline') },
    () => Response.json({ version: 4 }),
    () => Response.json({ version: 4, instructions: '' }),
    () => Response.json({ version: 4, instructions: 'x'.repeat(2001) }),
    () => Response.json({ version: 5, instructions: 'updated' }),
  ]
  const request = t.mock.method(globalThis, 'fetch', () => responses.shift()())
  for (const code of ['unavailable', 'unavailable', 'unavailable', 'unavailable', 'conflict'])
    await assert.rejects(productsPage(ctx, item.id), { code })
  assert(request.mock.calls.every(({ arguments: [, options] }) => options.method === 'GET'))
  assert.equal('instructions' in item, false)
})

test('product form settings round-trip without exposing instructions or overwriting newer capacity', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const create = payload({ fulfillment: 'manual' })
  const { id } = await s.admin('product', create)
  const find = async () => (await s.dash()).products.find((product) => product.id === id)
  t.mock.method(globalThis, 'fetch', (path) => s.request(path, undefined, 'admin'))
  const edit = async () => loadProductForEdit(await find())
  const summary = await find()
  const original = await loadProductForEdit(summary)
  for (const key of [
    'group', 'variant', 'rank', 'maxQuantity', 'stockDisplay', 'instructions',
    'seoTitle', 'seoDescription', 'fulfillment', 'prompt',
  ]) assert.equal(original[key], create[key])
  assert.equal(original.stock, create.capacity)
  const automatic = payload({ name: '独立商品名', variant: '个人版', rank: '2' })
  await s.admin('product', { ...automatic, codes: ['TEST-ITEM'] })
  const { products } = await s.data('/api/shop')
  assert.deepEqual(products.map((item) => item.variant), ['商用版', '个人版'])
  assert.equal(products[0].group, products[1].group)
  for (const item of products) {
    assert.equal(item.stock, null)
    assert.equal('instructions' in item, false)
    assert.equal('hasInstructions' in item, false)
  }
  await s.admin('product', payload({ capacity: '2' }, original))
  await assert.rejects(loadProductForEdit(summary), { code: 'conflict' })
  const staleName = payload({ name: '定制服务', instructions: '' }, original)
  await error(s.request('/api/admin/product', staleName, 'admin'), 409, 'conflict')
  assert.equal((await find()).name, original.name)
  await s.admin('product', payload({ name: '定制服务', capacity: '2' }, await edit()))
  assert.equal((await find()).stock, 2)
  const stale = payload({ capacity: '' }, original)
  await error(s.request('/api/admin/product', stale, 'admin'), 409, 'conflict')
  const current = await edit()
  assert.equal(current.instructions, create.instructions)
  assert.equal(current.stock, 2)
  assert.equal(current.name, '定制服务')
  await s.admin('product', payload({ capacity: '' }, current))
  assert.equal((await find()).stock, null)
})
