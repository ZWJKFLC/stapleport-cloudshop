import test from 'node:test'
import assert from 'node:assert/strict'
import { browser, documentFor, rendered } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'
import { fieldAnswer, validManualFields, validOrderAnswers } from '../public/store/model.js'
import { getShop, requestOrder } from '../public/store/api.js'
import { productPage } from '../public/store/product.js'
import { orderPage } from '../public/store/orders.js'
import { placeOrder, receipts } from '../public/store/receipts.js'

const fields = [
  { label: '作品标题', type: 'text', required: true },
  { label: '配色', type: 'select', required: true, options: ['蓝色', '绿色'] },
  { label: '设计备注', type: 'textarea', required: false },
  { label: '格式', type: 'select', required: false, options: ['PNG', 'SVG'] },
]

async function setup(t, custom = fields) {
  const shop = await store(t)
  const firstProduct = local({ name: '封面设计', fulfillment: 'manual', codes: [], fields: custom })
  const { id } = await shop.open(merchant({ firstProduct }))
  const path = '/p/' + id
  return { shop, id, path, ...browser(t, shop) }
}

test('the selected product hydrates only its own canonical fields without a second request', async (t) => {
  const { shop, id, path, calls } = await setup(t, [
    { ...fields[0], label: '  Cafe\u0301 </script>  ' },
    { ...fields[1], options: [' Blanc ', 'Bleu fonce\u0301'] },
  ])
  await shop.admin('product', local({ id, codes: [], group: '封面', variant: 'A' }))
  await shop.admin('product', local({
    codes: [], group: '封面', variant: 'B', fulfillment: 'manual', fields,
  }))
  const doc = await documentFor(shop, path)
  const data = await getShop(path, doc)
  assert.equal(data.products.length, 2)
  const item = data.products[0]
  assert.deepEqual(item.fields, [
    { ...fields[0], label: 'Café </script>' },
    { ...fields[1], options: ['Blanc', 'Bleu foncé'] },
  ])
  assert.deepEqual(item, (await shop.data('/api/shop')).products.find((row) => row.id === id))
  assert.equal(data.products[1].fields, undefined)
  assert.doesNotMatch(doc.getElementById('store-data').textContent, /<|设计备注/)
  assert.doesNotMatch(doc.getElementById('store-schema').textContent, /Café|Blanc|设计备注/)
  const page = productPage(data, id)
  assert.match(page.textContent, /Café <\/script>.*Bleu foncé/)
  assert.equal(page.querySelectorAll('script').length, 0)
  assert.deepEqual(calls, [])
})

test('invalid manual form data is never silently turned into an unversioned or empty order', async (t) => {
  const { shop, path, calls } = await setup(t)
  const doc = await documentFor(shop, path)
  const script = doc.getElementById('store-data')
  const original = JSON.parse(script.textContent)
  const product = original.products[0]
  assert.ok(validManualFields(product))
  assert.ok(validManualFields({ ...product, fields: undefined }))
  const invalid = [
    { version: undefined }, { version: -1 }, { fulfillment: 'auto' }, { prompt: '要求' }, { basket: true },
    { fields: {} }, { fields: [null] }, { fields: [...fields, ...fields] },
    { fields: [fields[0], fields[0]] },
    ...[
      { label: 'x'.repeat(49) }, { label: 'x\ny' }, { type: 'file' }, { required: 'yes' },
      { options: ['x', 'y'] }, { type: 'select' }, { type: 'select', options: ['a', 'a'] },
      { type: 'select', options: ['x'] }, { type: 'select', options: ['y', 'z'.repeat(33)] },
    ].map((change) => ({ fields: [{ ...fields[0], ...change }] })),
  ]
  for (const change of invalid) assert.equal(validManualFields({ ...product, ...change }), false)
  script.textContent = JSON.stringify({ ...original, products: [{ ...product, version: undefined }] })
  assert.deepEqual(await getShop(path, doc), await shop.data('/api/shop'))
  assert.deepEqual(calls.map(({ path }) => path), ['/api/shop'])
})

test('field limits use UTF-16, keep line breaks only in long answers and reject sensitive values', () => {
  const [short, choice, long, optional] = fields
  assert.equal(fieldAnswer(short, '🧵'.repeat(40)), '🧵'.repeat(40))
  assert.equal(fieldAnswer(long, '字'.repeat(240)), '字'.repeat(240))
  assert.equal(fieldAnswer(long, '  A\r\nB\rC  '), 'A\nB\nC')
  assert.equal(fieldAnswer(choice, '蓝色'), '蓝色')
  assert.equal(fieldAnswer(optional, ''), '')
  assert.equal(fieldAnswer(long, '   '), '')
  for (const value of ['🧵'.repeat(41), 'a\nb', ' ', 'a\u2028b']) assert.equal(fieldAnswer(short, value), null)
  for (const value of ['', 'other', null]) assert.equal(fieldAnswer(choice, value), null)
  for (const value of ['字'.repeat(241), 'a\u202eb', 'a\tb', 'wc_' + 'a'.repeat(64), 'VIP-' + 'b'.repeat(20),
    'dj_' + 'c'.repeat(32), '123456:' + 'X'.repeat(22)]) assert.equal(fieldAnswer(long, value), null)
})

test('the checkout quotes without answers, submits them once in field order and stores only the receipt', async (t) => {
  const { shop, id, path, calls, pages, storage } = await setup(t)
  await shop.admin('coupon', { code: 'SAVE', discount: '0.25', limit: 1 })
  const data = await rendered(shop, path)
  const { version } = data.products[0]
  const page = productPage(data, id)
  const [buy] = page.matching('web-code-buy')
  const controls = fields.map((_, i) => page.field('answer-' + i))
  const [short, choice, long, optional] = controls
  assert.equal(page.field('answer'), undefined)
  assert.equal(buy.disabled, true)
  assert.match(page.textContent, /交付需求.*请勿提供.*必填.*选填/)
  assert.deepEqual(controls.map(({ tag }) => tag), ['input', 'select', 'textarea', 'select'])
  assert.deepEqual(controls.map(({ attrs }) => attrs.maxlength), ['80', undefined, '240', undefined])
  assert.deepEqual(controls.map(({ attrs }) => 'required' in attrs), [true, true, false, false])
  for (const { attrs } of controls) {
    assert.equal(attrs.autocomplete, 'off')
    assert.equal(attrs.name, undefined)
    assert.equal(attrs['aria-invalid'], undefined)
    assert.match(attrs['aria-describedby'], /manual-privacy/)
  }
  assert.deepEqual(choice.children.map((child) => child.value), ['', '蓝色', '绿色'])
  await page.submit()
  short.input(' <b>春日</b> ')
  choice.input('not listed')
  assert.equal(choice.attrs['aria-invalid'], 'true')
  await page.submit()
  assert.deepEqual(calls, [])
  page.field('coupon').input('save')
  await page.submit()
  assert.deepEqual(calls, [{
    path: '/api/quote', proof: undefined,
    body: { productId: id, price: '5.25', quantity: 1, coupon: 'SAVE', version },
  }])
  assert.equal(storage.size, 0)
  assert.equal(buy.disabled, true)
  choice.input('绿色')
  long.input('x'.repeat(241))
  assert.equal(buy.disabled, true)
  long.input('  细节一\n细节二  ')
  optional.input('SVG')
  optional.input('')
  assert.equal(buy.disabled, false)
  assert.equal(buy.textContent, '确认 5 USDT 并下单')
  await Promise.all([page.submit(), page.submit()])
  const answers = ['<b>春日</b>', '绿色', '细节一\n细节二', '']
  assert.deepEqual(calls.map((item) => item.path), ['/api/quote', '/api/orders'])
  assert.deepEqual(calls[1].body, { ...calls[0].body, answers, expectedAmount: '5' })
  assert.deepEqual(controls.map(({ value }) => value), ['', '', '', ''])
  assert.equal(storage.size, 1)
  assert.doesNotMatch(JSON.stringify([...storage]), /春日|绿色|细节|SAVE|answer|设计备注/)
  const [receipt] = receipts()
  assert.deepEqual(pages, ['/order/' + receipt.id])
  const order = await requestOrder(receipt)
  assert.equal(order.answer, undefined)
  assert.deepEqual(order.answers, fields.map(({ label }, i) => ({ label, value: answers[i] })))
})

test('an all-optional manual form still submits every blank slot and clears values on navigation', async (t) => {
  const { shop, path, id, calls } = await setup(t, fields.slice(2))
  const page = productPage(await rendered(shop, path), id)
  page.field('answer-0').input('仅在当前页面')
  page.field('answer-1').input('SVG')
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(page.field('answer-0').value, '')
  assert.equal(page.field('answer-1').value, '')
  await page.submit()
  assert.deepEqual(calls[0].body.answers, ['', ''])
  assert.equal(receipts().length, 1)
})

test('a rejected answer remains editable on the page without persisting a draft', async (t) => {
  const { shop, path, id, calls, pages, storage } = await setup(t)
  const page = productPage(await rendered(shop, path), id)
  const short = page.field('answer-0')
  short.input('初稿')
  page.field('answer-1').input('蓝色')
  t.mock.method(shop, 'request', () => Response.json({ error: 'invalid_answer' }, { status: 400 }), { times: 1 })
  await page.submit()
  assert.match(page.textContent, /请核对交付需求中的必填项、字数和选项。/)
  assert.equal(page.matching('web-code-buy')[0].disabled, false)
  assert.equal(short.value, '初稿')
  assert.equal(storage.size, 0)
  assert.deepEqual(pages, [])
  short.input('修订稿')
  await page.submit()
  assert.deepEqual(calls.map(({ path }) => path), ['/api/orders', '/api/orders'])
  assert.deepEqual(calls[1].body.answers, ['修订稿', '蓝色', '', ''])
  assert.equal(short.value, '')
  assert.deepEqual(pages, ['/order/' + receipts()[0].id])
  assert.doesNotMatch(JSON.stringify([...storage]), /初稿|修订稿|蓝色/)
})

test('a form edit blocks a stale submission before reservation and leaves no sensitive draft', async (t) => {
  const { shop, path, id, storage, pages } = await setup(t)
  const page = productPage(await rendered(shop, path), id)
  page.field('answer-0').input('我的作品')
  page.field('answer-1').input('蓝色')
  await shop.admin('product', local({ id, codes: [], fields: [fields[0]] }))
  await page.submit()
  assert.match(page.textContent, /商品信息、价格或优惠已变更.*重新载入/)
  assert.equal(page.matching('web-code-buy')[0].disabled, true)
  assert.equal(storage.size, 0)
  assert.equal(shop.sim.records.size, 0)
  assert.deepEqual(pages, [])
})

test('mixed, missing-version and malformed answer payloads are rejected before storage or network', (t) => {
  const { calls, storage } = browser(t)
  const terms = { productId: 'p_1', quantity: 1, price: '5', version: 1, answers: ['标题'] }
  const sensitive = 'dj_' + 'a'.repeat(32)
  for (const change of [
    { answer: '' }, { answer: 'old' }, { version: undefined }, { version: -1 }, { productId: 'p_basket' },
    { answers: [1] }, { answers: [] }, { answers: Array(6).fill('') }, { answers: ['x'.repeat(241)] },
    { answers: Array(1) }, { answers: [sensitive] }, { answers: ['a\tb'] },
  ]) assert.throws(() => placeOrder({ ...terms, ...change }), { code: 'invalid_answer' })
  const snapshot = { fulfillment: 'manual', answers: [{ label: '标题', value: '文字' }] }
  assert.ok(validOrderAnswers(snapshot))
  assert.equal(validOrderAnswers({ ...snapshot, answers: [{ label: '标题', value: sensitive }] }), false)
  for (const change of [{ answer: 'also' }, { fulfillment: 'auto' }, { answers: [null] }, { answers: ['value'] }])
    assert.equal(validOrderAnswers({ ...snapshot, ...change }), false)
  assert.equal(storage.size, 0)
  assert.deepEqual(calls, [])
})

test('an authenticated order only inserts saved answers after a reveal and removes them on hide', async (t) => {
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const { shop, path, id, calls, storage } = await setup(t)
  const doc = Object.assign(new EventTarget(), document)
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  const { products: [product] } = await rendered(shop, path)
  const answers = ['<b>夏日</b>', '蓝色', '简约风\n竖版', '']
  const result = await placeOrder({ productId: id, price: '5.25', quantity: 1, version: product.version, answers })
  await shop.admin('product', local({ id, codes: [], fields: [{ ...fields[0], label: '新标题' }] }))
  const [receipt] = receipts()
  const order = await requestOrder(receipt)
  assert.equal(result.id, order.id)
  assert.equal(order.answers[0].label, '作品标题')
  const missing = orderPage('o_unknown', null)
  assert.equal(missing.matching('order-answer-reveal').length, 0)
  for (const change of [{ id: 'o_other' }, { productId: 'p_other' }, { proof: '' }, { accessUntil: 0 }]) {
    const wrong = orderPage(order.id, null, { receipt: { ...receipt, ...change }, order })
    assert.equal(wrong.matching('order-answer-reveal').length, 0)
    assert.doesNotMatch(wrong.textContent, /夏日|竖版/)
    window.dispatchEvent(new Event('pagehide'))
  }
  const page = orderPage(order.id, null, { receipt, order })
  const [button] = page.matching('order-answer-reveal')
  Object.defineProperty(button, 'isConnected', { get: () => page.nodes.includes(button) })
  const hidden = () => {
    assert.equal(page.matching('order-answer').length, 0)
    assert.doesNotMatch(page.textContent, /作品标题|夏日|蓝色|竖版|新标题/)
  }
  hidden()
  assert.equal(button.attrs['aria-expanded'], 'false')
  button.events.click()
  assert.equal(button.attrs['aria-expanded'], 'true')
  const [shown] = page.matching('order-answer')
  assert.equal(shown.attrs['data-nosnippet'], '')
  assert.equal(shown.matching('order-answer-0')[0].textContent, '作品标题<b>夏日</b>')
  assert.equal(shown.matching('order-answer-1')[0].textContent, '配色蓝色')
  assert.equal(shown.matching('order-answer-2')[0].textContent, '设计备注简约风\n竖版')
  assert.equal(shown.matching('order-answer-3')[0].textContent, '格式未填写')
  for (const tag of ['input', 'textarea', 'select', 'button', 'b']) assert.equal(shown.querySelectorAll(tag).length, 0)
  button.events.click()
  hidden()
  button.events.click()
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  hidden()
  assert.deepEqual(calls.map(({ path }) => path), ['/api/orders', '/api/order'])
  assert.doesNotMatch(JSON.stringify([...storage]), /夏日|蓝色|竖版|answer/)
})
