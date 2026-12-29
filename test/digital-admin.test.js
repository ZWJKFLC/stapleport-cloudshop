import assert from 'node:assert/strict'
import test from 'node:test'
import { Element } from './basket-browser-fixture.js'
import { bulkPayload } from '../public/admin/bulk.js'
import { apiHasQuestions, deliveryNotice } from '../public/admin/digital.js'
import { filesPage } from '../public/admin/digital-files.js'
import { inventoryTarget, stockState } from '../public/admin/launch.js'
import { inventorySummary } from '../public/admin/overview.js'
import { hasInventory, isManual, loadProductForEdit, productPayload } from '../public/admin/product-editor.js'
import { filterProducts, productsPage } from '../public/admin/products.js'

const id = 'p_' + 'a'.repeat(32)
const fileId = 'f_' + '5'.repeat(32)
const file = { id: fileId, name: '课程.zip', ready: true, size: 4, removable: false }
const data = {
  files: [file, { ...file, name: '草稿.zip', id: 'f_' + '7'.repeat(32), ready: false, removable: true }],
  usedBytes: 8, limitBytes: 20, maxBytes: 10, partSize: 4,
}
const current = {
  id, name: '教学资料', version: 3, source: 'local', price: '3.8',
  active: true, stock: null, held: 1, sold: 2, maxQuantity: 1,
}
const apiProduct = { ...current, fulfillment: 'api', apiSku: 'VIP.yearly:0-b', apiAvailable: true }
const contentProduct = { ...current, fulfillment: 'content', fileId }
const defaults = {
  name: '教学资料', price: '3.8', active: true, rank: '0', category: '', description: '公开', stockDisplay: 'exact',
  group: '', variant: '', seoTitle: '', seoDescription: '', instructions: '', fileId, content: '付费内容',
  apiSku: apiProduct.apiSku, prompt: '请填写会员 ID', wholesale: '2.0', codes: 'CARD', capacity: '6', maxQuantity: '9',
}
function payload(fulfillment, patch = {}, item) {
  const values = { ...defaults, fulfillment, ...patch }
  const namedItem = (key) => ({ value: values[key], checked: values[key] === true })
  return productPayload({ elements: { namedItem } }, item)
}

test('digital products send one unit and only the current delivery fields, with immutable saved types', () => {
  const file = payload('file')
  const content = payload('content')
  const api = payload('api')
  for (const product of [file, content, api]) {
    assert.equal(product.maxQuantity, 1)
    assert.deepEqual(product.codes, [])
    for (const key of ['wholesale', 'capacity', 'expectedStock']) assert.equal(key in product, false)
  }
  for (const product of [file, content]) {
    assert.equal(product.fileId, fileId)
    for (const key of ['prompt', 'fields', 'apiSku']) assert.equal(key in product, false)
  }
  assert.equal('content' in file, false)
  assert.equal(content.content, defaults.content)
  assert.equal(payload('content', { fileId: '' }).fileId, null)
  assert.equal('fileId' in api, false)
  assert.equal('content' in api, false)
  assert.equal(api.apiSku, apiProduct.apiSku)
  assert.equal(api.prompt, defaults.prompt)
  assert.equal(payload('manual', {}, apiProduct).fulfillment, 'api')
  assert.equal(payload('api', {}, { ...current, fulfillment: 'file' }).fulfillment, 'file')
  for (const old of [{ ...current, fulfillment: 'file' }, apiProduct, contentProduct]) {
    assert.equal(hasInventory(old), false)
    assert.equal(isManual(old), false)
    assert.equal(inventoryTarget(old), '#products/' + id)
  }
})

test('attachments, plain text and service codes are validated independently', () => {
  for (const value of [undefined, null, '', 'f_5', 'F_' + '1'.repeat(32)]) {
    assert.throws(() => payload('file', { fileId: value }), { code: 'file_unavailable' })
    if (value !== '') assert.throws(() => payload('content', { fileId: value }), { code: 'file_unavailable' })
  }
  for (const content of ['', ' \n\t', 'a\x00', '\u202eA', '\udfff', 'a'.repeat(20001)])
    assert.throws(() => payload('content', { content }), { code: 'invalid_content' })
  assert.equal(payload('content', { content: 'a'.repeat(20000) }).content.length, 20000)
  assert.equal(payload('content', { content: '<b>plain</b>' }).content, '<b>plain</b>')
  for (const apiSku of ['', '中文', '#sku', '_vip', 'two words', 'a'.repeat(81), 'vip/annual'])
    assert.throws(() => payload('api', { apiSku }), { code: 'invalid_api_sku' })
  assert.equal(payload('api', { apiSku: 'A' + '_'.repeat(79) }).apiSku.length, 80)
})

test('the private body is fetched on edit only and cannot be erased by a missing or stale response', async (t) => {
  const item = Object.freeze({ ...contentProduct })
  const response = { version: 3, instructions: '', content: '第一行\r\n第二行' }
  let result = response
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(result))
  assert.equal(await loadProductForEdit(apiProduct), apiProduct)
  assert.equal(request.mock.callCount(), 0)
  assert.throws(() => payload('content', {}, item), { code: 'conflict' })
  const editing = await loadProductForEdit(item)
  const [route, options] = request.mock.calls[0].arguments
  assert.equal(route, '/api/admin/products/' + id + '/instructions')
  assert.equal(options.method, 'GET')
  assert.equal(options.cache, 'no-store')
  assert.equal('content' in item, false)
  const changed = payload('auto', { content: '第一行\n第二行', fileId: '' }, editing)
  assert.equal('content' in changed, false)
  assert.equal('instructions' in changed, false)
  assert.equal(changed.fileId, null)
  assert.equal(changed.version, 3)
  assert.equal(payload('file', { content: '新正文' }, editing).content, '新正文')
  for (const content of [undefined, null, '', ' ', 'a'.repeat(20001)]) {
    result = { ...response, content }
    await assert.rejects(loadProductForEdit(item), { code: 'unavailable' })
  }
  result = { ...response, version: 4 }
  await assert.rejects(loadProductForEdit(item), { code: 'conflict' })
})

test('product filters, batch publishing, listing availability and English eligibility use digital modes', () => {
  const blocked = { ...apiProduct, apiAvailable: false }
  const products = [current, { ...current, fulfillment: 'manual' }, contentProduct, blocked]
  for (const [i, source] of ['automatic', 'manual', 'content', 'api'].entries())
    assert.deepEqual(filterProducts(products, { source }), [products[i]])
  assert.deepEqual(filterProducts(products, { query: 'vip.Yearly:' }), [blocked])
  assert.deepEqual(filterProducts(products, { query: fileId }), [contentProduct])
  assert.deepEqual(filterProducts(products, { stockStatus: 'empty' }), [blocked])
  assert.equal(stockState(blocked), 'blocked')
  assert.equal(stockState(contentProduct), 'available')
  assert.deepEqual(inventorySummary(products), { available: 3, total: 4, scarce: [blocked] })
  assert.equal(apiHasQuestions(apiProduct), false)
  assert.equal(apiHasQuestions({ ...apiProduct, fields: [{ label: 'ID' }] }), true)
  assert.equal(apiHasQuestions({ ...apiProduct, prompt: 'ID' }), true)
  const publish = { action: 'publish', deliveryApiReady: true }
  assert.throws(() => bulkPayload([{ ...blocked, active: false }], publish), /确认交付接口/)
  assert.throws(() => bulkPayload([{ ...apiProduct, active: false }], { ...publish, deliveryApiReady: false }), /确认交付接口/)
  assert.deepEqual(bulkPayload([{ ...apiProduct, active: false }], publish), { action: 'publish', items: [{ id, version: 3 }] })
  assert.deepEqual(bulkPayload([blocked], { action: 'unpublish' }), { action: 'unpublish', items: [{ id, version: 3 }] })
})

class Control extends Element {
  isConnected = true
  dataset = {}
  elements = { namedItem: (key) => this.nodes.find((node) => node.attrs.name === key) }
  classList = { add() {}, remove() {} }
  get selectedOptions() { return [{ defaultSelected: true }] }
  get tagName() { return this.tag.toUpperCase() }
  getAttribute(key) { return this.attrs[key] }
  removeAttribute(key) { delete this.attrs[key] }
  setCustomValidity(message) { this.validationMessage = message }
  querySelectorAll(selector) {
    const match = /^(\w*)\[(\w+)=(\w+)\]$/.exec(selector)
    if (!match) return super.querySelectorAll(selector)
    return this.nodes.filter((node) => (!match[1] || node.tag === match[1]) && node.attrs[match[2]] === match[3])
  }
  scrollIntoView() {}
  showModal() { document.dialog = this }
  close(value) { this.returnValue = value; this.events.close() }
  remove() { this.isConnected = false }
}

function browser(t) {
  globalThis.Node = Control
  globalThis.document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
    body: new Control('body'),
  }
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
  })
}

const tick = () => new Promise((resolve) => setImmediate(resolve))
const button = (view, text) => view.querySelectorAll('button').find((node) => node.textContent === text)
const change = (field, value) => {
  field.value = value
  field.events.change?.({ target: field })
}

test('API setup never requests a secret, blocks new listings and allows an existing SKU to be taken offline', async (t) => {
  browser(t)
  const item = { ...apiProduct, apiAvailable: false }
  const ctx = { data: { products: [item], deliveryApiReady: false } }
  const fresh = productsPage(ctx, 'new').querySelector('form')
  change(fresh.elements.namedItem('fulfillment'), 'api')
  assert.equal(fresh.querySelector('[type=submit]').disabled, true)
  assert.ok(fresh.textContent.includes('SHOP_FULFILLMENT_SECRET'))
  assert.ok(fresh.querySelectorAll('input').every((input) => !/secret|url/i.test(input.attrs.name)))
  const editor = (await productsPage(ctx, item.id)).querySelector('form')
  const active = editor.elements.namedItem('active')
  const code = editor.elements.namedItem('apiSku')
  assert.equal(editor.elements.namedItem('fulfillment'), undefined)
  assert.equal('readonly' in code.attrs, true)
  active.checked = true
  active.events.change()
  assert.equal(editor.querySelector('[type=submit]').disabled, true)
  active.checked = false
  active.events.change()
  assert.equal(editor.querySelector('[type=submit]').disabled, false)
  code.value = 'different'
  active.events.change()
  assert.equal(editor.querySelector('[type=submit]').disabled, true)
  assert.match(deliveryNotice(item, apiProduct).textContent, /原接口/)
  assert.equal(deliveryNotice(item, { ...apiProduct, active: false }), '')
})

test('separate file and content drafts retain their selections, reject unfinished files and block a failed replacement', async (t) => {
  browser(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(data))
  const form = productsPage({ data: { products: [] } }, 'new').querySelector('form')
  const field = form.elements.namedItem
  const submit = form.querySelector('[type=submit]')
  assert.equal(fetch.mock.callCount(), 0)
  change(field('fulfillment'), 'file')
  await tick()
  assert.equal(submit.disabled, true)
  assert.doesNotMatch(field('fileId').textContent, /草稿/)
  change(field('fileId'), fileId)
  assert.equal(submit.disabled, false)
  field('deliveryFile').files = [new File([], '空文件')]
  field('deliveryFile').events.change()
  assert.equal(submit.disabled, true)
  button(form, '保留原选择').events.click()
  assert.equal(submit.disabled, false)
  change(field('fulfillment'), 'content')
  await tick()
  assert.equal(field('fileId').value, '')
  assert.equal(submit.disabled, false)
  field('content').value = '未保存正文'
  change(field('fulfillment'), 'file')
  assert.equal(field('fileId').value, fileId)
  assert.equal(field('content'), undefined)
  change(field('fulfillment'), 'content')
  assert.equal(field('content').value, '未保存正文')
  assert.equal(deliveryNotice(contentProduct, { fileId, content: 'PRIVATE' }).textContent.includes('PRIVATE'), false)
})

test('deletion only appears for unused files, requires a fresh explicit confirmation and reloads the list', async (t) => {
  browser(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    calls.push([path, opts.method, opts.body])
    if (opts.method === 'POST') return Response.json({ ok: true })
    return Response.json(calls.length === 1 ? data : { ...data, files: [file], usedBytes: 4 })
  })
  const page = filesPage({})
  await tick()
  assert.equal(page.querySelectorAll('button').filter((node) => node.textContent === '删除').length, 1)
  const remove = button(page, '删除')
  const first = remove.events.click()
  assert.match(document.dialog.textContent, /草稿\.zip/)
  assert.equal(document.activeElement.textContent, '取消')
  button(document.dialog, '取消').events.click()
  await first
  assert.equal(calls.length, 1)
  const second = remove.events.click()
  button(document.dialog, '确认删除文件').events.click()
  await second
  assert.deepEqual(calls.slice(1), [
    ['/api/admin/files/' + data.files[1].id + '/remove', 'POST', '{}'],
    ['/api/admin/files', 'GET', undefined],
  ])
  assert.equal(button(page, '删除'), undefined)
})

test('a failed list refresh cannot clear an existing attachment, and an unavailable file requires explicit replacement or removal', async (t) => {
  browser(t)
  let files = data
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/instructions')) return Response.json({ version: 3, instructions: '', content: '旧正文' })
    if (!files) throw new Error('offline')
    return Response.json(files)
  })
  const page = await productsPage({ data: { products: [contentProduct] } }, id)
  await tick()
  const form = page.querySelector('form')
  const select = form.elements.namedItem('fileId')
  const submit = form.querySelector('[type=submit]')
  const refresh = button(form, '刷新列表')
  assert.equal(select.value, fileId)
  assert.equal(submit.disabled, false)
  files = null
  await refresh.events.click()
  assert.equal(select.value, fileId)
  assert.equal(select.disabled, true)
  assert.equal(submit.disabled, true)
  files = { ...data, files: [] }
  await refresh.events.click()
  assert.equal(select.value, fileId)
  assert.equal(select.disabled, false)
  assert.equal(submit.disabled, true)
  change(select, '')
  assert.equal(submit.disabled, false)
})
