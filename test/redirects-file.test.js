import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { parseRedirects, readRedirectsFile, redirectCsv } from '../public/admin/redirects-file.js'
import { redirectsPage } from '../public/admin/redirects.js'
import { MigrationFault } from '../public/admin/migration.js'
import { Element } from './basket-browser-fixture.js'

const first = { id: 'p_' + 'a'.repeat(32), name: '图册, "冬"', variant: '中文版', active: true, cost: 'PRIVATE' }
const second = { id: 'p_' + 'b'.repeat(32), name: '<电子书>', active: true }
const inactive = { id: 'p_' + 'c'.repeat(32), name: '\t＝2+1', active: false }
const products = new Map([first, second, inactive].map((item) => [item.id, item]))
const saved = { path: '/products/Café', productId: first.id, enabled: true, version: 5 }
const header = 'path,product_id,enabled,version,product_name'
const sheet = (...rows) => '\ufeff' + [header, ...rows].join('\r\n') + '\r\n'
const row = (path, product = first, enabled = 1, version = 0) =>
  [path, product.id, enabled, version, '"PRIVATE, ""ignored"""'].join(',')
const file = (raw) => new File([raw], 'PRIVATE.CSV')
const parse = (raw, rules = [saved]) => parseRedirects(raw, products, rules)

test('template and export round-trip UTF-8, variants, CSV quoting, disabled products and versions', async () => {
  const template = redirectCsv(products)
  assert.deepEqual([...new TextEncoder().encode(template).slice(0, 3)], [239, 187, 191])
  assert.equal(template, sheet(
    ',' + first.id + ',1,0,"图册, ""冬"" · 中文版"',
    ',' + second.id + ',1,0,"<电子书>"',
    ',' + inactive.id + ',0,0,"\' ＝2+1"',
  ))
  const blank = await readRedirectsFile(file(template), products, [saved])
  assert.equal(blank.counts.skipped, 3)
  assert.deepEqual(blank.changes, [])
  const rules = [saved, { path: '/buy/123', productId: inactive.id, enabled: false, version: 9 }]
  const exported = redirectCsv(products, rules)
  assert.equal(exported, sheet(saved.path + ',' + first.id + ',1,5,"图册, ""冬"" · 中文版"',
    '/buy/123,' + inactive.id + ',0,9,"\' ＝2+1"'))
  assert.equal(parse(exported, rules).counts.same, 2)
  for (const symbol of ['=', '+', '-', '@', '−', '＝', '＠', '＋', '－']) {
    const name = '\u200b\n ' + symbol + '1'
    assert(redirectCsv(new Map([[first.id, { ...first, name }]])).includes('"\'   ' + symbol + '1'))
  }
})

test('only actual changes carry the canonical path and four API fields, and the same file can be selected again', () => {
  const slug = '文'.repeat(96)
  const raw = sheet(row('/products/Cafe%CC%81', second, 1, 5), row('/buy/12', inactive, 0),
    row('/products/' + encodeURIComponent(slug)), row(''))
  const plan = parse(raw)
  assert.deepEqual(plan.counts, { add: 2, edit: 1, same: 0, conflict: 0, skipped: 1 })
  assert.deepEqual(plan.changes, [
    { ...saved, productId: second.id },
    { path: '/buy/12', productId: inactive.id, enabled: false, version: 0 },
    { path: '/products/' + slug, productId: first.id, enabled: true, version: 0 },
  ])
  assert(!JSON.stringify(plan).includes('PRIVATE'))
  const updated = plan.changes.map((item) => ({ ...item, version: item.version + 1 }))
  const again = parse(raw, updated)
  assert.equal(again.counts.same, 3)
  assert.deepEqual(again.changes, [])
  const shuffled = 'version,enabled,product_id,product_name,path\n0,1,' + first.id + ',,/buy/42'
  assert.equal(parse(shuffled).changes[0].path, '/buy/42')
})

test('normalized duplicates, stale edits and invalid source or target fields block the entire batch', () => {
  const duplicate = parse(sheet(row('/products/Cafe\u0301'), row('/products/Caf%C3%A9'), row('/buy/8')))
  assert.deepEqual(duplicate.counts, { add: 1, edit: 0, same: 0, conflict: 2, skipped: 0 })
  assert.match(duplicate.items[0].issue, /第 3 行/)
  assert.match(duplicate.items[1].issue, /第 2 行/)
  assert.deepEqual(duplicate.changes, [])
  const invalid = [
    row(saved.path, second), row(saved.path, first, 0, 4), row(saved.path, first, 1, 6), row('/buy/7', first, 1, 1),
    row('/buy/7', inactive), row('/buy/7', { id: 'PRIVATE-unknown' }), row('/buy/7', { id: 'p_' + 'f'.repeat(32) }),
    ...['', '00', '+0', '-1', '1.2', '1e2', '9007199254740992'].map((value) => row('/buy/7', first, 1, value)),
    ...['', 'true', '2', ' 1', '10'].map((value) => row('/buy/7', first, value)),
    ...['/buy/01', '/buy/1/', 'https://PRIVATE.example/buy/1', '//PRIVATE', '/admin', '/orders',
      '/buy/1?code=PRIVATE', '/buy/1#PRIVATE', '/products/a%252Fb', '/products/x%2Fy'].map((path) => row(path)),
  ]
  for (const record of invalid) {
    const plan = parse(sheet(row('/buy/8'), record))
    assert.equal(plan.counts.conflict, 1)
    assert.equal(plan.items[1].line, 3)
    assert.deepEqual(plan.changes, [])
    assert(!JSON.stringify(plan).includes('PRIVATE'))
  }
})

test('400 applies to selected paths and stored rules including disabled ones, and edits still fit at capacity', () => {
  const records = Array.from({ length: 400 }, (_, i) => row('/buy/' + (i + 1), first, 0))
  const plan = parse(sheet(...records, row('')), [])
  assert.equal(plan.changes.length, 400)
  assert.throws(() => parse(sheet(...records, row('/buy/401')), []), /最多导入 400/)
  const full = plan.changes.map((item) => ({ ...item, version: 1 }))
  const edits = records.map((_, i) => row('/buy/' + (i + 1), second, 1, 1))
  assert.equal(parse(sheet(...edits), full).changes.length, 400)
  const overflow = parse(sheet(edits[0], row('/buy/401')), full)
  assert.equal(overflow.counts.conflict, 1)
  assert.match(overflow.items[1].issue, /400 条上限/)
  assert.deepEqual(overflow.changes, [])
})

test('invalid files, unknown columns, broken quoting and excessive bytes fail without echoing the file', async () => {
  const large = { name: 'PRIVATE.csv', size: 1048577, arrayBuffer: () => assert.fail('oversized file read') }
  for (const selected of [large, file(new Uint8Array([0xff])), new File([header], 'PRIVATE.txt')]) {
    await assert.rejects(readRedirectsFile(selected, products, []), MigrationFault)
  }
  for (const raw of ['', header, 'PRIVATE', header.replace('version', 'path'), sheet(row('/buy/1') + ',PRIVATE'),
    sheet('/buy/1,PRIVATE'), sheet('1,"PRIVATE'), sheet('a'.repeat(1201)), '文'.repeat(349526)]) {
    assert.throws(() => parse(raw), (error) => error instanceof MigrationFault && !error.message.includes('PRIVATE'))
  }
})

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.nodes.find((item) => item.attrs.name === name) }
  get tagName() {
    return this.tag.toUpperCase()
  }
  getAttribute(key) {
    return this.attrs[key]
  }
  removeAttribute(key) {
    delete this.attrs[key]
  }
  querySelector(selector) {
    const attr = selector.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.attrs[attr[1]] === attr[2])
    return super.querySelector(selector)
  }
  button(name) {
    return this.querySelectorAll('button').find((node) => node.textContent === name)
  }
  scrollIntoView() {}
}

function browser(t) {
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ document, Node: Control, location: { origin: 'https://books.example' } })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before)
      else delete globalThis[key]
    })
  }
  const synced = []
  const state = { rules: [saved] }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push({ path, method: options.method, body: options.body && JSON.parse(options.body) })
    if (options.method === 'GET') return Response.json({ rules: state.rules })
    return state.response || Response.json({ ok: true, updated: JSON.parse(options.body).rules.length })
  })
  const draw = (demo = false) => redirectsPage({
    data: { products: [...products.values()] }, demo, sync: (...args) => synced.push(args),
  })
  async function open() {
    const view = await draw()
    view.button('批量迁移').events.click()
    const input = view.elements.namedItem('redirectFile')
    const consent = view.elements.namedItem('confirm301')
    const send = view.querySelector('[type=submit]')
    function select(raw) {
      input.files = [file(raw)]
      input.value = input.files[0].name
      return input.events.change()
    }
    function check() {
      consent.checked = true
      consent.events.change()
    }
    return { view, input, consent, send, select, check }
  }
  return { calls, synced, state, draw, open }
}

test('preview is local, reselect clears approval, and one confirmed POST carries only changed rules', async (t) => {
  const { calls, synced, state, open } = browser(t)
  state.rules.push({ ...saved, path: '/buy/43' })
  const { view, input, consent, send, select, check } = await open()
  assert(view.button('下载模板') && view.button('导出规则'))
  assert.equal(send.disabled, true)
  const raw = sheet(row('/buy/42', second), row(saved.path, first, 0, 5), row(''), row('/buy/43'))
  await select(raw)
  assert.equal(input.value, '')
  assert.match(view.querySelector('.redirect-summary').textContent, /新增 1修改 1不变 1冲突 0.*跳过 1/)
  assert.equal(view.querySelectorAll('.redirect-change').length, 3)
  assert.match(view.textContent, /<电子书>.*图册, "冬" · 中文版/)
  assert(!view.querySelector('电子书'))
  assert(!view.textContent.includes('PRIVATE'))
  assert(!view.querySelector('.redirect-changes').querySelector('a'))
  assert.match(view.textContent, /301 永久跳转/)
  assert.equal(send.disabled, true)
  view.submit()
  await setImmediate()
  check()
  assert.equal(send.disabled, false)
  await select(raw)
  assert.equal(consent.checked, false)
  assert.equal(send.disabled, true)
  assert.equal(calls.length, 1)
  check()
  view.submit()
  view.submit()
  await setImmediate()
  assert.deepEqual(calls, [
    { path: '/api/admin/redirects', method: 'GET', body: undefined },
    { path: '/api/admin/redirects/bulk', method: 'POST', body: { rules: [
      { path: '/buy/42', productId: second.id, enabled: true, version: 0 },
      { ...saved, enabled: false },
    ] } },
  ])
  assert.deepEqual(synced, [['discovery/redirects', '已导入 2 条旧商品链接', { redirectPath: '/buy/42' }]])
})

test('malformed stored versions and flags never reach the editor or the export', async (t) => {
  const { state, draw } = browser(t)
  for (const fields of [{ version: '=1+1' }, { version: 0 }, { enabled: '0' }]) {
    state.rules = [{ ...saved, ...fields }]
    await assert.rejects(draw(), { code: 'unavailable' })
  }
})

test('invalid reselect, conflicts, identical rows and demo mode cannot write', async (t) => {
  const { calls, draw, open, state } = browser(t)
  assert(!(await draw(true)).button('批量迁移'))
  const { view, consent, send, select, check } = await open()
  await select(sheet(row('/buy/1')))
  check()
  await select('PRIVATE')
  assert(!view.querySelector('.redirect-summary'))
  assert.match(view.querySelector('[role=alert]').textContent, /五列/)
  assert(!view.textContent.includes('PRIVATE'))
  assert.equal(send.disabled, true)
  assert.equal(consent.checked, false)
  await select(sheet(row('/buy/1'), row(saved.path, second)))
  assert.match(view.querySelector('.redirect-summary').textContent, /冲突 1/)
  assert.match(view.querySelector('.redirect-change').textContent, /第 3 行.*重新导出/)
  assert.equal(consent.disabled, true)
  check()
  view.submit()
  await setImmediate()
  await select(sheet(row(saved.path)))
  assert.match(view.textContent, /不变 1.*无需导入/)
  assert.equal(send.disabled, true)
  view.button('取消').events.click()
  assert(view.button('新增链接'))
  state.rules = []
  const empty = await open()
  assert(!empty.view.button('导出规则'))
  assert(calls.every(({ method }) => method === 'GET'))
})

test('stale server data or an incomplete acknowledgement never reports success or allows a blind retry', async (t) => {
  const { calls, synced, state, open } = browser(t)
  const { view, consent, send, select, check } = await open()
  for (const [response, message] of [
    [Response.json({ error: 'bad_request' }, { status: 400 }), /请检查旧路径/],
    [Response.json({ error: 'conflict' }, { status: 409 }), /刷新后重新核对/],
    [Response.json({ error: 'shop_limit' }, { status: 409 }), /400 条上限/],
    [Response.json({ ok: true, updated: 0 }), /未能确认保存结果/],
  ]) {
    state.response = response
    await select(sheet(row('/buy/9')))
    check()
    view.submit()
    await setImmediate()
    assert.match(view.querySelector('[role=alert]').textContent, message)
    assert.equal(consent.checked, false)
    assert.equal(send.disabled, true)
    assert.equal(view.button('刷新规则').hidden, false)
    view.submit()
    await setImmediate()
  }
  assert.equal(calls.length, 5)
  assert.deepEqual(synced, [])
})
