import assert from 'node:assert/strict'
import test from 'node:test'
import { one } from '../src/basic.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'

const opt = { label: '语言', type: 'select', required: true, options: ['中文', 'English'] }
const note = { label: '附注', type: 'textarea', required: false }
const title = { label: '项目', type: 'text', required: true }
const fields = [title, opt, note]
const answers = ['PRIVATE-FORM', '中文', '修订\n再版']
const response = fields.map(({ label }, i) => ({ label, value: answers[i] }))
const page = (data) => local({ fulfillment: 'manual', codes: [], fields, ...data })

async function setup(t, input) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: page({ capacity: 4, ...input }) }))
  const product = async () => (await s.dash()).products.find((p) => p.id === id)
  const { version } = await product()
  const buyer = proof()
  return { s, id, product, version, buyer, body: purchase(id, { version, answers, expectedAmount: '5.25' }) }
}

test('manual fields validate type, names, options and normalization before the first publish or edit', async (t) => {
  const { s, id, product, version } = await setup(t)
  const submit = (value) => s.request('/api/admin/product', value, 'admin')
  for (const invalid of [
    [null], [true], {}, null, [title, opt, note, title, opt, note], [title, title],
    [{ ...title, type: 'password' }], [{ ...title, required: 1 }], [{ ...title, label: 'a'.repeat(49) }],
    [{ ...title, label: '第一\n第二' }], [{ ...title, label: ' ' }], [{ ...title, extra: 0 }],
    [{ ...title, options: [] }], [{ ...opt, options: [''] }], [{ ...opt, options: ['a', 'a '] }],
    [{ ...opt, options: ['é', 'e\u0301'] }], [{ ...opt, options: Array(11).fill('x') }],
    [{ ...opt, options: ['x', 'y'.repeat(33)] }], [{ ...opt, options: ['x', 'VIP-' + 'A'.repeat(20)] }],
    [opt, { ...note, label: ' 语言' }], [{ ...title, label: 'abc\u202Etest' }],
  ]) await error(submit(page({ id, fields: invalid })), 400, 'invalid_fields')
  await error(submit(page({ id, prompt: 'Single' })), 400, 'invalid_fields')
  await error(submit(local({ fields })), 400, 'invalid_fields')
  assert.equal((await product()).version, version)
  await s.admin('product', page({ id, fields: [{ ...opt, label: ' Cafe\u0301 ', options: [' A ', 'B'] }] }))
  assert.deepEqual((await product()).fields, [{ ...opt, label: 'Café', options: ['A', 'B'] }])
  await s.admin('product', local({ id, codes: [], price: '6' }))
  assert.equal((await product()).fields[0].label, 'Café')
  await s.admin('product', page({ id, fields: [], prompt: '选一个' }))
  assert.equal((await product()).prompt, '选一个')
  assert.equal((await product()).fields, undefined)
  const order = await s.order(proof(), purchase(id, { answer: 'A' }))
  assert.equal(order.answer, 'A')
  assert.equal('answers' in order, false)
})

test('invalid, missing or excess answers do not reserve a slot or start payment', async (t) => {
  const { s, id, body, product, buyer } = await setup(t)
  const submit = (change) => s.request('/api/orders', { ...body, ...change }, buyer)
  for (const value of [
    null, undefined, [], {}, 'not an array', answers.slice(1), [...answers, 'more'], [null, '中文', ''],
    ['x', 1, ''], [' ', '中文', ''], ['x', '', ''], ['x', 'other', ''], ['a\nb', '中文', ''],
    ['A'.repeat(64), '中文', ''], ['VIP-' + 'f'.repeat(20), '中文', ''], ['x', '中文', 'd\u202E'],
    ['x', '中文', 'y'.repeat(241)], ['x'.repeat(81), '中文', ''],
  ]) await error(submit({ answers: value }), 400, 'invalid_answer')
  for (const change of [{ version: undefined }, { answer: 'sample' }, { answer: '' }])
    await error(submit(change), 400, 'invalid_answer')
  await error(submit({ version: body.version + 1 }), 409, 'price_changed')
  assert.equal((await s.data('/api/quote', purchase(id, { version: body.version }))).amount, '5.25')
  assert.equal((await product()).stock, 4)
  assert.equal(s.sim.records.size, 0)
  const auto = await s.admin('product', local())
  const saved = (await s.dash()).products.find((p) => p.id === auto.id)
  await error(submit({ productId: auto.id, version: saved.version }), 400, 'invalid_answer')
  const blank = await s.order(buyer, { ...body, answers: ['  A ', 'English', '   '] })
  assert.deepEqual(blank.answers.map(({ value }) => value), ['A', 'English', ''])
})

test('answer snapshots stay encrypted, bound to the original proof and version, and out of reports and public pages', async (t) => {
  const { s, id, body, buyer, version } = await setup(t)
  const row = await s.order(buyer, { ...body, answers: [' PRIVATE-FORM ', '中文', '修订\r\n再版'] })
  assert.deepEqual(row.answers, response)
  assert.equal((await s.order(buyer, body)).id, row.id)
  assert.equal('answers' in await s.details(row.id), false)
  const db = await one(s.env.DB, 'SELECT * FROM manual_orders WHERE order_id=?', row.id)
  assert.ok(db.answer)
  assert.deepEqual(JSON.parse(db.fields), fields)
  assert.doesNotMatch(JSON.stringify(db), /PRIVATE-FORM|修订/)
  await s.admin('product', page({ id, fields: [note] }))
  await error(s.request('/api/orders', body, proof()), 409, 'price_changed')
  const replay = (change) => s.request('/api/orders', { ...body, ...change }, buyer)
  for (const change of [{ answers: ['A', '中文', ''] }, { version: version + 1 }, { answers: undefined }])
    await error(replay(change), 409, 'conflict')
  assert.deepEqual((await s.order(buyer, body)).answers, response)
  assert.equal(s.sim.records.size, 1)
  s.sim.fund(row.address)
  s.sim.step()
  await s.refresh(buyer)
  assert.deepEqual((await s.details(row.id)).answers, response)
  assert.equal((await s.lookup(buyer)).state, 'paid')
  assert.equal((await s.request('/api/admin/orders/' + row.id + '/deliver', { key: s.key, content: '已完成' }, 'admin')).status, 200)
  const result = await s.lookup(buyer)
  assert.deepEqual(result.answers, response)
  assert.equal(result.delivery, '已完成')
  for (const path of ['/', '/p/' + id, '/api/shop', '/llms.txt', '/sitemap.xml',
    '/api/admin/dashboard', '/api/admin/orders', '/api/admin/reports/orders.csv']) {
    const view = await s.request(path, undefined, path.startsWith('/api/admin') ? 'admin' : undefined)
    assert.equal(view.status, 200, path)
    assert.doesNotMatch(await view.text(), /PRIVATE-FORM|修订|已完成/)
  }
})

test('only the selected product page embeds the public field definitions and labels are escaped', async (t) => {
  const label = '</script><script>alert(1)</script>'
  const { s, id } = await setup(t, { fields: [{ ...title, label }] })
  const html = await (await s.request('/p/' + id)).text()
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert(!html.includes(label))
  assert(!(await (await s.request('/')).text()).includes('alert(1)'))
  assert.equal((await s.data('/api/shop')).products[0].fields[0].label, label)
})

test('five long optional multiline answers fit the original request limit and retries never reserve twice', async (t) => {
  const topics = Array.from({ length: 5 }, (_, i) => ({ ...note, label: 'Topic ' + i }))
  const { s, body, buyer, product } = await setup(t, { fields: topics })
  const long = { ...body, answers: Array(5).fill('字'.repeat(240)) }
  const [left, right] = await Promise.all([s.order(buyer, long), s.order(buyer, long)])
  assert.equal(left.id, right.id)
  assert.equal(left.answers[4].value.length, 240)
  assert.equal((await product()).stock, 3)
})
