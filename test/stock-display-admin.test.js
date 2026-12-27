import assert from 'node:assert/strict'
import test from 'node:test'
import { bulkFilter, bulkPage, bulkPayload } from '../public/admin/bulk.js'
import { productEditor, productPayload } from '../public/admin/product-editor.js'
import { filterProducts, inventoryLabel, productsPage } from '../public/admin/products.js'
import { Element } from './basket-browser-fixture.js'
import { error, local, merchant, store } from './shop-fixture.js'

const modes = ['exact', 'status', 'range', 'hidden']
const item = (n, stock, extra) => ({
  id: 'p_' + n.toString(16).padStart(32, '0'), version: n, name: '图集 ' + n, price: '5',
  source: 'local', active: true, stock, held: 0, sold: 0, category: '图集', ...extra,
})
const change = (products, stockDisplay) => bulkPayload(products, {
  action: 'stockDisplay', stockDisplay, price: '99', category: '不提交',
})

class Control extends Element {
  get value() {
    return this._value
  }
  set value(value) {
    this._value = String(value)
  }
  get elements() {
    return { namedItem: (name) => this.querySelector('[name=' + name + ']') }
  }
  querySelectorAll(selector) {
    const match = /^\[(name|role)=(\w+)\]$/.exec(selector)
    if (!match) return super.querySelectorAll(selector)
    return this.nodes.filter((node) => node.attrs[match[1]] === match[2])
  }
  setCustomValidity(message) {
    this.validationMessage = message
  }
  choose(name, value) {
    const target = this.elements.namedItem(name)
    target.value = value
    target.events.change({ target })
  }
}

function context(t, products, receipt) {
  globalThis.Node = Control
  globalThis.document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
  }
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
  })
  return { data: { products, suppliers: [] }, params: new URLSearchParams(), receipt }
}

test('one product defaults to exact, reopens its saved display and explains each buyer-facing choice', (t) => {
  const upstream = item(1, 8, { source: 'peer' })
  const ctx = context(t, [upstream])
  for (const saved of [undefined, ...modes]) {
    const product = { ...upstream, stockDisplay: saved }
    const view = productEditor(ctx, product)
    const select = view.elements.namedItem('stockDisplay')
    assert.equal(select.value, saved ?? 'exact')
    assert.deepEqual(select.querySelectorAll('option').map((option) => option.value), modes)
    for (const mode of modes) {
      view.choose('stockDisplay', mode)
      const body = productPayload(view, product)
      assert.equal(body.stockDisplay, mode)
      assert.equal(body.version, product.version)
      assert.equal('stock' in body, false)
      if (mode === 'range') assert.match(view.textContent, /1–5.*余量不多.*6–20.*库存适中.*21.*库存充足/)
      if (mode === 'hidden') assert.match(view.textContent, /不显示库存标签.*售罄/)
    }
    select.value = 'custom'
    assert.throws(() => productPayload(view, product), { code: 'bad_request' })
  }
})

test('filters use actual stock, keep unknown and unlimited stock out of bands and separate supply issues', () => {
  const products = [0, 1, 5, 6, 20, 21].map((n) => item(n, n, { stockDisplay: 'hidden' }))
  const manual = item(30, null, { fulfillment: 'manual', active: false, category: '' })
  const supplier = item(31, null, { source: 'dujiao', supplierId: 's_demo' })
  const blocked = item(32, 2, { source: 'peer', stockIssue: 'price_changed' })
  const rows = [...products, manual, supplier, blocked]
  const filter = (stockStatus) => filterProducts(rows, { stockStatus })
  assert.deepEqual(filter('low'), products.slice(1, 3))
  assert.deepEqual(filter('medium'), products.slice(3, 5))
  assert.deepEqual(filter('high'), products.slice(5))
  assert.deepEqual(filter('empty'), [products[0]])
  assert.deepEqual(filter('issues'), [blocked])
  assert.deepEqual(filter('available'), [...products.slice(1), manual, supplier])
  assert.deepEqual(bulkFilter(rows, { category: '', stockStatus: 'available', status: 'inactive' }), [manual])
  assert.deepEqual(filterProducts(rows, { source: 'supplier', supplierId: 's_demo' }), [supplier])
  assert.deepEqual(filterProducts(rows, { source: 'migrated', migrated: new Set([products[0].id]) }), [products[0]])
  assert.equal(inventoryLabel(supplier), '可售 · 数量未知')
  assert.equal(inventoryLabel(blocked), '库存记录 2 件')
  assert.equal(inventoryLabel(manual), '不限接单量')
  assert.equal(inventoryLabel({ ...manual, stock: 5 }), '可接 5 单')
})

test('stock refresh restores search and filters by category name even if other categories change order', (t) => {
  const target = item(1, 3, { source: 'peer', variant: 'Plus', group: '年卡', cost: '2', stockDisplay: 'hidden' })
  const rows = [target, item(2, 0, { category: 'A' }), item(3, 5, { source: 'peer', cost: '2' })]
  const view = productsPage(context(t, rows, {
    stockRefresh: target.id, source: 'supply', status: 'active', category: '图集', stockStatus: 'low', query: 'plus',
  }))
  const visible = () => view.querySelectorAll('.product-item').map((node) => node.textContent)
  assert.equal(visible().length, 1)
  assert.match(visible()[0], /可售 3 件.*仅显示售罄/)
  view.elements.namedItem('query').input('')
  assert.equal(visible().length, 2)
  view.choose('stockStatus', 'empty')
  assert.equal(visible().length, 0)
  view.choose('source', 'all')
  assert.equal(visible().length, 0)
  view.choose('categoryFilter', '')
  assert.match(visible()[0], /可售 0 件/)
})

test('bulk changes preserve checked products, while filtering clears them and limits selection to visible rows', (t) => {
  const rows = [item(1, 1, { migrationSku: 'BOX-1' }), item(2, 0), item(3, 15, { active: false })]
  const view = bulkPage(context(t, rows))
  const boxes = () => view.querySelectorAll('[name=product]')
  const checked = () => boxes().filter((box) => box.checked).map((box) => box.value)
  const button = (title) => view.querySelectorAll('button').find((node) => node.textContent === title)
  const all = () => button('全选当前结果').events.click()
  all()
  view.choose('action', 'stockDisplay')
  view.choose('stockDisplay', 'range')
  assert.deepEqual(checked(), rows.map((row) => row.id))
  assert.match(view.textContent, /1–5.*6–20.*21/)
  for (const [name, value] of [['stockStatus', 'available'], ['status', 'active'], ['categoryFilter', '0']]) {
    view.choose(name, value)
    assert.deepEqual(checked(), [])
    assert(button('预览变更').disabled)
    assert.match(view.textContent, /已清空勾选/)
    all()
  }
  assert.deepEqual(checked(), [rows[0].id])
  view.elements.namedItem('query').input('box-1')
  assert.deepEqual(checked(), [])
  all()
  view.choose('stockDisplay', 'hidden')
  assert.deepEqual(checked(), [rows[0].id])
  assert(!button('预览变更').disabled)
})

test('bulk display changes accept every source but send only IDs, versions and a valid display mode', () => {
  const items = [item(1, 0), item(2, null, { fulfillment: 'manual' }), item(3, null, { source: 'dujiao' }),
    item(4, 50, { source: 'peer', stockIssue: 'supplier_unavailable', instructions: 'PRIVATE' })]
  for (const stockDisplay of modes)
    assert.deepEqual(change(items, stockDisplay), {
      action: 'stockDisplay', stockDisplay, items: items.map(({ id, version }) => ({ id, version })),
    })
  for (const invalid of [undefined, null, '', 'unknown', 'constructor', ['hidden']])
    assert.throws(() => change(items, invalid), /库存展示/)
  const many = Array.from({ length: 51 }, (_, i) => item(i, 4))
  assert.equal(change(many.slice(1), 'range').items.length, 50)
  for (const selection of [many, []]) assert.throws(() => change(selection, 'hidden'), /1 至 50/)
  assert.throws(() => change([items[0], items[0]], 'hidden'), /刷新/)
})

test('a stale preview cannot overwrite a newer choice or change another selected product', async (t) => {
  const s = await store(t)
  await s.open(merchant({ firstProduct: local() }))
  await s.admin('product', local({ name: '设计服务', codes: [], fulfillment: 'manual', capacity: 6 }))
  const original = (await s.dash()).products
  const stale = change(original, 'hidden')
  await s.admin('products/bulk', change([original[0]], 'range'))
  await error(s.request('/api/admin/products/bulk', stale, 'admin'), 409, 'conflict')
  const current = (await s.dash()).products
  assert.deepEqual(current.map((p) => p.stockDisplay ?? 'exact'), ['range', 'exact'])
  await s.admin('products/bulk', change(current, 'hidden'))
  const after = (await s.dash()).products
  assert(after.every((p) => p.stockDisplay === 'hidden'))
  assert.deepEqual(after.map((p) => p.stock), original.map((p) => p.stock))
})
