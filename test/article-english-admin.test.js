import test from 'node:test'
import assert from 'node:assert/strict'
import { api } from '../public/admin/api.js'
import { articlesPage } from '../public/admin/articles.js'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'

const slug = 'begin-here'
const source = { slug, kind: 'guide', title: '入门指南', summary: '选好规格。', body: '打开应用。\n选择激活。' }
const copy = { title: 'Getting started', summary: '', body: 'Open the app.\n\nSelect Activate.' }
const endpoint = '/api/admin/article-english'
const path = '/en/help/' + slug
const route = '#articles/' + slug + '?lang=en'

class Control extends Element {
  isConnected = true
  checked = false
  classList = { add() {}, remove() {} }
  get tagName() { return this.tag.toUpperCase() }
  get elements() { return { namedItem: (name) => this.named(name) } }
  named(name) { return this.nodes.find((node) => node.attrs.name === name) }
  getAttribute(key) { return this.attrs[key] }
  setAttribute(key, value) {
    super.setAttribute(key, value)
    if (key === 'checked') this.checked = true
  }
  removeAttribute(key) {
    delete this.attrs[key]
    if (key === 'aria-busy') this.idle?.()
  }
  scrollIntoView() {}
  querySelector(selector) {
    const attr = selector.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.attrs[attr[1]] === attr[2])
    return super.querySelector(selector)
  }
  link(href) { return this.querySelectorAll('a').find((node) => node.attrs.href === href) }
  get send() { return this.querySelector('[type=submit]') }
  get alert() { return this.querySelector('[role=alert]').textContent }
  fill(values) {
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === 'boolean') this.named(name).checked = value
      else this.named(name).value = value
    }
    this.querySelector('form').events.change()
  }
  async save() {
    const form = this.querySelector('form')
    const done = new Promise((resolve) => { form.idle = resolve })
    this.submit()
    await done
    assert(!form.attrs['aria-busy'])
  }
}

async function browser(t, { published = true, linked = false, product } = {}) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ instructions: 'PRIVATE-PRODUCT', ...product }) }))
  const original = { ...source, published, productId: linked ? id : null }
  const { version } = await s.admin('articles', original)
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ Node: Control, document })) {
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
  t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.equal(options.mode, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.credentials, 'same-origin')
    const body = options.body && JSON.parse(options.body)
    requests.push({ url, body })
    return state.response || s.request(url, body, 'admin')
  })
  const draw = async (query, target, action) => articlesPage({
    data: await s.dash(), params: new URLSearchParams(query), demo: state.demo,
    sync: (...args) => saved.push(args), invalidate: () => { state.invalidated = true },
    markChanged: (dirty) => { state.dirty = dirty },
  }, target, action)
  const translate = async (productId = id) => {
    const item = (await s.dash()).products.find((p) => p.id === productId)
    return s.admin('english', {
      id: productId, version: 0, productVersion: item.version, enabled: true, name: 'Guide',
      description: 'Digital guide', category: '', variant: item.variant ? 'Standard' : '', seoTitle: '', seoDescription: '',
    })
  }
  return { s, id, version, original, state, requests, saved, draw, translate, edit: () => draw('lang=en', slug) }
}

test('the list and original editor open the same English draft and protect unsaved source edits', async (t) => {
  const { draw, edit, requests, state, version, saved } = await browser(t, { published: false })
  const list = await draw()
  assert.equal(list.link(route).textContent, '英文版')
  assert(!list.link(path))
  const chinese = await draw('', slug)
  assert(chinese.link(route))
  assert.match(chinese.textContent, /更新或撤回原文后，英文版会暂停公开/)
  chinese.fill({ body: '保留修改' })
  assert.equal(state.dirty, true)
  chinese.fill({ body: source.body })
  assert.equal(state.dirty, false)
  const view = await edit()
  assert(view.field('article-english-editor'))
  assert.equal(requests.at(-1).url, endpoint + '/' + slug)
  assert.match(view.textContent, /原文尚未发布/)
  assert(view.link('#articles/' + slug))
  assert(view.textContent.includes(path))
  assert(!view.link(path))
  assert(view.named('enabled').disabled)
  assert.equal(view.named('enabled').checked, false)
  assert(view.send.disabled)
  const original = view.querySelector('.article-source')
  assert.equal(original.tag, 'details')
  for (const key of Object.keys(copy)) assert(original.textContent.includes(source[key]))
  view.fill({ ...copy, body: ' ' + copy.body + ' ', enabled: true })
  assert(state.dirty)
  assert.equal(view.send.textContent, '保存英文草稿')
  const preview = view.querySelector('.article-translation-preview')
  assert.equal(preview.tag, 'details')
  assert.equal(preview.querySelector('.article-prose').textContent, copy.body)
  assert.equal(preview.querySelector('.article-preview').attrs.lang, 'en')
  assert(!view.send.disabled)
  await view.save()
  assert.deepEqual(requests.at(-1), {
    url: endpoint, body: { slug, articleVersion: version, version: 0, enabled: false, ...copy },
  })
  assert.deepEqual(saved, [[null, '英文草稿已保存']])
  assert.equal(state.dirty, false)
  const draft = await edit()
  assert.equal(draft.named('body').value, copy.body)
  assert.equal(draft.named('enabled').checked, false)
  assert(!draft.link(path))
})

test('only the exact translated SKU permits a live link, and disabling retains the text', async (t) => {
  const { s, id, edit, translate, requests, version } = await browser(t, {
    linked: true, product: { group: '图集', variant: '标准版' },
  })
  const other = await s.admin('product', local({ group: '图集', variant: '印刷版', codes: ['PRINT'] }))
  await translate(other.id)
  const view = await edit()
  assert.match(view.textContent, /标准版/)
  assert.doesNotMatch(view.textContent, /PRIVATE-PRODUCT|SEA-LICENSE|印刷版/)
  assert(view.link('#discovery/english?target=' + id))
  view.fill({ ...copy, enabled: true })
  assert.equal(view.send.textContent, '保存并启用')
  assert.match(view.textContent, /该规格的英文商品页公开时才会展示/)
  await view.save()
  assert.deepEqual(requests.at(-1).body, { slug, articleVersion: version, version: 0, enabled: true, ...copy })
  const waiting = await edit()
  assert.match(waiting.textContent, /已启用，暂未公开/)
  assert(waiting.named('enabled').checked)
  assert(!waiting.link(path))
  await translate()
  const live = await edit()
  assert.equal(live.link(path).attrs.rel, 'noopener noreferrer')
  assert.equal(live.link(path).attrs.target, '_blank')
  live.fill({ summary: 'Check your device.' })
  assert.equal(live.send.textContent, '更新英文版')
  await live.save()
  assert(requests.at(-1).body.version > 0)
  const current = await edit()
  current.fill({ enabled: false })
  assert.equal(current.send.textContent, '停用并保存草稿')
  await current.save()
  const off = await edit()
  assert(!off.link(path))
  assert.equal(off.named('summary').value, 'Check your device.')
  assert.equal(off.named('body').value, copy.body)
  assert.equal((await s.admin('articles/' + slug)).article.version, version)
})

test('source changes keep historical English text private until the owner explicitly reviews it', async (t) => {
  const { s, edit, translate, original, version, requests } = await browser(t)
  await translate()
  const view = await edit()
  view.fill({ ...copy, enabled: true })
  assert.equal(view.send.textContent, '保存并发布')
  await view.save()
  assert((await edit()).link(path))
  const changed = await s.admin('articles', { ...original, version, body: '新版本请重新激活。' })
  const review = await edit()
  assert.match(review.textContent, /待复核/)
  assert.match(review.querySelector('.article-source').textContent, /新版本请重新激活/)
  assert.match(review.textContent, /我已复核，启用英文版/)
  assert.equal(review.named('enabled').checked, false)
  assert.equal(review.named('body').value, copy.body)
  assert(!review.link(path))
  const { translation } = await s.admin('article-english/' + slug)
  review.fill({ enabled: true })
  await review.save()
  assert.deepEqual(requests.at(-1).body, {
    slug, articleVersion: changed.version, version: translation.version, enabled: true, ...copy,
  })
  assert((await edit()).link(path))
  await s.admin('articles', { ...original, version: changed.version, published: false })
  const withdrawn = await edit()
  assert(!withdrawn.link(path))
  assert(!withdrawn.named('enabled').checked)
  assert(withdrawn.named('enabled').disabled)
  withdrawn.fill({ body: 'A later draft.' })
  await withdrawn.save()
  assert.equal(requests.at(-1).body.enabled, false)
})

test('English validation, text-only previews and enter-key handling prevent accidental publication', async (t) => {
  const { edit, requests, state } = await browser(t)
  const view = await edit()
  view.fill(copy)
  for (const [key, max] of Object.entries({ title: 80, summary: 180, body: 6000 })) {
    assert.equal(view.named(key).attrs.maxlength, String(max))
    assert.equal(view.named(key).attrs.lang, 'en')
    view.fill({ [key]: 'a'.repeat(max) })
    assert(!view.send.disabled)
    view.fill({ [key]: 'a'.repeat(max + 1) })
    assert(view.send.disabled)
    view.fill({ [key]: copy[key] })
  }
  for (const [key, value] of [
    ['title', '中文标题'], ['title', 'one\ntwo'], ['body', '123 转发'], ['body', ' \t '],
    ['body', 'English\u202e'], ['summary', 'one\ntwo'], ['body', 'See www.example.com.'],
    ['body', 'o_' + 'a'.repeat(32)], ['summary', 'Read /orders'], ['body', '<img src=x>'],
  ]) {
    view.fill({ [key]: value })
    assert(view.send.disabled)
    await view.save()
    assert(view.alert)
    if (value.startsWith('<')) {
      assert(!view.querySelector('img'))
      assert(view.querySelector('.article-translation-preview').textContent.includes(value))
    }
    view.fill({ [key]: copy[key] })
  }
  assert.equal(requests.length, 1)
  for (const target of [view.named('title'), view.named('summary'), view.named('body'), view.send]) {
    let prevented = false
    view.querySelector('form').events.keydown({ key: 'Enter', target, preventDefault() { prevented = true } })
    assert.equal(prevented, target.tagName === 'INPUT')
  }
  for (const [error, match] of [['invalid_translation', /英文字母/], ['invalid_article_text', /纯文本/]]) {
    state.response = Response.json({ error }, { status: 400 })
    await view.save()
    assert.match(view.alert, match)
    assert.equal(view.named('body').value, copy.body)
    assert(state.dirty)
  }
})

test('concurrent edits to either revision and ambiguous responses preserve the unsaved draft', async (t) => {
  const { s, edit, version, original, saved, state } = await browser(t)
  const first = await edit()
  const old = await edit()
  first.fill(copy)
  await first.save()
  old.fill({ ...copy, title: 'Concurrent draft' })
  await old.save()
  assert.match(old.alert, /刷新核对/)
  assert.equal(old.named('title').value, 'Concurrent draft')
  assert(state.invalidated && state.dirty)
  assert.equal(saved.length, 1)
  state.invalidated = false
  const stale = await edit()
  stale.fill({ summary: 'Another draft.' })
  await s.admin('articles', { ...original, version, title: '新指南' })
  await stale.save()
  assert.match(stale.alert, /刷新核对/)
  assert.equal(stale.named('summary').value, 'Another draft.')
  assert(state.invalidated && state.dirty)
  const { translation } = await s.admin('article-english/' + slug)
  assert.equal(translation.title, copy.title)
  assert.equal(translation.summary, '')
  const current = await edit()
  current.fill({ title: 'Not yet saved' })
  for (const value of [{ ok: true }, { ok: true, version: translation.version }]) {
    state.response = Response.json(value)
    await current.save()
    assert.match(current.alert, /未收到完整结果/)
    assert.equal(current.named('title').value, 'Not yet saved')
    assert(state.dirty)
  }
  assert.equal(saved.length, 1)
})

test('only the expected article URLs and API methods are accepted, and demos never load an editor', async (t) => {
  const { draw, requests, edit, state } = await browser(t)
  for (const args of [
    ['lang=en'], ['lang=en', '../other'], ['lang=en', 'two--parts'], ['lang=en', 'a'.repeat(65)],
    ['lang=en', slug, 'extra'], ['new=1', slug], ['lang=en&new=1', slug], ['lang=zh', slug],
    ['lang=en&lang=en', slug], ['lang=en&other=1', slug], ['other=1', slug], ['new=1&lang=en'],
  ]) await assert.rejects(draw(...args), { code: 'not_found' })
  for (const args of [
    ['/other-path'], ['/other-path', {}], ['/article-english'], ['/article-english/' + slug, {}],
    ['/article-english/a?b=1'], ['/article-english/bad--slug'], ['/article-english/' + 'x'.repeat(65)],
    ['/article-english//'], ['/article-english/a/b'], ['/article-english?query', {}],
  ]) await assert.rejects(api(...args), { code: 'bad_request' })
  state.demo = true
  const view = await edit()
  assert(!view.querySelector('form'))
  assert.match(view.textContent, /演示店不开放译文编辑/)
  assert.equal(requests.length, 0)
})

test('inconsistent server metadata cannot create an editor or a public article link', async (t) => {
  const { edit, state, original, version } = await browser(t)
  const article = { ...original, version }
  const translation = { slug, ...copy, version, articleVersion: version, enabled: true, stale: false }
  for (const changed of [
    { article: { ...article, slug: 'unrelated' } }, { translation: { ...translation, slug: 'another' } },
    { available: 1 }, { article: { ...article, published: false } }, { translation: { ...translation, stale: 0 } },
    { translation: { ...translation, version: -1 } }, { translation: { ...translation, body: null } },
  ]) {
    state.response = Response.json({ article, translation, available: true, ...changed })
    await assert.rejects(edit(), { code: 'unavailable' })
  }
  state.response = Response.json({ article, translation: { ...translation, articleVersion: version - 1 }, available: true })
  await assert.rejects(edit(), { code: 'conflict' })
})
