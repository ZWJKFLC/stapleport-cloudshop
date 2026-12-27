import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { redirectsPage } from '../public/admin/redirects.js'
import { Element } from './basket-browser-fixture.js'

const origin = 'https://books.example:8443'
const product = (n, active = true) => ({ id: 'p_' + String(n).padStart(32, '0'), name: '图册 ' + n, active })
const first = { ...product(1), name: '<电子书>', variant: '中文版' }
const second = product(2)
const inactive = product(3, false)
const rule = { path: '/products/手册.A1', productId: first.id, enabled: true, version: 5 }

class Control extends Element {
  isConnected = true
  checked = false
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  get tagName() {
    return this.tag.toUpperCase()
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  setAttribute(name, value) {
    super.setAttribute(name, value)
    if (name === 'checked') this.checked = true
  }
  querySelector(selector) {
    const attr = selector.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.attrs[attr[1]] === attr[2])
    return super.querySelector(selector)
  }
  button(name) {
    return this.querySelectorAll('button').find((node) => node.textContent === name)
  }
  click(name) {
    this.button(name).events.click()
  }
  scrollIntoView() {}
  async save() {
    this.submit()
    await setImmediate()
    assert(!this.querySelector('form').attrs['aria-busy'])
  }
}

function browser(t) {
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ Node: Control, document, location: { origin } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
  }
  const calls = []
  const saved = []
  const state = { rules: [rule], products: [first, second, inactive] }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/admin/redirects')
    assert.equal(options.mode, 'same-origin')
    if (options.method === 'GET') return Response.json({ rules: state.rules })
    assert.equal(options.method, 'POST')
    const body = JSON.parse(options.body)
    calls.push(body)
    return state.response || Response.json({ ok: true, version: body.version + 1 })
  })
  const draw = (extra = {}) => redirectsPage({
    data: { products: state.products }, sync: (...args) => saved.push(args), ...extra,
  })
  return { calls, state, saved, draw }
}

function choose(view, product) {
  const select = view.elements.namedItem('productId')
  select.value = product.id
  select.events.change()
}

test('public previews show full local URLs only for reachable pages and never render product HTML', async (t) => {
  const { draw, state } = browser(t)
  state.rules.push(
    { ...rule, path: '/buy/82', enabled: false },
    { ...rule, path: '/buy/83', productId: inactive.id },
  )
  const view = await draw()
  const [live, disabled, waiting] = view.querySelectorAll('article')
  assert.match(live.textContent, /跳转中 · 301.*<电子书> · 中文版/)
  assert(live.textContent.includes(origin + rule.path))
  assert(live.textContent.includes(origin + '/p/' + first.id))
  assert(!live.querySelector('电子书'))
  assert.deepEqual(live.querySelectorAll('a').map((item) => item.attrs.href), [rule.path, '/p/' + first.id])
  assert(live.querySelectorAll('a').every((a) => a.attrs.rel === 'noopener noreferrer'))
  assert.match(disabled.textContent, /已停用 · 404/)
  assert.deepEqual(disabled.querySelectorAll('a').map((item) => item.attrs.href), ['/p/' + first.id])
  assert.match(waiting.textContent, /等待上架 · 404.*未上架/)
  assert.deepEqual(waiting.querySelectorAll('a').map((item) => item.attrs.href), ['#products/' + inactive.id])
  assert(view.textContent.includes('旧域名指向本店'))
  assert(view.textContent.includes('查单和付款链接不能迁移'))
})

test('creation requires an explicit product, rejects URLs and duplicate paths and sends one decoded path', async (t) => {
  const { draw, calls, saved } = browser(t)
  const view = await draw()
  view.click('新增链接')
  const path = view.elements.namedItem('path')
  path.input('/buy/123')
  await view.save()
  assert.match(view.textContent, /请选择可用的目标商品/)
  choose(view, second)
  for (const value of [
    'https://books.example/buy/1', '//other.example/buy/1', '/buy/01', '/buy/1?ref=x', '/buy/2#x',
    '/orders', '/products/a%252Fb', '/products/%E6%89%8B%E5%86%8C.A1',
  ]) {
    path.input(value)
    await view.save()
    assert(view.querySelector('[role=alert]').textContent)
  }
  assert.equal(calls.length, 0)
  path.input('/products/%E4%B9%A6.A2')
  assert(view.textContent.includes(origin + '/products/书.A2'))
  assert(view.textContent.includes(origin + '/p/' + second.id))
  await view.save()
  assert.deepEqual(calls, [{ path: '/products/书.A2', productId: second.id, enabled: true, version: 0 }])
  assert.equal(saved[0][0], 'discovery/redirects')
  assert.equal(saved[0][2].redirectPath, '/products/书.A2')
})

test('editing preserves the original path and version, and disabled targets cannot be enabled', async (t) => {
  const { draw, calls, state } = browser(t)
  const view = await draw()
  view.click('编辑')
  const path = view.elements.namedItem('path')
  assert.equal(path.attrs.readonly, '')
  path.value = '/buy/99'
  choose(view, second)
  await view.save()
  assert.deepEqual(calls[0], { ...rule, productId: second.id })
  view.click('取消')
  view.click('停用')
  assert.equal(calls.length, 1)
  await view.save()
  assert.deepEqual(calls[1], { ...rule, enabled: false })
  state.rules = [{ ...rule, enabled: false, version: 6 }]
  const paused = await draw()
  paused.click('恢复')
  await paused.save()
  assert.deepEqual(calls[2], { ...rule, enabled: true, version: 6 })
  const next = await draw()
  next.click('新增链接')
  next.elements.namedItem('path').input('/buy/567')
  choose(next, inactive)
  assert.equal(next.elements.namedItem('enabled').disabled, true)
  assert.match(next.textContent, /只能保存为停用/)
  await next.save()
  assert.deepEqual(calls[3], { path: '/buy/567', productId: inactive.id, enabled: false, version: 0 })
})

test('all 400 saved links including disabled ones are searchable and remain editable at capacity', async (t) => {
  const { draw, state } = browser(t)
  state.rules = Array.from({ length: 400 }, (_, i) => ({
    ...rule, enabled: false, path: '/buy/' + (i + 1), productId: i === 399 ? second.id : first.id,
  }))
  const view = await draw({ receipt: { redirectPath: '/buy/400' } })
  assert(!view.button('新增链接'))
  assert.equal(view.querySelectorAll('article').length, 10)
  assert.match(view.textContent, /391–400 \/ 400 条/)
  view.click('上一页')
  assert.match(view.textContent, /381–390 \/ 400 条/)
  const search = view.querySelector('input')
  search.input('图册 2')
  assert.equal(view.querySelectorAll('article').length, 1)
  assert(view.textContent.includes(origin + '/buy/400'))
  search.input('/buy/315')
  assert.equal(view.querySelectorAll('article').length, 1)
  view.click('编辑')
  assert.equal(view.elements.namedItem('path').value, '/buy/315')
  view.click('取消')
  search.input('不存在的商品')
  view.click('清除搜索')
  assert.match(view.textContent, /1–10 \/ 400 条/)
})

test('conflict keeps the editor open, demo is read only and unexpected paths never become links', async (t) => {
  const { draw, state, saved } = browser(t)
  state.response = Response.json({ error: 'conflict' }, { status: 409 })
  const view = await draw()
  view.click('停用')
  await view.save()
  assert.match(view.querySelector('[role=alert]').textContent, /请刷新后重新核对/)
  assert.equal(saved.length, 0)
  const demo = await draw({ demo: true })
  for (const name of ['新增链接', '停用', '编辑']) assert(!demo.button(name))
  state.rules = [{ ...rule, path: '//other.example/buy/1' }]
  await assert.rejects(draw(), { code: 'unavailable' })
})
