import test from 'node:test'
import assert from 'node:assert/strict'
import { categoriesPage } from '../public/admin/categories.js'
import { discoveryPage } from '../public/admin/discovery.js'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'

const base = '#discovery/categories'
const draft = {
  category: '授权码', slug: 'licenses-1', title: '个人授权', description: '单人使用。\n购买前请核对适用平台。',
  enTitle: '', enDescription: '', rank: 8, published: false, version: 0,
}
const english = { enTitle: 'Personal licenses', enDescription: 'Check supported platforms before ordering.' }

class Control extends Element {
  isConnected = true
  checked = false
  classList = { add() {}, remove() {} }
  get tagName() { return this.tag.toUpperCase() }
  get elements() { return { namedItem: (name) => this.named(name) } }
  named(name) { return this.nodes.find((node) => node.attrs.name === name) }
  getAttribute(name) { return this.attrs[name] }
  setAttribute(name, value) {
    super.setAttribute(name, value)
    if (name === 'checked') this.checked = true
  }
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
  link(href) { return this.querySelectorAll('a').find((node) => node.attrs.href === href) }
  get send() { return this.querySelector('[type=submit]') }
  fill(values) {
    for (const [name, value] of Object.entries(values)) {
      const node = this.named(name)
      if (name === 'published') node.checked = value
      else node.value = String(value)
    }
    this.field('category-editor').events.input()
  }
  choose(value) {
    const select = this.querySelector('select')
    select.value = value
    select.events.change()
  }
  async save() {
    const form = this.field('category-editor')
    const done = new Promise((resolve) => { form.idle = resolve })
    this.submit()
    await done
  }
}

async function browser(t) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ instructions: 'PRIVATE' }) }))
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ Node: Control, document, location: { origin: s.origin } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
  }
  const state = {}
  const requests = []
  const saved = []
  t.mock.method(globalThis, 'fetch', (path, options) => {
    assert.equal(options.mode, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.credentials, 'same-origin')
    const body = options.body && JSON.parse(options.body)
    requests.push({ path, body })
    return state.response || s.request(path, body, 'admin')
  })
  const draw = async (query = '', extra) => categoriesPage({
    data: await s.dash(), params: new URLSearchParams(query),
    sync: (...args) => saved.push(args), invalidate: () => { state.invalidated = true },
    markChanged: (dirty) => { state.dirty = dirty }, ...extra,
  })
  return { s, id, state, requests, saved, draw }
}

test('draft, publication, bilingual edits and deactivation use the same immutable URL and current revision', async (t) => {
  const { s, id, state, requests, saved, draw } = await browser(t)
  assert((await draw()).link(base + '?new=1'))
  const form = await draw('new=1')
  assert(form.send.disabled)
  assert.equal(state.dirty, false)
  form.fill({ category: draft.category, slug: draft.slug, title: draft.title, description: draft.description, rank: 8 })
  assert.equal(state.dirty, true)
  assert.equal(form.send.textContent, '保存草稿')
  assert(!form.send.disabled)
  assert.match(form.field('category-preview').textContent, /草稿.*\/c\/licenses-1.*个人授权.*\n购买前/s)
  assert.doesNotMatch(form.textContent, /PRIVATE|SEA-LICENSE/)
  await form.save()
  assert.equal(state.dirty, false)
  assert.deepEqual(requests.at(-1), { path: '/api/admin/categories', body: draft })
  assert.deepEqual(saved.at(-1), ['discovery/categories', '分类页草稿已保存'])
  const edit = () => draw('target=' + draft.slug)
  const publication = await edit()
  assert.equal(publication.named('slug').attrs.readonly, '')
  assert(!publication.link('/c/licenses-1'))
  publication.fill({ slug: 'another', published: true })
  assert.equal(publication.send.textContent, '发布分类页')
  await publication.save()
  assert.deepEqual(requests.at(-1).body, { ...draft, version: 1, published: true })
  assert.equal(saved.at(-1)[1], '分类页已发布')
  const live = await edit()
  assert.equal(live.link('/c/licenses-1').attrs.rel, 'noopener noreferrer')
  assert(!live.link('/en/c/licenses-1'))
  live.fill(english)
  assert.match(live.field('category-preview').textContent, /等待英文商品页发布.*\/en\/c\/licenses-1.*Personal licenses/)
  await live.save()
  assert.deepEqual(requests.at(-1).body, { ...draft, ...english, version: 2, published: true })
  assert.equal(saved.at(-1)[1], '分类页已更新')
  assert(!(await draw()).link('/en/c/licenses-1'))
  await s.admin('english', {
    id, productVersion: (await s.dash()).products[0].version, version: 0, enabled: true, name: 'Guide',
    category: 'Books', description: 'A useful guide.', variant: '', seoTitle: '', seoDescription: '',
  })
  const bilingual = await edit()
  assert.equal(bilingual.link('/en/c/licenses-1').attrs.rel, 'noopener noreferrer')
  for (const [filter, href] of [['category', '/c/licenses-1'], ['en_category', '/en/c/licenses-1']]) {
    const view = await discoveryPage({ params: new URLSearchParams({ filter }) })
    assert(view.link(base))
    assert.match(view.textContent, /2 个分类页/)
    assert.equal(view.querySelectorAll('article').length, 1)
    assert(view.link(href))
    assert(view.link(base + '?target=licenses-1'))
  }
  bilingual.fill({ published: false })
  assert.equal(bilingual.send.textContent, '停用并保存')
  await bilingual.save()
  assert.deepEqual(requests.at(-1).body, { ...draft, ...english, version: 3 })
  assert.equal(saved.at(-1)[1], '分类页已停用')
  assert(!(await draw()).link('/c/licenses-1'))
  assert(!(await draw()).link('/en/c/licenses-1'))
})

test('before saving, the preview counts live translations when selecting or switching categories', async (t) => {
  const { s, id, draw } = await browser(t)
  const { version: productVersion } = (await s.dash()).products[0]
  await s.admin('english', {
    id, productVersion, version: 0, enabled: true, name: 'Field guide', category: 'Books',
    description: 'Choose a format.', variant: '', seoTitle: '', seoDescription: '',
  })
  await s.admin('product', local({ category: '纸书', codes: [] }))
  const form = await draw('new=1')
  form.fill({ category: draft.category, slug: draft.slug, ...english })
  assert.match(form.field('category-preview').textContent, /1 款商品有正式英译/)
  form.fill({ category: '纸书' })
  assert.match(form.field('category-preview').textContent, /等待英文商品页发布/)
})

test('only unused classifications are offered and directory filtering respects rank, availability and store status', async (t) => {
  const { s, draw } = await browser(t)
  await s.admin('product', local({ category: '电子书', codes: [] }))
  await s.admin('product', local({ category: '电子书', codes: [] }))
  await s.admin('product', local({ category: '', codes: [] }))
  await s.admin('categories', { ...draft, ...english, published: true })
  const form = await draw('new=1')
  assert.deepEqual(form.named('category').querySelectorAll('option').map((node) => node.value), ['', '电子书'])
  form.fill({ category: '电子书', slug: draft.slug, title: '读物', description: '适合初学者。', rank: 9999 })
  assert(form.send.disabled)
  assert.match(form.textContent, /网址已被使用/)
  form.fill({ slug: 'books' })
  await form.save()
  const list = await draw()
  assert(!list.link(base + '?new=1'))
  assert.match(list.querySelector('article').textContent, /排序 9999.*读物.*上架 2 款/)
  list.choose('live')
  assert.equal(list.querySelectorAll('article').length, 1)
  assert(list.link(base + '?target=licenses-1'))
  list.querySelector('input').input('ＰＥＲＳＯＮＡＬ')
  assert(list.link('/c/licenses-1'))
  list.choose('draft')
  assert.match(list.textContent, /没有匹配的分类页/)
  list.querySelector('button').events.click()
  assert.equal(list.querySelectorAll('article').length, 2)
  list.querySelector('input').input('/c/books')
  assert(!list.link('/c/licenses-1'))
  assert(list.link(base + '?target=books'))
  const data = await s.dash()
  data.shop.open = false
  const paused = await draw('', { data })
  paused.choose('hidden')
  assert.match(paused.querySelector('article').textContent, /暂停接单/)
  assert(!paused.link('/c/licenses-1'))
})

test('an orphaned URL can be deactivated or remapped but cannot publish with the missing category', async (t) => {
  const { s, id, draw, requests } = await browser(t)
  await s.admin('categories', { ...draft, published: true })
  await s.admin('product', local({ id, codes: [], category: '软件' }))
  const list = await draw()
  list.choose('missing')
  assert.match(list.querySelector('article').textContent, /暂无上架商品.*分类已失效/)
  assert(!list.link('/c/licenses-1'))
  const edit = await draw('target=licenses-1')
  edit.fill({ rank: 2 })
  assert(edit.send.disabled)
  edit.fill({ published: false })
  assert(!edit.send.disabled)
  await edit.save()
  assert.deepEqual(requests.at(-1).body, { ...draft, version: 1, rank: 2 })
  const remap = await draw('target=licenses-1')
  remap.fill({ published: true })
  assert(remap.send.disabled)
  remap.fill({ category: '软件' })
  await remap.save()
  assert.deepEqual(requests.at(-1).body, { ...draft, version: 2, rank: 2, category: '软件', published: true })
  assert((await draw()).link('/c/licenses-1'))
})

test('required fields, paired translations, plain text and numeric bounds are checked before sending', async (t) => {
  const { draw, requests, state } = await browser(t)
  const view = await draw('new=1')
  const values = {
    category: '授权码', slug: 'a'.repeat(64), rank: '0', title: '中'.repeat(80), description: '文'.repeat(800),
    enTitle: 'A'.repeat(80), enDescription: 'B'.repeat(800),
  }
  for (const invalid of [
    { category: '' }, { category: '无关' }, { slug: '' }, { slug: 'a--a' }, { slug: '-a' }, { slug: 'A' },
    { slug: 'a-' }, { slug: 'a'.repeat(65) }, { rank: '' }, { rank: '10000' }, { rank: '-1' }, { rank: '1.1' },
    { title: '  ' }, { title: 'a\nb' }, { title: '中'.repeat(81) }, { description: '文'.repeat(801) },
    { description: '<img>' }, { title: 'ｈｔｔｐｓ：／／站点' }, { description: 'o_' + 'a'.repeat(32) },
    { description: '\u200b' }, { description: '一\u202e二' }, { enTitle: '' }, { enDescription: '' },
    { enTitle: 'A'.repeat(81) }, { enDescription: '仅数字 123' }, { enDescription: 'B'.repeat(801) },
  ]) {
    view.fill({ ...values, ...invalid })
    assert(view.send.disabled, Object.keys(invalid)[0])
    await view.save()
    assert(view.querySelector('[role=alert]').textContent)
  }
  assert.equal(requests.length, 1)
  view.fill(values)
  assert(!view.send.disabled)
  assert.equal(state.dirty, true)
  for (const target of [view.named('title'), view.named('description'), view.send]) {
    let prevented = false
    view.field('category-editor').events.keydown({ key: 'Enter', target, preventDefault() { prevented = true } })
    assert.equal(prevented, target.tagName === 'INPUT')
  }
  await view.save()
  assert.deepEqual(requests.at(-1).body, { ...values, rank: 0, published: false, version: 0 })
  const edit = await draw('target=' + values.slug)
  edit.fill({ title: '变更' })
  assert(state.dirty)
  edit.fill({ title: values.title })
  assert(!state.dirty && edit.send.disabled)
  await edit.save()
  assert.equal(requests.length, 3)
})

test('conflicts, limits, rejected text and incomplete confirmations keep edits in place', async (t) => {
  const { s, state, saved, draw } = await browser(t)
  await s.admin('categories', draft)
  const view = await draw('target=licenses-1')
  view.fill({ title: '尚未保存', published: true })
  await s.admin('categories', { ...draft, title: '另一处已修改', version: 1 })
  await view.save()
  assert.match(view.querySelector('[role=alert]').textContent, /刷新核对/)
  assert(state.invalidated && state.dirty)
  for (const [body, status, message] of [
    [{ error: 'shop_limit' }, 409, /最多保存 50/],
    [{ error: 'invalid_category' }, 400, /纯文本/],
    [{ ok: true, slug: 'wrong', version: 2 }, 200, /未收到完整结果/],
    [{ ok: true, slug: draft.slug, version: 1 }, 200, /未收到完整结果/],
  ]) {
    state.response = Response.json(body, { status })
    state.invalidated = false
    await view.save()
    assert.match(view.querySelector('[role=alert]').textContent, message)
    assert.equal(state.invalidated, status !== 400)
    assert.equal(view.named('title').value, '尚未保存')
    assert(state.dirty && view.named('published').checked)
    assert(!view.send.disabled)
  }
  assert.equal(saved.length, 0)
  assert.equal((await s.admin('categories')).items[0].title, '另一处已修改')
})

test('demo, unknown URLs, empty catalogs and the 50-page limit do not allow unintended creation', async (t) => {
  const { state, requests, draw } = await browser(t)
  assert(!(await draw('new=1', { demo: true })).send)
  assert.equal(requests.length, 0)
  assert(!(await draw('target=missing&new=1')).send)
  state.response = Response.json({ items: [], availability: [] })
  const empty = await draw('new=1', { data: { products: [], shop: { open: true } } })
  assert(empty.link('#products'))
  assert(!empty.send)
  const items = Array.from({ length: 50 }, (_, rank) => ({
    ...draft, slug: 'category-' + rank, category: '分类' + rank, version: 1, count: 0, englishCount: 0, rank,
  }))
  state.response = Response.json({ items })
  const full = await draw('new=1')
  assert.equal(full.querySelectorAll('article').length, 50)
  assert(!full.link(base + '?new=1'))
  assert.match(full.textContent, /已保存 50 个分类页/)
  state.response = Response.json({ items })
  assert((await draw('target=category-0')).send)
})

test('malformed directory records and untrusted category paths never create navigation links', async (t) => {
  const { state, draw } = await browser(t)
  const item = { ...draft, version: 1, count: 1, englishCount: 0 }
  for (const items of [
    null, [item, item], [null], [{ ...item, slug: 'a/../b' }], [{ ...item, englishCount: 2 }],
    [{ ...item, published: 1 }], [{ ...item, version: 0 }], [{ ...item, rank: 10000 }],
  ]) {
    state.response = Response.json({ items })
    await assert.rejects(draw(), { code: 'unavailable' })
  }
  state.response = Response.json({ counts: { products: 0, articles: 0, sitemap: 0 }, checks: [], pages: [] })
  assert.doesNotMatch((await discoveryPage({})).textContent, /undefined/)
  for (const [kind, path] of [
    ['category', '/c/a--b'], ['category', '/c/' + 'a'.repeat(65)], ['en_category', '/en/c/a?b=c'],
    ['en_category', '/c/books'], ['category', '//other.test/c/books'],
  ]) {
    state.response = Response.json({ counts: {}, checks: [], pages: [{ kind, path, suggestions: [] }] })
    await assert.rejects(discoveryPage({}), { code: 'unavailable' })
  }
})
