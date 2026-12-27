import assert from 'node:assert/strict'
import test from 'node:test'
import { buyerRequirements, discardNotice, questionEditor, questionPayload } from '../public/admin/manual-fields.js'
import { productPayload } from '../public/admin/product-editor.js'
import { message } from '../public/admin/values.js'
import { Element } from './basket-browser-fixture.js'
import { merchant, store } from './shop-fixture.js'

class Control extends Element {
  get elements() {
    return { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  }
  querySelectorAll(selector) {
    const match = /^(\w*)\[(\w+)=(\w+)\]$/.exec(selector)
    if (!match) return super.querySelectorAll(selector)
    return this.nodes.filter((node) => (!match[1] || node.tag === match[1]) && node.attrs[match[2]] === match[3])
  }
  setCustomValidity(error) {
    this.validationMessage = error
  }
}

function editor(t, item) {
  globalThis.Node = Control
  globalThis.document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
  }
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
  })
  const form = questionEditor(item)
  const field = (name) => form.elements.namedItem(name)
  const rows = () => form.querySelectorAll('.manual-question')
  const button = (name, index) => (index == null ? form : rows()[index]).querySelectorAll('button')
    .find((node) => node.textContent === name)
  const change = (name, value) => {
    field(name).value = value
    field(name).events.change?.()
  }
  return { form, field, change, button, rows, payload: () => questionPayload(form, item) }
}

const simple = { label: '版式', type: 'text', required: true }
const choices = { label: '语言', type: 'select', required: false, options: ['中文', '英文'] }
const extra = { label: '其他说明', type: 'textarea', required: false }

test('manual question modes keep separate drafts and explicitly clear a previously saved form', (t) => {
  const { form, field, change, payload, rows } = editor(t, { fields: [simple, choices, extra] })
  assert.equal(field('questionMode').value, 'fields')
  assert.equal(field('questionOptions1').value, '中文\n英文')
  assert.deepEqual(payload(), { prompt: '', fields: [simple, choices, extra] })
  change('questionMode', 'prompt')
  change('prompt', ' 哪种语言？ ')
  assert.deepEqual(payload(), { prompt: '哪种语言？', fields: [] })
  assert.match(discardNotice({ fulfillment: 'manual' }, form), /自定义表单/)
  change('questionMode', 'fields')
  assert.equal(rows().length, 3)
  assert.deepEqual(payload(), { prompt: '', fields: [simple, choices, extra] })
  assert.match(discardNotice({ fulfillment: 'manual' }, form), /单个问题/)
  change('prompt', '')
  change('questionType1', 'text')
  assert.equal('options' in payload().fields[1], false)
  assert.match(discardNotice({ fulfillment: 'manual' }, form), /单选选项/)
  change('questionType1', 'select')
  assert.deepEqual(payload().fields[1], choices)
  assert.equal(discardNotice({ fulfillment: 'manual' }, form), '')
})

test('saving manual delivery after changing automatic settings warns only for entered values', (t) => {
  const { form } = editor(t)
  const codes = { value: '' }
  const price = { value: '' }
  const selected = { defaultSelected: true }
  const automatic = { querySelector: (name) => name === '[name=codes]' ? codes : price }
  const product = { elements: { namedItem: () => ({ selectedOptions: [selected] }) } }
  const notice = () => discardNotice({ fulfillment: 'manual' }, form, automatic, product)
  assert.equal(notice(), '')
  selected.defaultSelected = false
  assert.match(notice(), /每单限购/)
  selected.defaultSelected = true
  price.value = '2'
  assert.match(notice(), /分销价/)
  price.value = ''
  codes.value = 'example'
  assert.match(notice(), /库存/)
  codes.readOnly = true
  assert.throws(notice, { code: 'file_pending' })
})

test('new questions support keyboard focus, all optional, reordering and removal down to zero', (t) => {
  const { change, field, rows, button, payload } = editor(t, { prompt: ' 原有提示 ' })
  assert.deepEqual(payload(), { prompt: '原有提示' })
  change('questionMode', 'fields')
  assert.equal(field('questionRequired0').checked, true)
  assert.throws(payload, { code: 'invalid_fields' })
  change('questionLabel0', '第一题')
  field('questionRequired0').checked = false
  for (let i = 1; i < 5; i++) {
    button('添加问题').events.click()
    assert.equal(document.activeElement, field('questionLabel' + i))
    change('questionLabel' + i, '标题 ' + i)
    field('questionRequired' + i).checked = false
  }
  assert.equal(button('添加问题').disabled, true)
  assert(payload().fields.every((item) => !item.required))
  assert(button('上移', 0).disabled && button('下移', 4).disabled)
  change('questionType0', 'select')
  change('questionOptions0', '中文\n英文')
  button('下移', 0).events.click()
  assert.equal(document.activeElement, field('questionLabel1'))
  assert.deepEqual(payload().fields[1], { ...choices, label: '第一题' })
  button('上移', 1).events.click()
  assert.equal(payload().fields[0].label, '第一题')
  for (let i = 4; i >= 0; i--) button('移除', i).events.click()
  assert.equal(document.activeElement, button('添加问题'))
  assert.deepEqual(payload(), { prompt: '', fields: [] })
  change('questionMode', 'prompt')
  assert.deepEqual(payload(), { prompt: '原有提示' })
  change('questionMode', 'fields')
  assert.equal(rows().length, 0)
  button('添加问题').events.click()
  assert.equal(field('questionLabel0').value, '')
  assert.equal(field('questionOptions0').value, '')
})

test('labels and choices normalize before length and duplicate checks, with feedback on each control', (t) => {
  const { change, field, payload } = editor(t, { fields: [simple, choices] })
  change('questionLabel0', ' Cafe\u0301 ')
  change('questionOptions1', ' e\u0301 \r\n 中文 \r\n')
  assert.deepEqual(payload().fields, [
    { ...simple, label: 'Café' }, { ...choices, options: ['é', '中文'] },
  ])
  change('questionLabel1', 'Café')
  assert.throws(payload, { code: 'invalid_fields' })
  assert.match(field('questionLabel1').validationMessage, /重复/)
  change('questionLabel1', '😀'.repeat(24))
  const ten = Array.from({ length: 10 }, (_, i) => String(i).repeat(32))
  change('questionOptions1', ten.join('\n'))
  assert.deepEqual(payload().fields[1].options, ten)
  assert.equal(field('questionLabel1').validationMessage, '')
  for (const value of [' ', 'x'.repeat(49), '字'.repeat(47) + '😀', 'a\tb', 'a\u2028b', 'a\nb', '\ud800']) {
    change('questionLabel0', value)
    assert.throws(payload, { code: 'invalid_fields' })
    assert(field('questionLabel0').validationMessage)
  }
  change('questionLabel0', '版式')
  for (const value of [
    '', 'A', 'A\n   \nB', 'A\n A ', 'é\ne\u0301', 'A\n' + '字'.repeat(33),
    'A\nB\u202e', 'A\nB\u0001', 'A\nVIP-' + 'a'.repeat(20), ten.join('\n') + '\nB',
  ]) {
    change('questionOptions1', value)
    assert.throws(payload, { code: 'invalid_fields' })
    assert(field('questionOptions1').validationMessage)
  }
  change('questionOptions1', 'A\nB')
  assert.equal(payload().fields[1].options.length, 2)
  assert.equal(field('questionOptions1').validationMessage, '')
  for (const [name, value] of [['questionType0', 'number'], ['questionMode', 'other'], ['questionCount', '6']]) {
    const original = field(name).value
    change(name, value)
    assert.throws(payload, { code: 'invalid_fields' })
    change(name, original)
  }
  assert.match(message({ code: 'invalid_fields' }), /买家需求/)
})

test('only manual product requests carry questions and the dashboard round-trips changes and removal', async (t) => {
  const shop = await store(t)
  await shop.open(merchant())
  const fields = [choices, extra]
  const { field, change, button } = editor(t, { fields })
  const model = {
    name: '定制服务', price: '5.25', stockDisplay: 'status', capacity: '', fulfillment: 'manual',
    maxQuantity: '1',
  }
  const form = { elements: { namedItem: (name) => field(name) ?? { value: model[name] ?? '', checked: true } } }
  const create = productPayload(form)
  assert.deepEqual(create.fields, fields)
  assert.equal(create.prompt, '')
  const { id } = await shop.admin('product', create)
  const current = async () => (await shop.dash()).products.find((p) => p.id === id)
  const original = await current()
  assert.deepEqual(original.fields, fields)
  button('上移', 1).events.click()
  await shop.admin('product', productPayload(form, original))
  const updated = await current()
  assert.deepEqual(updated.fields, [extra, choices])
  change('questionMode', 'prompt')
  change('prompt', '目标语言')
  await shop.admin('product', productPayload(form, updated))
  const single = await current()
  assert.equal('fields' in single, false)
  assert.equal(single.prompt, '目标语言')
  model.fulfillment = 'auto'
  change('questionMode', 'fields')
  for (const item of [undefined, { id, source: 'local' }, { id, source: 'dujiao' }, { id, source: 'peer' }]) {
    const result = productPayload(form, item)
    assert.equal('fields' in result || 'prompt' in result, false)
  }
})

test('only settled orders can show a question snapshot, including blanks, line breaks and markup as text', (t) => {
  editor(t)
  const answers = [{ label: '<样式>', value: '第一行\n<strong>示例</strong>' }, { label: '说明', value: '' }]
  for (const state of ['pending', 'partial', 'confirming', 'expired', 'review'])
    assert.equal(buyerRequirements({ answers, state }), null)
  for (const state of ['paid', 'delivered']) {
    const view = buyerRequirements({ state, answers })
    assert.equal(view.querySelector('summary').textContent, '查看买家需求')
    assert.deepEqual(view.querySelectorAll('dt').map((node) => node.textContent), ['<样式>', '说明'])
    assert.deepEqual(view.querySelectorAll('dd').map((node) => node.textContent), [answers[0].value, '未填写'])
    assert.equal(view.querySelectorAll('strong').length, 0)
    assert.equal(view.querySelector('dl').attrs.translate, 'no')
    const legacy = buyerRequirements({ state, prompt: '旧提示', answer: '旧回答' })
    assert.equal(legacy.querySelector('strong').textContent, '旧提示')
    assert.equal(legacy.querySelector('p').textContent, '旧回答')
  }
})
