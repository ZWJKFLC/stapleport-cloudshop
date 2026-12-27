import test from 'node:test'
import assert from 'node:assert/strict'
import { onUnauthorized } from '../public/admin/api.js'
import { englishPage } from '../public/admin/english.js'
import { discoveryPage } from '../public/admin/discovery.js'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  get tagName() { return this.tag.toUpperCase() }
  getAttribute(name) { return this.attrs[name] }
  removeAttribute(name) {
    delete this.attrs[name]
    if (name === 'aria-busy') this.idle?.()
  }
  scrollIntoView() {}
  querySelector(selector) {
    const attr = selector.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.attrs[attr[1]] === attr[2])
    return super.querySelector(selector)
  }
  named(name) { return this.nodes.find((node) => node.attrs.name === name) }
  action(name) { return this.nodes.find((node) => node.attrs['data-action'] === name) }
  link(path) { return this.querySelectorAll('a').find((node) => node.attrs.href === path) }
  choose(value) {
    const select = this.querySelector('select')
    select.value = value
    select.events.change()
  }
  click(text) {
    return this.querySelectorAll('button').find((node) => node.textContent === text).events.click()
  }
  async save(action) {
    assert(!this.action(action).disabled)
    const target = this.field('english-editor')
    const done = new Promise((resolve) => { target.idle = resolve })
    if (action === 'publish') this.submit()
    else await this.action(action).events.click()
    await done
    assert(!target.attrs['aria-busy'])
  }
}

async function browser(t, product) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local(product) }))
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  const window = Object.assign(new EventTarget(), { scrollTo() {} })
  for (const [key, value] of Object.entries({ Node: Control, document, window, location: { origin: s.origin } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
  }
  const requests = []
  const saved = []
  const state = {}
  t.mock.method(globalThis, 'fetch', (path, options) => {
    assert.equal(options.mode, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.credentials, 'same-origin')
    const body = options.body && JSON.parse(options.body)
    requests.push({ path, body })
    return state.response || s.request(path, body, 'admin')
  })
  const draw = async (target, extra) => englishPage({
    data: await s.dash(), params: new URLSearchParams(target ? { target } : {}),
    sync: (...args) => saved.push(args), invalidate: () => { state.invalidated = true }, ...extra,
  })
  return { s, id, state, requests, saved, draw }
}

test('draft, publication and deactivation share one SKU and send only the versioned public translation', async (t) => {
  const { s, id, requests, saved, draw } = await browser(t, {
    group: '图书', variant: '电子版', description: '适合初学者', seoTitle: '中文搜索标题', instructions: 'PRIVATE',
  })
  const original = (await s.dash()).products[0]
  const view = await draw(id)
  assert.equal(view.field('english-status').textContent, '未翻译')
  assert.match(view.textContent, /图书.*电子版.*适合初学者.*中文搜索标题/s)
  assert.doesNotMatch(view.textContent, /PRIVATE|SEA-LICENSE/)
  const words = {
    name: 'Sketch <book>', description: 'Practice drawing.\nDigital edition.', variant: 'E-book',
    category: 'Art', seoTitle: 'Drawing 101', seoDescription: 'A guide for beginners.',
  }
  for (const [name, value] of Object.entries(words)) view.named(name).input(' ' + value + ' ')
  assert.equal(view.querySelectorAll('textarea').length, 1)
  assert.equal(view.querySelector('textarea'), view.named('description'))
  for (const target of [view.named('seoTitle'), view.named('description'), view.action('publish')]) {
    let prevented = false
    view.field('english-editor').events.keydown({ key: 'Enter', target, preventDefault() { prevented = true } })
    assert.equal(prevented, target.tagName === 'INPUT')
  }
  assert.match(view.field('english-preview').textContent, /Sketch <book> · E-book.*Drawing 101.*guide for beginners/s)
  assert(!view.querySelector('book'))
  assert(!view.link('/en/p/' + id))
  await view.save('draft')
  assert.deepEqual(requests.at(-1), {
    path: '/api/admin/english', body: { id, version: 0, productVersion: original.version, enabled: false, ...words },
  })
  assert.equal(saved[0][0], null)
  const draft = await draw(id)
  assert.equal(draft.field('english-status').textContent, '未启用')
  assert(draft.action('draft').disabled)
  for (const [name, value] of Object.entries(words)) assert.equal(draft.named(name).value, value)
  await draft.save('publish')
  assert.equal(requests.at(-1).body.version, 1)
  assert(requests.at(-1).body.productVersion > original.version)
  const live = await draw(id)
  assert.equal(live.field('english-status').textContent, '已公开')
  assert(live.action('publish').disabled)
  assert.equal(live.link('/en/p/' + id).attrs.rel, 'noopener noreferrer')
  const directory = await draw()
  assert(directory.link('/en/'))
  directory.querySelector('input').input('ＤＲＡＷＩＮＧ 101')
  assert(directory.link('#discovery/english?target=' + id))
  await live.save('disable')
  assert.equal(requests.at(-1).body.enabled, false)
  assert.equal(requests.at(-1).body.version, 2)
  assert.equal(saved.length, 3)
  assert(!(await draw(id)).link('/en/p/' + id))
  assert(!(await draw()).link('/en/'))
})

test('validation handles required variants, empty values, unsafe characters and every field limit', async (t) => {
  const { draw, id, requests } = await browser(t, { group: '图书', variant: '电子版' })
  const view = await draw(id)
  view.named('name').input('Book')
  view.named('description').input('Description')
  assert(view.action('publish').disabled)
  view.named('variant').input('Digital')
  assert(!view.action('publish').disabled)
  for (const [key, max] of Object.entries({ name: 80, description: 800, variant: 32, category: 32, seoTitle: 80, seoDescription: 180 })) {
    const input = view.named(key)
    assert.equal(input.attrs.maxlength, String(max))
    input.input('a'.repeat(max))
    assert(!view.action('publish').disabled)
    input.input('a'.repeat(max + 1))
    assert(view.action('publish').disabled)
    assert(view.action('draft').disabled)
    input.input('a')
  }
  for (const [key, invalid] of [['variant', '  '], ['name', ' \t '], ['description', '说明123'],
    ['description', 'English\u202e'], ['seoDescription', 'one\ntwo'], ['category', 'a\u0000b']]) {
    view.named(key).input(invalid)
    assert(view.action('draft').disabled)
    await view.action('draft').events.click()
    assert(view.querySelector('[role=alert]').textContent)
    view.named(key).input('ok')
  }
  assert.equal(requests.length, 1)
})

test('disabled products wait for listing and an edited source requires renewed approval even for unchanged text', async (t) => {
  const { draw, s, id, requests } = await browser(t)
  const change = (data) => s.admin('product', local({ id, codes: [], ...data }))
  await change({ active: false })
  const first = await draw(id)
  assert(!first.named('variant'))
  first.named('name').input('Guide')
  first.named('description').input('Digital guide')
  assert.match(first.field('english-preview').textContent, /Guide · 海盐数字商铺/)
  await first.save('publish')
  assert.equal(requests.at(-1).body.variant, '')
  const waiting = await draw(id)
  assert.equal(waiting.field('english-status').textContent, '待上架')
  assert(!waiting.link('/en/p/' + id))
  await change({ active: true })
  assert((await draw(id)).link('/en/p/' + id))
  await change({ description: '新说明' })
  const review = await draw(id)
  assert.equal(review.field('english-status').textContent, '待复核')
  assert.match(review.textContent, /新说明/)
  assert(!review.link('/en/p/' + id))
  await review.save('publish')
  assert.equal(requests.at(-1).body.version, 2)
  assert((await draw(id)).link('/en/p/' + id))
})

test('directory searches and filters locally, excludes manual goods and never exposes a demo editor', async (t) => {
  const { draw, requests, id, s } = await browser(t)
  const manual = await s.admin('product', local({ name: '人工服务', codes: [], fulfillment: 'manual', capacity: 1 }))
  const data = await s.dash()
  const rows = Array.from({ length: 10 }, (_, n) => ({
    id: 'p_' + String(n).padStart(32, '0'), version: 1, name: '上游商品 ' + n, source: 'peer', active: true,
  }))
  data.products.push(...rows)
  const view = await draw(null, { data })
  assert.doesNotMatch(view.textContent, /人工服务/)
  assert.equal(view.querySelectorAll('article').length, 10)
  view.click('下一页')
  assert.equal(view.querySelectorAll('article').length, 1)
  const search = view.querySelector('input')
  search.input('上游商品 ８')
  assert(view.link('#discovery/english?target=' + rows[8].id))
  view.choose('review')
  assert.match(view.textContent, /没有匹配的商品/)
  view.click('清除筛选')
  assert.equal(search.value, '')
  assert.equal(requests.length, 1)
  assert((await draw(rows[0].id, { data })).field('english-editor'))
  assert(!(await draw(manual.id)).field('english-editor'))
  assert(!(await draw('//other.example')).field('english-editor'))
  const total = requests.length
  assert(!(await draw(id, { demo: true })).field('english-editor'))
  assert.equal(requests.length, total)
})

test('a direct editor link in a demo shell stays read-only even without quick setup', async (t) => {
  const { id, s, requests } = await browser(t)
  s.options.demo = true
  assert.match(await (await s.request('/admin')).text(), /id="app" data-demo="1"/)
  const app = Object.assign(new Control('div'), { dataset: { demo: '1' }, after() {} })
  location.hash = '#discovery/english?target=' + id
  document.querySelector = (selector) => selector === '#app' ? app : null
  const rendered = Promise.withResolvers()
  document.createElement = (tag) => {
    const node = new Control(tag)
    if (tag === 'main') node.replaceChildren = (...children) => {
      node.children = children
      rendered.resolve()
    }
    return node
  }
  t.after(() => onUnauthorized(() => {}))
  await import('../public/admin/app.js?english-demo')
  await rendered.promise
  assert.match(app.textContent, /演示店不开放译文编辑/)
  assert(!app.field('english-editor'))
  assert.deepEqual(requests.map((r) => r.path), ['/api/admin/dashboard'])
})

test('conflicts keep typed text, invalidate the dashboard, and never imply success after an ambiguous response', async (t) => {
  const { draw, s, id, state, saved } = await browser(t)
  const data = await s.dash()
  const view = await draw(id)
  view.named('name').input('Guide')
  view.named('description').input('An unsaved draft.')
  await s.admin('product', local({ id, codes: [], description: '新说明' }))
  await view.save('publish')
  assert(state.invalidated)
  assert.equal(saved.length, 0)
  assert.equal(view.named('description').value, 'An unsaved draft.')
  assert.match(view.querySelector('[role=alert]').textContent, /刷新核对/)
  const fresh = await draw(id)
  fresh.named('name').input('Updated guide')
  fresh.named('description').input('The new guide.')
  state.response = Response.json({ error: 'invalid_translation' }, { status: 400 })
  await fresh.save('draft')
  assert.match(fresh.textContent, /请核对英文名称/)
  state.response = Response.json({ ok: true, version: 9 })
  await fresh.save('publish')
  assert.match(fresh.textContent, /未收到完整结果/)
  assert.equal(saved.length, 0)
  state.response = null
  await fresh.save('publish')
  await assert.rejects(draw(id, { data }), { code: 'conflict' })
})

test('discovery filters both English page types with exact, same-origin view and edit links', async (t) => {
  const { s, id, state } = await browser(t)
  const product = (await s.dash()).products[0]
  await s.admin('english', {
    id, productVersion: product.version, version: 0, enabled: true, name: 'Guide', variant: '', category: '',
    description: 'A useful guide.', seoTitle: 'Guide for beginners', seoDescription: 'Download a guide.',
  })
  const view = await discoveryPage({ params: new URLSearchParams('filter=en_product') })
  assert.match(view.textContent, /1 个英文商品页/)
  assert(view.link('#discovery/english'))
  assert.equal(view.querySelectorAll('article').length, 1)
  const productPage = view.querySelector('article')
  assert.equal(productPage.querySelector('h3').textContent, 'Guide for beginners')
  assert.equal(productPage.querySelector('p').textContent, 'Download a guide.')
  assert.equal(productPage.link('#discovery/english?target=' + id).textContent, '编辑译文')
  assert(productPage.link('/en/p/' + id))
  assert(productPage.link('#media?target=' + id))
  view.choose('en_home')
  assert.equal(view.querySelectorAll('article').length, 1)
  const home = view.querySelector('article')
  assert(home.link('/en/'))
  assert(home.link('#discovery/english'))
  const report = await s.admin('discovery')
  report.pages.find((p) => p.kind === 'en_product').path = '//other.example'
  state.response = Response.json(report)
  await assert.rejects(discoveryPage({}), { code: 'unavailable' })
})
