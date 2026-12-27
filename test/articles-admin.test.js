import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout } from 'node:timers/promises'
import { articlesPage } from '../public/admin/articles.js'
import { local, merchant, store } from './shop-fixture.js'

class Element extends EventTarget {
  attrs = new Map()
  children = []
  elements = { namedItem: (name) => this.nodes.find((n) => n.getAttribute('name') === name) }
  classList = { add() {}, remove() {} }
  value = ''
  checked = false
  isConnected = true

  constructor(tag) {
    super()
    this.tagName = tag.toUpperCase()
  }
  setAttribute(key, value) {
    this.attrs.set(key, String(value))
    if (key === 'checked') this.checked = true
  }
  getAttribute(key) {
    return this.attrs.get(key)
  }
  removeAttribute(key) {
    this.attrs.delete(key)
  }
  get nodes() {
    return [this, ...this.children.flatMap((child) => child.nodes || [])]
  }
  querySelector(key) {
    const attr = key.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.getAttribute(attr[1]) === attr[2])
    return this.nodes.find((node) => node.tagName === key.toUpperCase())
  }
  append(...items) {
    this.children.push(...items)
  }
  replaceChildren(...items) {
    this.children = items
  }
  get textContent() {
    return this.children.map((child) => child.textContent ?? child).join('')
  }
  set textContent(text) {
    this.replaceChildren(text)
  }
  focus() {}
  scrollIntoView() {}
}

async function submit(editor) {
  editor.dispatchEvent(new Event('submit', { cancelable: true }))
  for (let i = 0; i < 200 && editor.getAttribute('aria-busy'); i++) await setTimeout(5)
  assert(!editor.getAttribute('aria-busy'))
}

test('article editor previews only text, saves drafts and supports publishing and withdrawal', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const calls = []
  const sync = (...args) => calls.push(args)
  const ctx = { data: await s.dash(), params: new URLSearchParams(), sync }
  globalThis.Node = Element
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelector: () => null,
  }
  t.after(() => {
    delete globalThis.document
    delete globalThis.Node
  })
  t.mock.method(globalThis, 'fetch', (path, opts) => {
    assert(path.startsWith('/api/admin/articles'))
    return s.request(path, opts.body && JSON.parse(opts.body), 'admin')
  })
  const listing = await articlesPage(ctx)
  assert.match(listing.textContent, /还没有文章/)
  assert(listing.nodes.some((node) => node.getAttribute('href') === '#articles?new=1'))
  ctx.params.set('new', '1')
  const view = await articlesPage(ctx)
  const form = view.querySelector('form')
  const field = form.elements.namedItem
  assert.equal(field('published').checked, false)
  field('kind').value = 'guide'
  field('title').value = '激活指南'
  field('slug').value = 'activation-help'
  field('productId').value = id
  field('body').value = '<img src=x>'
  form.dispatchEvent(new Event('input'))
  assert.match(view.querySelector('details').textContent, /<img src=x>/)
  assert(!view.querySelector('img'))
  await submit(form)
  assert.match(form.querySelector('[role=alert]').textContent, /请使用纯文本/)
  assert.deepEqual(calls, [])
  field('body').value = '打开应用设置。\n选择激活。'
  await submit(form)
  assert.deepEqual(calls.pop(), ['articles', '已保存为草稿'])
  ctx.params.delete('new')
  assert.equal((await s.request('/help/activation-help')).status, 404)
  for (const publish of [true, false]) {
    const editor = (await articlesPage(ctx, 'activation-help')).querySelector('form')
    assert.equal(editor.elements.namedItem('slug').getAttribute('readonly'), '')
    assert.equal(editor.elements.namedItem('productId').value, id)
    const checkbox = editor.elements.namedItem('published')
    assert.equal(checkbox.checked, !publish)
    checkbox.checked = publish
    checkbox.dispatchEvent(new Event('change'))
    assert.equal(editor.querySelector('[type=submit]').textContent, publish ? '发布文章' : '撤回并保存草稿')
    await submit(editor)
    assert.deepEqual(calls.pop(), ['articles', publish ? '已发布' : '已保存为草稿'])
    const updated = await articlesPage(ctx)
    assert.equal(updated.nodes.some((n) => n.getAttribute('href') === '/help/activation-help'), publish)
    assert.equal((await s.request('/help/activation-help')).status, publish ? 200 : 404)
  }
  await assert.rejects(articlesPage(ctx, '../invalid'), { code: 'not_found' })
})
