import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { costAmount, costPlan, costProducts, costSettings } from '../public/admin/costs.js'
import { paymentChannels, profitCSV, profitSummary } from '../public/admin/margin.js'
import { reports } from '../public/admin/reports.js'
import { Element } from './basket-browser-fixture.js'

const product = (n, extra) => ({
  id: 'p_' + n.toString(16).padStart(32, '0'), name: '商品 ' + n, group: '图集', variant: null,
  category: '其他', price: '1.8', unitCost: null, version: n, productVersion: 100 + n, ...extra,
})
const line = {
  productId: product(1).id, name: '电子书', variant: '年版', quantity: 3,
  sales: '123456789.000000000000000001', cost: '123456789.25', gross: '-0.249999999999999999',
}

test('unit costs distinguish zero from missing, normalize decimals and enforce exact six-place bounds', () => {
  assert.equal(costAmount(''), null)
  for (const [value, expected] of [
    ['0', '0'], ['0.000000', '0'], ['0.000001', '0.000001'], [' 12.500 ', '12.5'],
    ['999999.999999', '999999.999999'], ['1000000.000000', '1000000'],
  ]) assert.equal(costAmount(value), expected)
  for (const raw of [null, 0, '-1', '1e2', '00.1', '+0', '.1', '0.', '0.0000001', '1000000.000001', '1000001'])
    assert.equal(costAmount(raw), undefined)
})

test('cost lists reject missing values, invalid revisions and duplicate product IDs before editing', () => {
  const p = product(0)
  for (const items of [
    null, [null], [p, p], [product(1, { id: '../costs' })], [product(1, { unitCost: undefined })],
    [product(1, { unitCost: '' })], [product(1, { unitCost: 0 })], [product(1, { version: -1 })],
    [product(1, { productVersion: '0' })], [product(1, { version: Number.MAX_SAFE_INTEGER })],
  ]) assert.throws(() => costProducts(items), { code: 'unavailable' })
})

test('only changed products and both revisions enter a batch of one to fifty valid edits', () => {
  const products = costProducts(Array.from({ length: 52 }, (_, i) =>
    product(i, { unitCost: i < 2 ? '1.25' : null, description: 'PRIVATE' })))
  const drafts = new Map([[products[0].id, '1.2500'], [products[2].id, '']])
  assert.equal(costPlan(products, drafts).ready, false)
  drafts.set(products[1].id, '')
  drafts.set(products[2].id, '0')
  assert.deepEqual(costPlan(products, drafts), {
    count: 2, invalid: [], ready: true,
    items: [
      { id: products[1].id, version: 1, productVersion: 101, unitCost: null },
      { id: products[2].id, version: 2, productVersion: 102, unitCost: '0' },
    ],
  })
  for (const p of products.slice(3, 51)) drafts.set(p.id, '0.999999')
  assert.equal(costPlan(products, drafts).ready, true)
  drafts.set(products[51].id, '1')
  assert.equal(costPlan(products, drafts).ready, false)
  drafts.delete(products[51].id)
  drafts.set(products[1].id, '-1')
  assert.equal(costPlan(products, drafts).ready, false)
  assert.deepEqual(costPlan(products, drafts).invalid, [products[1].id])
})

test('product CSV keeps signed 18-place amounts numeric and neutralizes spreadsheet expressions in text', () => {
  const csv = profitCSV([{ ...line, name: '  \t＋1,"书"\n第二行', variant: '\u200b=1+1', proof: 'PRIVATE' }])
  assert(csv.startsWith('\ufeff商品 ID,商品名称,规格,数量,折后销售额 (USDT),成本 (USDT),毛利 (USDT)\r\n'))
  assert.equal(csv.split('\r\n').length, 3)
  assert(csv.includes(`"'   ＋1,""书"" 第二行","' =1+1","3","123456789.000000000000000001","123456789.25","-0.249999999999999999"`))
  assert(!csv.includes('PRIVATE'))
  for (const prefix of ['-', '−', '＝', '@', '+', '\ufeff\u202e=']) {
    const row = profitCSV([{ ...line, name: prefix + 'SUM(1)' }]).split('\r\n')[1]
    assert(row.startsWith('"' + line.productId + `","'`))
  }
  for (const gross of ['-1+1', '\n-1', '=1', '-1.0000000000000000001', -1])
    assert.throws(() => profitCSV([{ ...line, gross }]), { code: 'unavailable' })
})

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  get tagName() { return this.tag.toUpperCase() }
  getAttribute(name) { return this.attrs[name] }
  removeAttribute(name) { delete this.attrs[name] }
  scrollIntoView() {}
  querySelector(selector) {
    const field = /^\[(\w+)=(\w+)\]$/.exec(selector)
    if (field) return this.nodes.find((node) => node.attrs[field[1]] === field[2])
    return super.querySelector(selector)
  }
  button(name) {
    return this.nodes.find((node) => node.tag === 'button' && node.textContent === name)
  }
  click() {
    return this.events.click({ currentTarget: this })
  }
}

function browser(t) {
  globalThis.Node = Control
  globalThis.document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
  })
}

test('conversion percentages use filtered orders for each payment mode, with no empty modes', (t) => {
  browser(t)
  const filters = new URLSearchParams({ status: 'delivered' })
  assert.equal(paymentChannels([], filters), null)
  const view = paymentChannels([
    { mode: 'direct', orders: 3, issued: 2, verified: 1, delivered: 0, sales: '123.45' },
    { mode: 'delegated', orders: 5000, issued: 4999, verified: 1, delivered: 1, sales: '1' },
  ], filters)
  assert.match(view.textContent, /钱包直连.*成交额 123.45 USDT.*66.67%.*33.33%.*0%/)
  assert.match(view.textContent, /自托管或第三方委托.*99.98%.*0.02%.*全部状态/)
  assert.doesNotMatch(view.textContent, /官方托管/)
  assert.equal(view.querySelectorAll('progress').length, 8)
})

test('profit separates incomplete and foreign costs and does not imply zero margin without coverage', (t) => {
  browser(t)
  const profit = {
    delivered: 3, covered: 1, missing: 1, foreign: 1, sales: line.sales, cost: line.cost, gross: line.gross,
    commission: '1', afterCommission: '-1.249999999999999999', products: [line],
  }
  const view = profitSummary(profit, new URLSearchParams(), (p) => '#reports?product=' + p.productId)
  assert.match(view.textContent, /已交付 3 笔.*计入毛利 1 笔.*缺少成本 1 笔.*非 USDT 上游 1 笔/)
  assert.match(view.textContent, /扣佣后毛利-1\.249999999999999999.*预计推广佣金 1 USDT.*未扣链费/)
  assert.match(view.querySelector('.margin-product').textContent, /电子书 · 年版.*3 件.*123,456,789.*-0\.249999999999999999/)
  assert.equal(view.querySelector('a').attrs.href, '#reports?product=' + line.productId)
  const missing = profitSummary({ ...profit, products: [], covered: 0, missing: 2 })
  assert.match(missing.textContent, /暂无可计算毛利的订单/)
  assert.doesNotMatch(missing.textContent, /导出毛利 CSV|预计推广佣金 1 USDT/)
})

test('empty reports load costs only on request, retain edits across search and pages, and clear on success', async (t) => {
  browser(t)
  const items = Array.from({ length: 9 }, (_, i) => product(i, i === 8 ? { category: '画册', unitCost: '1' } : {}))
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method, options.body && JSON.parse(options.body)])
    if (url === '/api/admin/reports')
      return Response.json({ filters: { from: '2026-02-02', to: '2026-02-02' }, totals: { orders: 0 } })
    assert.equal(url, '/api/admin/costs')
    return Response.json(options.method === 'GET' ? { items } : { ok: true, updated: 2 })
  })
  const view = await reports({ params: new URLSearchParams(), data: { products: [] } })
  assert.equal(calls.length, 1)
  await view.button('设置本店成本').click()
  const form = view.field('report-costs')
  const input = () => form.nodes.filter((node) => node.attrs.name === 'unitCost')
  const search = (value) => form.querySelector('[name=costSearch]').events.input({ target: { value } })
  const save = form.button('保存成本')
  assert.equal(input().length, 8)
  assert.equal(save.disabled, true)
  input()[0].input('-1')
  assert.equal(save.disabled, true)
  assert.match(form.textContent, /最多 6 位小数/)
  input()[0].input('0')
  form.button('下一页').click()
  assert.equal(input().length, 1)
  input()[0].input('')
  search('画册')
  assert.equal(input().length, 1)
  assert.equal(input()[0].value, '')
  search(items[0].id.toUpperCase())
  assert.equal(input()[0].value, '0')
  assert.equal(save.disabled, false)
  form.submit()
  await setImmediate()
  assert.deepEqual(calls.slice(1), [
    ['/api/admin/costs', 'GET', undefined],
    ['/api/admin/costs', 'POST', { items: [
      { id: items[0].id, version: 0, productVersion: 100, unitCost: '0' },
      { id: items[8].id, version: 8, productVersion: 108, unitCost: null },
    ] }],
  ])
  assert(!view.field('report-costs'))
})

test('conflicts and incomplete responses preserve the entire draft and block another submit until reload', async (t) => {
  browser(t)
  const items = [product(0), product(1)]
  const replies = [Response.json({ error: 'conflict' }, { status: 409 }), Response.json({ ok: true, updated: 1 })]
  const fetch = t.mock.method(globalThis, 'fetch', async (_, { method }) =>
    method === 'GET' ? Response.json({ items }) : replies.shift())
  for (const text of [/整批未保存/, /未收到完整结果/]) {
    const { open, content } = costSettings({})
    await open.click()
    const inputs = () => content.nodes.filter((node) => node.attrs.name === 'unitCost')
    inputs().forEach((input, i) => input.input(String(i)))
    content.submit()
    await setImmediate()
    assert.match(content.textContent, text)
    assert.deepEqual(inputs().map((input) => input.value), ['0', '1'])
    assert.equal(content.button('保存成本').disabled, true)
    assert.equal(content.button('重新读取').hidden, false)
    content.submit()
    await setImmediate()
  }
  assert.equal(fetch.mock.callCount(), 4)
})
