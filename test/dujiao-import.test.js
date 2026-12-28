import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { dujiaoImport } from '../public/admin/dujiao-import.js'
import { Element } from './basket-browser-fixture.js'

const header = 'id,secret,status,product_id,sku_id,order_id,batch_id,created_at'
const available = '1,fixture-first,available,90,7,,2,2026'
const skipped = [
  '2,fixture-hold,reserved,90,7,,2,2026',
  '3,fixture-used,used,42,1,,2,2026',
  '4,fixture-order,available,3,1,19,2,2026',
  '5,fixture-unknown,other,42,1,,2,2026',
]
const next = '6,fixture-next,available,90,0,,2,2026'
const csv = (...rows) => new File([[header, ...rows].join('\r\n')], 'fixture-filename.csv')

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.nodes.find((n) => n.attrs.name === name) }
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
    if (selector === '[type=submit]') return this.nodes.find((n) => n.attrs.type === 'submit')
    if (selector === '[role=alert]') return this.nodes.find((n) => n.attrs.role === 'alert')
    return super.querySelector(selector)
  }
  scrollIntoView() {}
}

function setup(t, products = [], demo = false) {
  const reviews = []
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ document, Node: Control })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  const request = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected outgoing request'))
  t.after(() => assert.equal(request.mock.callCount(), 0))
  const view = dujiaoImport({ demo, data: { products } }, (groups) => reviews.push(groups))
  const input = view.field('dujiao-file')
  const choose = (file) => {
    input.files = [file]
    input.value = file.name
    return input.events.change()
  }
  const fill = (name, value) => {
    const field = view.elements.namedItem(name)
    field.value = value
    field.events.input?.()
    view.field('dujiao-map').events.input()
  }
  const preview = async () => {
    view.submit()
    await setImmediate()
  }
  return { view, input, choose, reviews, fill, preview }
}

function noSecrets(view) {
  assert.doesNotMatch(view.textContent, /fixture-/)
  for (const node of view.nodes) assert.doesNotMatch(JSON.stringify([node.attrs, node.value]), /fixture-/)
}

test('Dujiao import keeps the CSV local and passes only explicitly mapped available groups to review', async (t) => {
  const { view, input, choose, reviews, fill, preview } = setup(t)
  assert.equal(input.attrs.accept, '.csv')
  assert.equal(view.querySelector('a').attrs.href, '#products/migration')
  assert(view.textContent.includes(header))
  assert.match(view.textContent, /先停止旧店.*出库.*available.*order_id.*六列/)
  await choose(csv(available, ...skipped, next, '7,"fixture-, ""last""",available,90,7,,2,2026'))
  assert.equal(input.value, '')
  assert.equal(view.querySelectorAll('.dujiao-group').length, 2)
  assert.match(view.textContent, /总行数7已跳过4商品规格2可用卡密3/)
  assert.match(view.textContent, /已占用 1.*已使用 1.*已关联订单 1.*状态不明 1/)
  assert.equal(view.elements.namedItem('sku0').value, 'dj-90-7')
  assert.equal(view.elements.namedItem('sku1').value, 'dj-90-0')
  for (const key of ['name0', 'price0', 'name1', 'price1']) {
    assert.equal(view.elements.namedItem(key).value, '')
    assert.equal(view.elements.namedItem(key).attrs.required, '')
  }
  assert.equal(reviews.length, 0)
  noSecrets(view)
  fill('sku0', 'my-new-sku')
  fill('name0', ' 春季券 ')
  fill('price0', '3.2500')
  fill('category0', '券')
  fill('description0', '第一行\n第二行')
  fill('name1', '冬季券')
  fill('price1', '1')
  await preview()
  assert.deepEqual(reviews, [[
    {
      sku: 'my-new-sku', name: '春季券', price: '3.25', category: '券', description: '第一行\n第二行',
      codes: ['fixture-first', 'fixture-, "last"'], lines: [2, 8],
    },
    {
      sku: 'dj-90-0', name: '冬季券', price: '1', category: '', description: '',
      codes: ['fixture-next'], lines: [7],
    },
  ]])
  noSecrets(view)
})

test('reusing an exact previous local SKU is opt-in and changing SKU clears stale imported values', async (t) => {
  const product = {
    source: 'local', migrationSku: 'dj-90-7', name: '<b>旧券</b>', price: '8.9',
    category: '月券', description: '已迁入商品',
  }
  const { view, choose, fill, preview, reviews } = setup(t, [
    product, { ...product, source: 'remote', migrationSku: 'other' },
  ])
  await choose(csv(available))
  const fields = () => ['name', 'price', 'category', 'description'].map((key) => view.elements.namedItem(key + '0').value)
  assert.deepEqual(fields(), ['', '', '', ''])
  assert(!view.querySelector('b'))
  view.querySelector('.dujiao-reuse').events.click()
  assert.deepEqual(fields(), [product.name, product.price, product.category, product.description])
  fill('name0', '手动改名')
  fill('sku0', 'other')
  assert(!view.querySelector('.dujiao-reuse'))
  assert.deepEqual(fields(), ['手动改名', '', '', ''])
  fill('sku0', 'dj-90-7')
  assert.deepEqual(fields(), ['手动改名', '', '', ''])
  view.querySelector('.dujiao-reuse').events.click()
  await preview()
  assert.equal(reviews[0][0].category, product.category)
  assert.equal(reviews[0][0].price, product.price)
})

test('duplicate cards and unexpected files show safe errors, and no eligible rows allow only reselect', async (t) => {
  const { view, choose, input, reviews } = setup(t)
  const drop = view.querySelector('.migration-drop')
  await drop.events.drop({ preventDefault() {}, dataTransfer: { files: [csv(available), csv(next)] } })
  assert.match(view.textContent, /一次选择一个/)
  await choose(new File(['fixture-random'], 'fixture-invalid.csv'))
  assert.match(view.querySelector('[role=alert]').textContent, /八列/)
  await choose(csv(available, '2,fixture-first,used,90,7,,2,2026'))
  assert.match(view.querySelector('[role=alert]').textContent, /重复/)
  assert(!view.field('dujiao-map'))
  noSecrets(view)
  await choose(csv(...skipped))
  assert.match(view.textContent, /已跳过4商品规格0可用卡密0.*没有符合条件/)
  assert(!view.field('dujiao-map'))
  view.querySelector('button').events.click()
  assert(view.field('dujiao-file'))
  assert.notEqual(view.field('dujiao-file'), input)
  assert.equal(reviews.length, 0)
  noSecrets(view)
})

test('invalid price and duplicate destination SKU can be corrected before review', async (t) => {
  const { view, choose, fill, preview, reviews } = setup(t)
  await choose(csv(available, next))
  fill('name0', '春季券')
  fill('price0', '0.099999')
  fill('name1', '秋季券')
  fill('price1', '4')
  await preview()
  assert.match(view.querySelector('[role=alert]').textContent, /第 2 行.*USDT/)
  fill('price0', '6.25')
  fill('sku1', 'dj-90-7')
  await preview()
  assert.match(view.querySelector('[role=alert]').textContent, /不同的本店 SKU/)
  assert.equal(reviews.length, 0)
  fill('sku1', 'shop-2')
  assert.equal(view.querySelector('[role=alert]').textContent, '')
  await preview()
  assert.equal(reviews.length, 1)
  assert.equal(reviews[0][1].name, '秋季券')
  noSecrets(view)
})

test('detached screens ignore late file reads', async (t) => {
  const { view, choose, input } = setup(t)
  const pending = choose(csv(available))
  input.isConnected = false
  await pending
  assert(!view.field('dujiao-map'))
  assert.equal(input.value, '')
})

test('demo stores cannot select a file', (t) => {
  const { view, input } = setup(t, [], true)
  assert(!input)
  assert(!view.querySelector('form'))
  assert.match(view.textContent, /演示店/)
})
