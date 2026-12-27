import assert from 'node:assert/strict'
import test from 'node:test'
import { productsPage } from '../public/admin/products.js'
import { Element } from './basket-browser-fixture.js'
import { merchant, proof, purchase, store } from './shop-fixture.js'

class Control extends Element {
  dataset = {}
  isConnected = true
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  classList = {
    add: (name) => { this.attrs.class = (this.attrs.class || '') + ' ' + name },
    remove() {},
  }
  get tagName() { return this.tag.toUpperCase() }
  get value() { return this._value }
  set value(value) { this._value = String(value) }
  get selectedOptions() { return [{ defaultSelected: true }] }
  getAttribute(key) { return this.attrs[key] }
  querySelector(selector) {
    const match = /^\[(name|role|type)=(\w+)\]$/.exec(selector)
    return match ? this.nodes.find((node) => node.attrs[match[1]] === match[2]) : super.querySelector(selector)
  }
  setCustomValidity(message) { this.validationMessage = message }
  scrollIntoView() {}
  select() {}
}

async function shopEditor(t) {
  const shop = await store(t)
  await shop.open(merchant())
  const copied = []
  globalThis.Node = Control
  globalThis.document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  globalThis.location = new URL(shop.origin + '/admin?token=PRIVATE-TOKEN#products/new')
  navigator.clipboard = { writeText: (text) => copied.push(text) }
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
    delete globalThis.location
    delete navigator.clipboard
  })
  t.mock.method(globalThis, 'fetch', (path, options) =>
    shop.request(path, options.body && JSON.parse(options.body), 'admin'))
  async function create({ codes = '', capacity, active = true } = {}) {
    const sync = t.mock.fn()
    const form = productsPage({ data: await shop.dash(), sync }, 'new').querySelector('form')
    const field = form.elements.namedItem
    field('name').value = '商品'
    field('price').value = '5.25'
    field('instructions').value = 'PRIVATE-GUIDE'
    field('active').checked = active
    if (capacity === undefined) field('codes').value = codes
    else {
      const target = field('fulfillment')
      target.value = 'manual'
      target.events.change({ target })
      field('capacity').value = capacity
    }
    const done = Promise.withResolvers()
    form.removeAttribute = (name) => {
      delete form.attrs[name]
      if (name === 'aria-busy') done.resolve()
    }
    form.submit()
    await done.promise
    assert.equal(form.querySelector('[role=alert]').textContent, '')
    assert.equal(sync.mock.callCount(), 1)
    const [path, notice, receipt] = sync.mock.calls[0].arguments
    assert.equal(path, 'products')
    if (capacity === undefined) assert.equal(field('codes').value, '')
    if (!active) {
      assert.match(notice, /商品已保存/)
      assert.equal(receipt, undefined)
      return
    }
    assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE-/)
    const render = async (data = null) => {
      const page = productsPage({ data: data ?? await shop.dash(), receipt, params: new URLSearchParams() })
      const panel = page.querySelector('.receipt-panel')
      assert.doesNotMatch(JSON.stringify(panel), /PRIVATE-/)
      return panel
    }
    return { id: receipt.id, render }
  }
  return { shop, create, copied }
}

function unavailable(panel, path) {
  assert.doesNotMatch(panel.textContent, /已上架|商品直链|查看商品|复制/)
  assert.equal(panel.field('share-link'), undefined)
  assert.deepEqual(panel.querySelectorAll('a').map((link) => link.attrs.href), [path])
}

test('empty and duplicate-only automatic listings lead to their own stock form, even with another item for sale', async (t) => {
  const { create } = await shopEditor(t)
  const empty = await create()
  unavailable(await empty.render(), '#products/' + empty.id + '/stock')
  const stocked = await create({ codes: 'PRIVATE-CODE' })
  const live = await stocked.render()
  assert.match(live.textContent, /新增 1 条库存.*商品直链.*继续补货/)
  assert.equal(live.field('share-link').value, location.origin + '/p/' + stocked.id)
  const duplicate = await create({ codes: 'PRIVATE-CODE' })
  const panel = await duplicate.render()
  assert.match(panel.textContent, /新增 0 条库存，跳过重复 1 条.*导入卡密/)
  unavailable(panel, '#products/' + duplicate.id + '/stock')
})

test('manual listings share only the public product URL with positive or unlimited capacity', async (t) => {
  const { create, copied } = await shopEditor(t)
  for (const capacity of ['', '2']) {
    const { id, render } = await create({ capacity })
    const panel = await render()
    assert.doesNotMatch(panel.textContent, /卡密|补货/)
    const preview = panel.querySelector('a')
    assert.equal(preview.attrs.href, '/p/' + id)
    assert.equal(preview.attrs.rel, 'noopener noreferrer')
    await panel.querySelectorAll('button').find((button) => button.textContent === '复制').events.click()
    assert.equal(copied.at(-1), location.origin + preview.attrs.href)
  }
  const full = await create({ capacity: '0' })
  const panel = await full.render()
  assert.match(panel.textContent, /调整接单量/)
  unavailable(panel, '#products/' + full.id)
  await create({ capacity: '1', active: false })
})

test('the refreshed dashboard determines whether the new item can be shared', async (t) => {
  const { shop, create } = await shopEditor(t)
  const { id, render } = await create({ codes: 'PRIVATE-CODE' })
  const data = await shop.dash()
  unavailable(await render({ ...data, shop: merchant({ open: false }) }), '#settings')
  unavailable(await render({ ...data, products: [{ ...data.products[0], active: false }] }), '#products/' + id)
  await shop.order(proof(), purchase(id))
  unavailable(await render(), '#products/' + id + '/stock')
})
