import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { loyaltyPayload } from '../public/admin/loyalty.js'
import { couponsPage } from '../public/admin/promotions.js'

const first = { name: '普通会员', minimum: '1', percent: '5' }
const second = { name: '银卡', minimum: '1.000001', percent: '5.01' }
const initial = { active: false, version: 0, levels: [], issued: 0, repeatOrders: 0 }
const active = { active: true, version: 7, levels: [first, second], issued: 13, repeatOrders: 9 }

test('only the switch, current revision and normalized levels are sent when enabling or pausing', () => {
  const levels = [
    { ...first, percent: '0.01' }, second,
    { name: '金卡', minimum: '2', percent: '6' },
    { name: '铂金', minimum: '9999999.999999', percent: '15' },
    { name: '钻石', minimum: '10000000', percent: '99.99' },
  ]
  const input = levels.map((item) => ({ ...item, name: ' ' + item.name + ' ', extra: 'hidden' }))
  for (const enabled of [true, false]) {
    const data = loyaltyPayload({ ...active, active: enabled, levels: input })
    assert.deepEqual(data, { active: enabled, version: 7, levels })
  }
  for (const change of [
    { active: 1 }, { version: -1 }, { version: 0.5 }, { version: '7' },
    { levels: null }, { levels: [] }, { levels: [null] }, { levels: [...levels, first] },
  ]) assert.throws(() => loyaltyPayload({ ...active, ...change }))
})

test('level names are unique, single-line and limited to 32 characters', () => {
  const rule = (name) => loyaltyPayload({ ...active, levels: [first, { ...second, name }] })
  for (const name of [' ', ' 普通会员 ', 'a\nb', 'a\tb', 'a\u2028b', 'a\u202eb', '字'.repeat(33), null, 45])
    assert.throws(() => rule(name), /名称/)
  assert.equal(rule('字'.repeat(32)).levels[1].name.length, 32)
})

test('thresholds and percentage reductions rise strictly without floating point truncation', () => {
  const change = (updates) => loyaltyPayload({ ...active, levels: [first, { ...second, ...updates }] })
  for (const minimum of [1, '0.99', '1.0', '1.0000001', '1e2', '001', '10000000.000001'])
    assert.throws(() => change({ minimum }), /门槛/)
  for (const percent of ['', 12, '0', '-5', '5.00', '4.99', '50.001', '3e1', '100', '99.99%'])
    assert.throws(() => change({ percent }), /减免比例/)
  for (const minimum of ['1.0', '0.999999', '1.000001', '10'])
    assert.throws(() => loyaltyPayload({ ...active, levels: [{ ...first, minimum }] }), /首级门槛/)
})

class Element extends EventTarget {
  attrs = new Map()
  children = []
  value = ''
  checked = false
  isConnected = true
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.nodes.find((item) => item.getAttribute('name') === name) }
  constructor(tag) {
    super()
    this.tagName = tag.toUpperCase()
  }
  get nodes() {
    return [this, ...this.children.flatMap((item) => item.nodes || [])]
  }
  setAttribute(name, value) {
    this.attrs.set(name, value)
    if (name === 'checked') this.checked = true
  }
  getAttribute(name) {
    return this.attrs.get(name)
  }
  removeAttribute(name) {
    this.attrs.delete(name)
  }
  get textContent() {
    return this.children.map((child) => child.textContent ?? child).join('')
  }
  set textContent(value) {
    this.replaceChildren(value)
  }
  append(...children) {
    this.children.push(...children)
  }
  replaceChildren(...children) {
    this.children = children
  }
  querySelector(selector) {
    const attr = selector.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.getAttribute(attr[1]) === attr[2])
    return this.nodes.find((node) => node.tagName === selector.toUpperCase())
  }
  button(name) {
    return this.nodes.find((node) => node.tagName === 'BUTTON' && node.textContent === name)
  }
  click() {
    this.dispatchEvent(new Event('click'))
  }
  showModal() {}
  focus() {}
  scrollIntoView() {}
  remove() {
    this.isConnected = false
  }
  close(value) {
    this.returnValue = value
    this.dispatchEvent(new Event('close'))
  }
}

function browser(t, current, reply = { ok: true, version: current.version + 1 }) {
  const calls = []
  const sync = []
  const body = new Element('body')
  globalThis.Node = Element
  globalThis.document = {
    body,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelector: () => null,
  }
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
  })
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([options.method, path, options.body && JSON.parse(options.body)])
    if (options.method === 'GET') return Response.json(current)
    return Response.json(reply, { status: reply.error ? 409 : 200 })
  })
  const ctx = { data: { products: [], coupons: [] }, sync: (...args) => sync.push(args) }
  const page = (id = 'loyalty') => couponsPage(ctx, id)
  const save = async (form, choice) => {
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    const dialog = body.children.find((child) => child.isConnected)
    if (choice) dialog.button(choice).click()
    else assert.equal(dialog, undefined)
    await setImmediate()
    assert(!form.getAttribute('aria-busy'))
    return dialog?.textContent
  }
  return { calls, page, save, sync }
}

test('coupon tabs load loyalty only on demand and an empty shop remains off until confirmed', async (t) => {
  const { page, calls, sync, save } = browser(t, initial)
  for (const slug of ['', 'tiers']) {
    const view = await page(slug)
    const link = view.nodes.find((node) => node.getAttribute('href') === '#coupons/loyalty')
    assert.equal(link.textContent, '会员折扣')
  }
  assert.deepEqual(calls, [])
  const view = await page()
  const form = view.querySelector('form')
  const field = form.elements.namedItem
  assert.deepEqual(calls, [['GET', '/api/admin/loyalty', undefined]])
  assert.equal(field('active').checked, false)
  assert.equal(field('minimum1').getAttribute('readonly'), '')
  assert.equal(field('minimum1').value, '1')
  assert.equal(field('name1').value, first.name)
  field('active').checked = true
  field('active').dispatchEvent(new Event('change'))
  assert(form.button('启用并保存'))
  form.button('添加等级').click()
  field('name2').value = first.name
  field('minimum2').value = second.minimum
  field('percent2').value = second.percent
  await save(form)
  assert.match(form.querySelector('[role=alert]').textContent, /名称与其他等级重复/)
  field('name2').value = second.name
  const preview = await save(form, '取消')
  assert.match(preview, /银卡满 1.000001 USDT 减 5.01%/)
  assert.equal(calls.length, 1)
  assert.deepEqual(sync, [])
  await save(form, '确认保存')
  assert.deepEqual(calls[1], ['POST', '/api/admin/loyalty', { active: true, version: 0, levels: [first, second] }])
  assert.deepEqual(sync, [['coupons/loyalty', '会员折扣已生效']])
})

test('removing a draft level preserves edits and disabling submits the remaining rules with their revision', async (t) => {
  const { page, calls, sync, save } = browser(t, active)
  const view = await page()
  assert.match(view.textContent, /已领会员码13复购订单9/)
  const form = view.querySelector('form')
  const field = form.elements.namedItem
  for (let i = 3; i <= 5; i++) form.button('添加等级').click()
  assert(form.button('添加等级').disabled)
  field('name5').value = '金卡'
  field('minimum5').value = '200'
  field('percent5').value = '10'
  for (let i = 0; i < 3; i++) form.button('移除').click()
  assert.equal(field('name2').value, '金卡')
  assert.equal(form.button('添加等级').disabled, false)
  field('active').checked = false
  field('active').dispatchEvent(new Event('change'))
  assert(form.button('关闭并保存'))
  assert.match(await save(form, '确认关闭'), /无法领取和使用/)
  assert.deepEqual(calls[1][2], {
    active: false, version: 7, levels: [first, { name: '金卡', minimum: '200', percent: '10' }],
  })
  assert.equal(sync.length, 1)
})

test('a conflicting edit leaves form data intact and never retries or reports success', async (t) => {
  const { page, calls, sync, save } = browser(t, active, { error: 'conflict' })
  const form = (await page()).querySelector('form')
  form.elements.namedItem('percent2').value = '8'
  await save(form, '确认保存')
  assert.match(form.querySelector('[role=alert]').textContent, /未保存/)
  assert.equal(form.elements.namedItem('percent2').value, '8')
  assert.equal(calls.length, 2)
  assert.deepEqual(sync, [])
})

test('malformed settings cannot be overwritten by the initial example', async (t) => {
  const { page, calls } = browser(t, { ...active, levels: [] })
  await assert.rejects(page(), { code: 'unavailable' })
  assert.equal(calls.length, 1)
})

test('an incomplete save response prompts a manual check without resubmitting', async (t) => {
  const { page, calls, sync, save } = browser(t, active, { ok: true })
  const form = (await page()).querySelector('form')
  form.elements.namedItem('percent2').value = '6'
  await save(form, '确认保存')
  assert.match(form.querySelector('[role=alert]').textContent, /未收到完整结果/)
  assert.equal(calls.length, 2)
  assert.deepEqual(sync, [])
})
