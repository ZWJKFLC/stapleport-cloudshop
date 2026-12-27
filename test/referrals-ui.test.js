import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { dealersPage } from '../public/admin/dealers.js'
import { referralPayload, referralsPage, referralUrl } from '../public/admin/referrals.js'
import { referralFile } from '../public/admin/referrals-csv.js'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, proof, purchase, store } from './shop-fixture.js'

const key = (type, n) => type + '_' + n.toString(16).padStart(32, '0')
const source = {
  id: key('r', 1), name: 'Workshop', active: true, percent: '0', version: 1,
  createdAt: 1730000000000, orders: 2, delivered: 1, amount: '9.000001', estimate: '0',
}
const paused = { ...source, id: key('r', 2), name: '旧活动', active: false, orders: 0, delivered: 0 }
const product = { id: key('p', 1), name: '导览手册', variant: '平装', active: true }
const hidden = { ...product, id: key('p', 2), active: false }
const origin = 'https://shop.example:8443'

test('channel writes preserve the current revision and accept only exact percentage strings', () => {
  const data = { name: ' 图书馆 ', active: false, percent: '0', orders: 55, id: 'foreign', version: 8 }
  for (const percent of ['0', '0.0', '0.00', '0.01', '9.6', '99.99']) {
    const expected = { name: '图书馆', active: false, percent }
    assert.deepEqual(referralPayload({ ...data, percent }), expected)
    assert.deepEqual(referralPayload({ ...data, percent }, source), { ...expected, id: source.id, version: 1 })
  }
  assert.equal(referralPayload({ ...data, name: '书'.repeat(48) }).name.length, 48)
  for (const name of ['', ' ', '字'.repeat(49), 'a\nb', 'x\ty', 'x\u2029y', 'x\u202ey', 1])
    assert.throws(() => referralPayload({ ...data, name }), /名称/)
  for (const percent of [0, null, '', '00.1', '-1', '0.001', '100', '3e1', '2%', '99.990'])
    assert.throws(() => referralPayload({ ...data, percent }), /比例/)
  for (const version of [0, -1, 1.5, '1', 2 ** 53])
    assert.throws(() => referralPayload(data, { ...source, version }))
  assert.throws(() => referralPayload({ ...data, active: 0 }))
  assert.throws(() => referralPayload(data, { ...source, id: 'wrong' }))
})

test('links are rooted at the current shop and limited to enabled sources and active catalogue items', (t) => {
  globalThis.location = { origin, href: origin + '/admin/?private=1#dealers/referrals' }
  t.after(() => delete globalThis.location)
  const upstream = { ...product, source: 'peer', id: key('p', 3) }
  const unsafe = { ...product, id: '//elsewhere.example' }
  const link = (r, p) => referralUrl([source, paused], [product, hidden, upstream, unsafe], r, p)
  assert.equal(link(source.id), origin + '/#ref=' + source.id)
  for (const item of [product, upstream])
    assert.equal(link(source.id, item.id), origin + '/p/' + item.id + '#ref=' + source.id)
  for (const id of [paused.id, key('r', 4), 'bad', source.id + '?secret=1', [source.id]])
    assert.throws(() => link(id), { code: 'bad_request' })
  for (const id of [null, false, unsafe.id, hidden.id, key('p', 4), product.id + '#x', [product.id]])
    assert.throws(() => link(source.id, id), { code: 'bad_request' })
  globalThis.location.origin = 'ftp://shop.example'
  assert.throws(() => link(source.id), { code: 'bad_request' })
})

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  get tagName() {
    return this.tag.toUpperCase()
  }
  setAttribute(name, value) {
    super.setAttribute(name, value)
    if (name === 'checked') this.checked = true
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  querySelector(selector) {
    const attr = selector.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.attrs[attr[1]] === attr[2])
    return super.querySelector(selector)
  }
  button(name) {
    return this.querySelectorAll('button').find((node) => node.textContent === name)
  }
  click() {
    return this.events.click({ currentTarget: this })
  }
  async save() {
    this.events.submit({ preventDefault() {} })
    await setImmediate()
    assert(!this.attrs['aria-busy'])
  }
  showModal() {
    this.open = true
  }
  close() {
    this.open = false
  }
  scrollIntoView() {}
}

function browser(t) {
  globalThis.Node = Control
  globalThis.document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  globalThis.location = { origin }
  t.after(() => {
    delete globalThis.location
    delete globalThis.Node
    delete globalThis.document
  })
  const calls = []
  const sync = []
  const state = { sources: [source, paused], reply: { ok: true, id: key('r', 3), version: 1 } }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([options.method, path, options.body && JSON.parse(options.body)])
    if (options.method === 'GET') return Response.json({ sources: state.sources })
    return Response.json(state.reply, { status: state.reply.error ? 409 : 200 })
  })
  const ctx = {
    data: { products: [product, hidden], dealers: [] }, params: new URLSearchParams(),
    sync: (...args) => sync.push(args),
  }
  return { calls, ctx, sync, state }
}

test('channel editor checks duplicate names before writing and only selects enabled shop targets', async (t) => {
  const { calls, ctx, sync } = browser(t)
  assert.match((await dealersPage(ctx)).textContent, /推广渠道/)
  assert.deepEqual(calls, [])
  const view = await dealersPage(ctx, 'referrals')
  assert.deepEqual(calls, [['GET', '/api/admin/referrals', undefined]])
  assert.match(view.textContent, /24 小时/)
  assert.match(view.textContent, /溢付不计入/)
  assert.match(view.textContent, /向下取到小数点后 6 位/)
  assert.match(view.textContent, /不能作为付款凭证/)
  assert.equal(view.nodes.find((node) => node.attrs.href === '#dealers').textContent, '返回分销授权')
  assert.deepEqual(view.querySelectorAll('dd').slice(0, 4).map((node) => node.textContent), ['2', '1', '9.000001', '0'])
  assert.deepEqual(view.querySelectorAll('option').map((node) => node.value), [source.id, '', product.id])
  assert.equal(view.field('referral-url').value, origin + '/#ref=' + source.id)
  const page = view.elements.namedItem('product')
  page.value = product.id
  page.events.change()
  assert.equal(view.field('referral-url').value, origin + '/p/' + product.id + '#ref=' + source.id)
  view.button('新增渠道').click()
  const form = view.field('referral-source')
  const field = form.elements.namedItem
  assert.equal(field('percent').value, '0')
  assert.equal(field('active').checked, true)
  field('name').value = ' workshop '
  await form.save()
  assert.match(form.querySelector('[role=alert]').textContent, /同名/)
  assert.equal(calls.length, 1)
  field('name').value = ' 初夏 '
  await form.save()
  assert.deepEqual(calls[1], ['POST', '/api/admin/referrals', { name: '初夏', percent: '0', active: true }])
  assert.equal(sync[0][0], 'dealers/referrals')
  assert.deepEqual(sync[0][2], { referral: key('r', 3) })
  assert.equal(view.querySelector('dialog').open, false)
})

test('conflicting and incomplete edits retain the draft without a retry or false success', async (t) => {
  const { calls, ctx, state, sync } = browser(t)
  const view = await referralsPage(ctx)
  view.button('编辑').click()
  const form = view.field('referral-source')
  const field = form.elements.namedItem
  assert.equal(field('name').value, source.name)
  field('percent').value = '99.99'
  field('active').checked = false
  state.reply = { error: 'conflict' }
  await form.save()
  assert.match(form.querySelector('[role=alert]').textContent, /未保存/)
  assert.equal(field('percent').value, '99.99')
  assert.deepEqual(calls[1][2], { name: source.name, percent: '99.99', active: false, id: source.id, version: 1 })
  for (const reply of [{ ok: true }, { ok: true, id: source.id, version: 1 }, { ok: true, id: paused.id, version: 2 }]) {
    state.reply = reply
    await form.save()
    assert.match(form.querySelector('[role=alert]').textContent, /未收到完整结果/)
  }
  assert.equal(calls.length, 5)
  assert.deepEqual(sync, [])
  assert.equal(view.querySelector('dialog').open, true)
})

test('demo is read only, the source limit preserves edits, and broken data is not editable', async (t) => {
  const { calls, ctx, state } = browser(t)
  const demo = await referralsPage({ ...ctx, demo: true })
  for (const name of ['编辑', '停用', '启用', '新增渠道']) assert(!demo.button(name))
  assert(!demo.querySelector('form'))
  state.sources = []
  const empty = await referralsPage(ctx)
  assert(empty.button('新增渠道'))
  assert(!empty.field('referral-url'))
  state.sources = Array.from({ length: 100 }, (_, n) => ({ ...paused, id: key('r', n), name: String(n) }))
  const full = await referralsPage(ctx)
  assert(full.button('编辑') && !full.button('新增渠道') && !full.field('referral-url'))
  for (const sources of [
    null, [...state.sources, source], [source, source], [{ ...source, id: 'invalid' }], [{ ...source, version: 0 }],
    [{ ...source, delivered: 3 }], [{ ...source, estimate: '1e9' }], [{ ...source, amount: '0.0000001' }],
  ]) {
    state.sources = sources
    await assert.rejects(referralsPage(ctx), { code: 'unavailable' })
  }
  assert(calls.every(([method]) => method === 'GET'))
})

function csvPage(size, first = 1, next = null, title = '订单号,状态') {
  const lines = Array.from({ length: size }, (_, index) => '"' + key('o', first + index) + '","已交付"')
  const headers = { 'content-type': 'text/csv; charset=utf-8', 'x-report-rows': String(size) }
  if (next !== null) headers['x-report-next'] = String(next)
  return new Response('\ufeff' + [title, ...lines].join('\r\n') + '\r\n', { headers })
}

test('orders download combines every batch once, only uses trusted relative paths and one UTF-8 header', async (t) => {
  const pages = [csvPage(500, 1, 2600), csvPage(500, 501, 701), csvPage(1, 1001)]
  const fetch = t.mock.method(globalThis, 'fetch', async (path, init) => {
    assert.equal(init.headers.Accept, 'text/csv')
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.equal(init.redirect, 'error')
    return pages.shift()
  })
  const progress = []
  const blob = await referralFile({ ...source, orders: 1001 }, (count) => progress.push(count))
  const csv = Buffer.from(await blob.arrayBuffer()).toString()
  const path = '/api/admin/referrals/' + source.id + '/orders.csv'
  assert.deepEqual(fetch.mock.calls.map((call) => call.arguments[0]), [path, path + '?cursor=2600', path + '?cursor=701'])
  assert.deepEqual(progress, [500, 1000, 1001])
  assert.equal(csv.trimEnd().split('\r\n').length, 1002)
  assert(csv.startsWith('\ufeff订单号,状态\r\n'))
  assert.equal(csv.split('订单号').length, 2)
  assert.equal(csv.split('\ufeff').length, 2)
  assert.equal(pages.length, 0)
})

test('export aborts instead of saving partial, repeated, out-of-order, or expired data', async (t) => {
  const pages = []
  const fetch = t.mock.method(globalThis, 'fetch', async () => pages.shift())
  const file = (orders) => referralFile({ ...source, orders })
  for (const id of ['../', 'r_1', source.id + '?a=1', source.id + '/extra', null])
    await assert.rejects(referralFile({ ...source, id }), { code: 'bad_request' })
  for (const count of [-2, 0, '3', 2.5, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(file(count), { code: 'bad_request' })
  assert.equal(fetch.mock.callCount(), 0)
  pages.push(new Response(null, { status: 401 }), new Response('<html>login</html>'))
  await assert.rejects(file(1), { code: 'unauthorized', status: 401 })
  await assert.rejects(file(1), { code: 'unavailable' })
  for (const next of [0, -1, '0.1', '01', '2&key=x', 2 ** 53]) {
    pages.push(csvPage(500, 1, next))
    await assert.rejects(file(501), { code: 'conflict' })
  }
  const mismatch = csvPage(1)
  mismatch.headers.set('x-report-rows', '2')
  const plain = new Response('订单号,状态\r\n"invalid","已交付"\r\n', {
    headers: { 'content-type': 'text/csv', 'x-report-rows': '1' },
  })
  for (const response of [csvPage(0), csvPage(1), csvPage(3), csvPage(1, 1, 2), mismatch, plain]) {
    pages.push(response)
    await assert.rejects(file(2), { code: 'conflict' })
  }
  for (const second of [csvPage(1, 500), csvPage(1, 501, null, '订单号,商品')]) {
    pages.push(csvPage(500, 1, 20), second)
    await assert.rejects(file(501), { code: 'conflict' })
  }
  for (const next of [20, 21]) {
    pages.push(csvPage(500, 1, 20), csvPage(500, 501, next))
    await assert.rejects(file(1001), { code: 'conflict' })
  }
  assert.equal(pages.length, 0)
})

test('the merchant CSV keeps the original referral rate after deactivation and excludes private order data', async (t) => {
  const shop = await store(t)
  const firstProduct = local({ codes: ['FIRST-CARD', 'SECOND-CARD'] })
  const { id } = await shop.open(merchant({ firstProduct }))
  const data = { name: '社群周刊', active: true, percent: '7.85' }
  const created = await shop.admin('referrals', referralPayload(data))
  const buyer = proof()
  const terms = purchase(id, { referral: created.id })
  const paid = await shop.order(buyer, terms)
  shop.sim.fund(paid.address)
  shop.sim.step()
  assert.equal((await shop.refresh(buyer)).state, 'delivered')
  const pending = await shop.order(proof(), terms)
  await shop.admin('referrals', referralPayload({ ...data, percent: '0', active: false }, created))
  const [history] = (await shop.admin('referrals')).sources
  assert.deepEqual([history.orders, history.delivered, history.amount, history.estimate], [2, 1, '5.25', '0.412125'])
  t.mock.method(globalThis, 'fetch', async (path) => shop.request(path, undefined, 'admin'))
  const file = await (await referralFile(history)).text()
  const lines = file.trimEnd().split('\r\n')
  assert.equal(lines.length, 3)
  assert(lines[1].includes(pending.id) && lines[1].endsWith('"7.85","0"'))
  assert(lines[2].includes(paid.id) && lines[2].endsWith('"7.85","0.412125"'))
  for (const value of [shop.key, buyer, paid.address, pending.address, ...firstProduct.codes])
    assert(!file.includes(value))
})
