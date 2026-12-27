import assert from 'node:assert/strict'
import test from 'node:test'
import { one, run, WEEK } from '../src/basic.js'
import { error, hash, local, merchant, proof, purchase, raw, store } from './shop-fixture.js'

const prompt = '希望使用哪种配色？'
const answer = 'PRIVATE-BUYER-ANSWER'
const instructions = '下载后请解压\nPRIVATE-INSTRUCTIONS'
const content = '已按要求完成\nPRIVATE-DELIVERY'
const listing = (extra) => local({
  name: '封面设计', fulfillment: 'manual', codes: [], group: '设计', variant: '定制',
  capacity: 1, prompt, instructions, ...extra,
})

async function setup(t, extra, options) {
  const s = await store(t, { options })
  const { id } = await s.open(merchant({ firstProduct: listing(extra) }))
  const buyer = proof()
  const body = purchase(id, { answer })
  const product = async () => (await s.dash()).products.find((p) => p.id === id)
  const edit = (fields) => local({ id, name: '封面设计', codes: [], ...fields })
  const submit = (fields) => s.request('/api/admin/product', edit(fields), 'admin')
  const reserve = () => s.order(buyer, body)
  const queue = async () => (await s.admin('orders?filter=manual')).orders
  return { s, id, product, edit, submit, buyer, body, reserve, queue }
}

const deliveryPath = (id) => '/api/admin/orders/' + id + '/deliver'
const deliver = (s, id, fields) => s.request(deliveryPath(id), { key: s.key, content, ...fields }, 'admin')
const checkStock = (p, stock, held, sold) =>
  assert.deepEqual([p.stock, p.held, p.sold], [stock, held, sold])

function beforeNextBatch(s, action) {
  const db = s.env.DB
  const batch = db.batch
  db.batch = async (statements) => {
    db.batch = batch
    await action()
    return batch(statements)
  }
}

test('manual products never accept codes, wholesale pricing, quantity tiers or a fulfillment change', async (t) => {
  const { s, id, product, submit } = await setup(t)
  for (const fields of [{ codes: ['reserved'] }, { wholesale: '1' }]) {
    await error(s.request('/api/admin/product', listing(fields), 'admin'), 400, 'invalid_manual')
    await error(submit(fields), 400, 'invalid_manual')
  }
  for (const fields of [
    { fulfillment: 'auto' }, { maxQuantity: 2 }, { prompt: 'first\nsecond' }, { prompt: 'x'.repeat(81) },
    { capacity: 1.5 }, { capacity: -1 }, { capacity: 1000000 }, { capacity: 2 },
  ]) await error(submit(fields), 400, 'bad_request')
  await error(s.request('/api/admin/stock', { id, codes: ['reserved'] }, 'admin'), 400, 'bad_request')
  const tier = { productId: id, tiers: [{ quantity: 2, price: '4' }] }
  await error(s.request('/api/admin/tiers', tier, 'admin'), 404, 'not_found')
  const two = purchase(id, { quantity: 2, answer })
  await error(s.request('/api/quote', two), 409, 'quantity_limit')
  await error(s.request('/api/orders', two, proof()), 409, 'quantity_limit')
  await assert.rejects(run(s.env.DB, 'UPDATE products SET wholesale=1 WHERE id=?', id), /invalid_manual/)
  await assert.rejects(run(s.env.DB,
    'INSERT INTO codes(product,fingerprint,sealed) VALUES(?,?,?)', id, 'unused', 'unused'), /invalid_manual/)
  const auto = await s.admin('product', local())
  await error(submit({ id: auto.id, fulfillment: 'manual' }), 400, 'bad_request')
  await error(submit({ id: auto.id, capacity: 1 }), 400, 'bad_request')
  await error(s.request('/api/orders', purchase(auto.id, { answer }), proof()), 400, 'invalid_answer')
  assert.equal((await product()).maxQuantity, 1)
  checkStock(await product(), 1, 0, 0)
  assert.equal(s.sim.records.size, 0)
})

test('a prompt is required at checkout only when configured, and clearing it preserves manual delivery', async (t) => {
  const { s, id, product, edit, buyer, body } = await setup(t, { capacity: null })
  const version = (await product()).version
  assert.equal((await s.data('/api/quote', purchase(id))).amount, '5.25')
  for (const value of [undefined, null, '   '])
    await error(s.request('/api/orders', purchase(id, { answer: value }), buyer), 400, 'invalid_answer')
  for (const value of ['x'.repeat(241), 123, ['blue']])
    await error(s.request('/api/orders', purchase(id, { answer: value }), buyer), 400, 'bad_request')
  await s.admin('product', edit({ prompt: '', instructions: '', group: '', variant: '' }))
  const p = await product()
  assert.equal(p.fulfillment, 'manual')
  assert.equal(p.prompt, '')
  assert.equal('instructions' in p, false)
  assert.equal('hasInstructions' in p, false)
  checkStock(p, null, 0, 0)
  await error(s.request('/api/orders', { ...body, version }, buyer), 409, 'price_changed')
  await error(s.request('/api/orders', body, buyer), 400, 'invalid_answer')
  const row = await s.order(buyer, purchase(id))
  const second = await s.order(proof(), purchase(id))
  assert.notEqual(row.address, second.address)
  checkStock(await product(), null, 2, 0)
  s.sim.fund(row.address)
  s.sim.step()
  assert.equal((await s.refresh(buyer)).state, 'paid')
  assert.equal((await deliver(s, row.id)).status, 200)
  const result = await s.lookup(buyer)
  assert.equal(result.fulfillment, 'manual')
  assert.equal(result.delivery, content)
  assert.deepEqual(result.codes, [])
  for (const field of ['answer', 'prompt', 'instructions', 'group', 'variant']) assert.equal(field in result, false)
  s.sim.step(second.expiresAt - s.sim.clock())
  await s.admin('orders/' + second.id + '/refresh', {})
  checkStock(await product(), null, 0, 1)
})

test('only one buyer reserves the last manual slot and empty expiry restores it just once while paused', async (t) => {
  const { s, id, product, edit, body } = await setup(t, { stockDisplay: 'status' })
  await s.admin('coupon', { code: 'SAVE', discount: '0.25', limit: 2 })
  const terms = { ...body, coupon: 'SAVE', expectedAmount: '5' }
  const keys = [proof(), proof()]
  const results = await Promise.all(keys.map((key) => s.request('/api/orders', terms, key)))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  await error(results.find((r) => !r.ok), 409, 'out_of_stock')
  const winner = keys[results.findIndex((r) => r.ok)]
  const other = keys.find((key) => key !== winner)
  const pending = await s.lookup(winner)
  assert.equal(pending.amount, '5')
  checkStock(await product(), 0, 1, 0)
  assert.equal((await s.data('/api/shop')).products[0].stock, 0)
  assert.equal((await s.dash()).coupons[0].used, 1)
  assert.equal((await one(s.env.DB, 'SELECT count(*) AS n FROM manual_orders')).n, 1)
  assert.equal(s.sim.records.size, 1)
  await error(s.request('/api/order', undefined, other), 404, 'not_found')
  await s.admin('shop', merchant({ open: false }))
  await s.admin('product', edit({ active: false }))
  s.sim.step(pending.expiresAt - s.sim.clock())
  await Promise.all([s.tick(), s.refresh(winner), s.admin('orders/' + pending.id + '/refresh', {})])
  assert.equal((await s.order(winner, terms)).state, 'expired')
  await error(deliver(s, pending.id), 409, 'conflict')
  await error(s.request('/api/orders', terms, other), 409, 'shop_paused')
  checkStock(await product(), 1, 0, 0)
  assert.equal((await s.dash()).coupons[0].used, 0)
  await s.admin('shop', merchant())
  await error(s.request('/api/orders', terms, other), 404, 'not_found')
  await s.admin('product', edit({ active: true }))
  assert.equal((await s.data('/api/shop')).products[0].stock, null)
  const retry = await s.order(other, terms)
  assert.notEqual(retry.id, pending.id)
  assert.notEqual(retry.address, pending.address)
  assert.equal(retry.productId, id)
  checkStock(await product(), 0, 1, 0)
})

test('a capacity edit that races a reservation cannot overwrite stock, the prompt or the private guide', async (t) => {
  const { s, product, submit, edit, reserve, body } = await setup(t, { capacity: 2 })
  beforeNextBatch(s, reserve)
  const update = { expectedStock: 2, capacity: 5, prompt: 'changed', instructions: 'changed', price: '10' }
  await error(submit(update), 409, 'conflict')
  await error(submit(update), 409, 'conflict')
  const current = await product()
  checkStock(current, 1, 1, 0)
  assert.equal(current.prompt, prompt)
  assert.equal(current.hasInstructions, true)
  assert.equal('instructions' in current, false)
  assert.deepEqual(await s.admin('products/' + current.id + '/instructions'), {
    version: current.version, instructions,
  })
  assert.equal(current.price, '5.25')
  for (const [expectedStock, capacity] of [[1, 0], [0, null], [null, 3]]) {
    await s.admin('product', edit({ expectedStock, capacity }))
    checkStock(await product(), capacity, 1, 0)
    if (capacity === 0) await error(s.request('/api/orders', body, proof()), 409, 'out_of_stock')
  }
})

test('expired holds cannot push an edited capacity past its limit or turn unlimited stock into a number', async (t) => {
  const { s, product, edit, body } = await setup(t)
  for (const capacity of [999999, null]) {
    const key = proof()
    const pending = await s.order(key, body)
    await s.admin('product', edit({ expectedStock: 0, capacity }))
    checkStock(await product(), capacity, 1, 0)
    s.sim.step(pending.expiresAt - s.sim.clock())
    assert.equal((await s.refresh(key)).state, 'expired')
    const restored = await product()
    checkStock(restored, capacity, 0, 0)
    await s.admin('product', edit({ expectedStock: restored.stock, capacity: 1 }))
    checkStock(await product(), 1, 0, 0)
  }
})

test('a prompt change or store pause between checkout validation and reservation leaves no order or answer', async (t) => {
  const { s, product, edit, buyer, body } = await setup(t)
  const order = () => s.request('/api/orders', body, buyer)
  beforeNextBatch(s, () => s.admin('product', edit({ prompt: '改为选择尺寸' })))
  await error(order(), 409, 'price_changed')
  beforeNextBatch(s, () => s.admin('shop', merchant({ open: false })))
  await error(order(), 409, 'shop_paused')
  await error(s.request('/api/order', undefined, buyer), 404, 'not_found')
  assert.equal((await one(s.env.DB, 'SELECT count(*) AS n FROM manual_orders')).n, 0)
  checkStock(await product(), 1, 0, 0)
  assert.equal(s.sim.records.size, 0)
})

test('a transient issuer failure holds the slot until expiry, a rejected channel releases it immediately', async (t) => {
  const { s, product, body, buyer } = await setup(t)
  const issue = s.sim.payments.issuePayment
  const terms = { ...body, coupon: 'BOOK' }
  await s.admin('coupon', { code: 'BOOK', discount: '0.25', limit: 1 })
  s.sim.payments.issuePayment = async () => { throw new Error('offline') }
  const waiting = await s.order(buyer, terms)
  assert.equal(waiting.state, 'creating')
  checkStock(await product(), 0, 1, 0)
  assert.equal((await s.dash()).coupons[0].used, 1)
  s.sim.step(waiting.expiresAt - s.sim.clock())
  await s.tick()
  assert.equal((await s.order(buyer, terms)).state, 'expired')
  checkStock(await product(), 1, 0, 0)
  assert.equal((await s.dash()).coupons[0].used, 0)
  s.sim.payments.issuePayment = async () => {
    throw Object.assign(new Error('channel conflict'), { code: 'channel_conflict' })
  }
  const rejected = await s.order(proof(), terms)
  assert.equal(rejected.state, 'expired')
  assert.equal(rejected.address, null)
  assert.equal((await s.details(rejected.id)).reason, 'payment_conflict')
  checkStock(await product(), 1, 0, 0)
  assert.equal((await s.dash()).coupons[0].used, 0)
  s.sim.payments.issuePayment = issue
  assert.equal((await s.order(proof(), terms)).state, 'pending')
  assert.equal(s.sim.records.size, 1)
})

test('repeat submissions share one payment and the original answer, while a new proof owns a separate order', async (t) => {
  const { s, product, buyer, body, reserve } = await setup(t, { capacity: 2 })
  const orders = await Promise.all([reserve(), reserve(), reserve()])
  const first = await s.lookup(buyer)
  for (const row of orders) assert.equal(row.id, first.id)
  assert.equal((await s.order(buyer, { ...body, answer: ' ' + answer + ' ' })).id, first.id)
  for (const change of [{ answer: '' }, { answer: 'different' }, { expectedAmount: '4' }, { quantity: 2 }])
    await error(s.request('/api/orders', { ...body, ...change }, buyer), 409, 'conflict')
  assert.equal(s.sim.records.size, 1)
  checkStock(await product(), 1, 1, 0)
  const other = proof()
  await error(s.request('/api/order', undefined, other), 404, 'not_found')
  const second = await s.order(other, { ...body, answer: 'SECOND-ANSWER' })
  assert.notEqual(second.id, first.id)
  assert.notEqual(second.address, first.address)
  assert.equal((await s.lookup(buyer)).answer, answer)
  assert.equal((await s.lookup(other)).answer, 'SECOND-ANSWER')
  checkStock(await product(), 0, 2, 0)
  assert.equal(s.sim.records.size, 2)
})

test('competing answers for one proof cannot change the saved request or allocate a second slot', async (t) => {
  const { s, product, buyer, body } = await setup(t, { capacity: 2 })
  const choices = ['First draft', 'Second draft']
  const results = await Promise.all(choices.map((answer) => s.request('/api/orders', { ...body, answer }, buyer)))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  await error(results.find((r) => !r.ok), 409, 'conflict')
  const saved = await s.lookup(buyer)
  assert.equal(saved.answer, choices[results.findIndex((r) => r.ok)])
  checkStock(await product(), 1, 1, 0)
  assert.equal(s.sim.records.size, 1)
})

test('unverified payments cannot expose the buyer request to staff or authorize manual delivery', async (t) => {
  const { s, reserve, product, buyer, queue } = await setup(t)
  const pending = await reserve()
  const payment = s.sim.record(pending.address)
  const blocked = async (state) => {
    const result = await s.lookup(buyer)
    const detail = await s.details(pending.id)
    assert.equal(result.state, state)
    assert.equal(result.answer, answer)
    assert.equal(detail.canDeliver, false)
    assert.equal('answer' in detail, false)
    assert.equal('delivery' in result, false)
    assert.equal('instructions' in result, false)
    assert.deepEqual(await queue(), [])
    await error(deliver(s, pending.id), 409, 'conflict')
    assert.equal((await s.dash()).stats.sales, '0')
    checkStock(await product(), 0, 1, 0)
  }
  await blocked('pending')
  await assert.rejects(run(s.env.DB,
    'UPDATE manual_orders SET content=? WHERE order_id=?', 'not-authorized', pending.id), /invalid_manual/)
  for (const [state, amount] of [['partial', '1'], ['confirming', '5.25'], ['review', '5.25']]) {
    Object.assign(payment, { state, received: raw(amount) })
    s.sim.step()
    await s.refresh(buyer)
    await blocked(state)
  }
  s.sim.step(1800000)
  await s.tick()
  await blocked('review')
  s.sim.fund(pending.address, { extra: { time: pending.expiresAt - 1 } })
  await s.admin('orders/' + pending.id + '/refresh', {})
  const verified = await s.details(pending.id)
  assert.equal(verified.state, 'paid')
  assert.equal(verified.canDeliver, true)
  assert.equal(verified.answer, answer)
  assert.equal((await queue())[0].id, pending.id)
})

test('paid manual work stays queued through settlement and repeated refreshes without dispatching a purchase', async (t) => {
  const vendorFetch = t.mock.fn(async () => { throw new Error('unexpected supplier request') })
  const { s, reserve, product, buyer, queue } = await setup(t, {}, { vendorFetch })
  const pending = await reserve()
  const payment = s.sim.fund(pending.address)
  s.sim.step()
  await Promise.all([s.tick(), s.refresh(buyer), s.refresh(buyer)])
  assert.equal(payment.queries, 1)
  const waiting = await s.lookup(buyer)
  assert.equal(waiting.state, 'paid')
  assert.equal(waiting.address, null)
  assert.equal('delivery' in waiting, false)
  assert.equal('instructions' in waiting, false)
  assert.deepEqual(waiting.codes, [])
  const [entry] = await queue()
  assert.equal(entry.id, pending.id)
  assert.equal(entry.fulfillment, 'manual')
  assert.equal(entry.variant, '定制')
  assert.equal(entry.settlement, 'unswept')
  assert.equal('answer' in entry, false)
  const { stats } = await s.dash()
  assert.equal(stats.manual, 1)
  assert.equal(stats.pending, 1)
  assert.equal(stats.delivered, 0)
  assert.equal(stats.sales, '5.25')
  assert.equal(stats.unswept, '5.25')
  const recheck = () => s.admin('orders/' + pending.id + '/refresh', {})
  payment.error = true
  await recheck()
  assert.equal((await s.details(pending.id)).reason, 'sweep_unavailable')
  Object.assign(payment, { error: false, state: 'collected', swept: payment.received, extra: { tx: hash() } })
  s.sim.step(180000)
  await Promise.all([recheck(), s.refresh(buyer), s.tick()])
  await recheck()
  const [settled] = await queue()
  assert.equal(settled.settlement, 'swept')
  assert.equal(settled.state, 'paid')
  assert.equal((await s.dash()).stats.unswept, '0')
  checkStock(await product(), 0, 1, 0)
  const saved = await one(s.env.DB, 'SELECT due,dispatch,remote FROM orders WHERE id=?', pending.id)
  assert.deepEqual([saved.due, saved.dispatch, saved.remote], [null, null, null])
  assert.equal(vendorFetch.mock.callCount(), 0)
  assert.equal((await deliver(s, pending.id)).status, 200)
  assert.deepEqual(await queue(), [])
  assert.equal((await s.lookup(buyer)).delivery, content)
  checkStock(await product(), 0, 0, 1)
})

test('manual delivery needs a session and key, commits only one response and remains independent of sweeping', async (t) => {
  const { s, reserve, buyer, product, queue } = await setup(t)
  const pending = await reserve()
  const payment = s.sim.fund(pending.address)
  s.sim.step()
  await s.refresh(buyer)
  const path = deliveryPath(pending.id)
  await error(s.request(path, { key: s.key, content }, buyer), 401, 'unauthorized')
  await error(s.request(path, { content }, 'admin'), 403, 'invalid_key')
  await error(deliver(s, pending.id, { key: 'wrong' }), 403, 'invalid_key')
  for (const invalid of [undefined, '   ', 'x'.repeat(2001), ['unexpected']])
    await error(deliver(s, pending.id, { content: invalid, code: 'not-a-service' }), 400, 'bad_request')
  const choices = [content, 'SECOND-DELIVERY']
  const results = await Promise.all(choices.map((content) => deliver(s, pending.id, { content })))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  await error(results.find((r) => !r.ok), 409, 'conflict')
  const expected = choices[results.findIndex((r) => r.ok)]
  await error(deliver(s, pending.id, { content: expected }), 409, 'conflict')
  await assert.rejects(run(s.env.DB,
    'UPDATE manual_orders SET content=? WHERE order_id=?', 'replacement', pending.id), /invalid_manual/)
  assert.equal((await s.lookup(buyer)).delivery, expected)
  assert.equal((await s.details(pending.id)).canDeliver, false)
  assert.deepEqual(await queue(), [])
  const { stats } = await s.dash()
  assert.equal(stats.unswept, '5.25')
  assert.equal(stats.pending, 0)
  assert.equal(stats.manual, 0)
  assert.equal(stats.delivered, 1)
  assert.equal(stats.sales, '5.25')
  Object.assign(payment, { state: 'collected', swept: payment.received })
  await s.admin('orders/' + pending.id + '/refresh', {})
  assert.equal((await s.dash()).stats.unswept, '0')
  assert.equal((await s.dash()).stats.delivered, 1)
  assert.equal((await s.lookup(buyer)).delivery, expected)
  checkStock(await product(), 0, 0, 1)
})

test('private service answers, instructions and delivery stay with the original order after edits and closure', async (t) => {
  const { s, id, edit, product, buyer, body } = await setup(t, { capacity: 2 })
  const original = await product()
  const terms = { ...body, version: original.version, expectedAmount: original.price }
  const pending = await s.order(buyer, terms)
  const publicViews = [await s.data('/api/shop'), await (await s.request('/p/' + id)).text()]
  for (const view of publicViews) assert.doesNotMatch(JSON.stringify(view), /PRIVATE-|wc_[a-f0-9]{64}/)
  const other = proof()
  await s.admin('product', edit({
    prompt: '新的需求问题', instructions: '新说明', variant: '新版', group: '新版服务', name: '新服务', price: '9',
  }))
  await error(s.request('/api/orders', terms, other), 409, 'price_changed')
  await s.order(other, purchase(id, { price: '9', answer: '另一个需求' }))
  await s.admin('shop', merchant({ open: false }))
  await s.admin('product', edit({ active: false }))
  assert.equal((await s.order(buyer, terms)).id, pending.id)
  s.sim.fund(pending.address)
  s.sim.step()
  await s.refresh(buyer)
  const paid = await s.details(pending.id)
  assert.equal(paid.answer, answer)
  assert.equal(paid.prompt, prompt)
  assert.equal('instructions' in paid, false)
  assert.equal((await deliver(s, pending.id)).status, 200)
  for (const receipt of [await s.lookup(buyer), await s.order(buyer, terms)]) {
    assert.equal(receipt.id, pending.id)
    assert.equal(receipt.state, 'delivered')
    assert.equal(receipt.name, original.name)
    assert.equal(receipt.group, original.group)
    assert.equal(receipt.variant, original.variant)
    assert.equal(receipt.amount, original.price)
    assert.equal(receipt.prompt, prompt)
    assert.equal(receipt.answer, answer)
    assert.equal(receipt.instructions, instructions)
    assert.equal(receipt.delivery, content)
    assert.deepEqual(receipt.codes, [])
  }
  const stored = await one(s.env.DB,
    `SELECT m.answer,m.content,x.instructions FROM manual_orders m
     JOIN order_options x ON x.order_id=m.order_id WHERE m.order_id=?`, pending.id)
  assert(stored.answer && stored.content && stored.instructions)
  const detail = await s.details(pending.id)
  assert.equal('delivery' in detail, false)
  const privateViews = [stored, await s.lookup(other), await s.admin('orders'), (await s.dash()).orders]
  for (const view of privateViews) assert.doesNotMatch(JSON.stringify(view), /PRIVATE-|wc_[a-f0-9]{64}/)
  await error(s.request('/api/order', undefined, proof()), 404, 'not_found')
  s.sim.step(pending.createdAt + WEEK - s.sim.clock())
  await error(s.request('/api/order', undefined, buyer), 404, 'not_found')
  await error(s.request('/api/orders', terms, buyer), 404, 'not_found')
  assert.equal(s.sim.records.size, 2)
})

test('the seven-day buyer window starts at creation and stops paid manual delivery exactly at its deadline', async (t) => {
  const { s, product, body, queue } = await setup(t, { capacity: 3 })
  const keys = [proof(), proof(), proof()]
  const [timely, late, unpaid] = await Promise.all(keys.map((key) => s.order(key, body)))
  assert.equal(timely.accessUntil, timely.createdAt + WEEK)
  assert.equal(late.accessUntil, timely.accessUntil)
  assert.equal((await s.details(unpaid.id)).canDeliver, false)
  await error(deliver(s, unpaid.id), 409, 'conflict')
  s.sim.step(600000)
  s.sim.fund(timely.address)
  s.sim.fund(late.address)
  for (const key of keys.slice(0, 2)) assert.equal((await s.refresh(key)).state, 'paid')
  s.sim.step(late.accessUntil - s.sim.clock() - 1)
  await s.login()
  for (const row of [timely, late]) {
    const detail = await s.details(row.id)
    assert.equal(detail.canDeliver, true)
    assert.notEqual(detail.deliveryExpired, true)
  }
  assert.equal((await deliver(s, timely.id)).status, 200)
  assert.equal((await s.lookup(keys[0])).delivery, content)
  for (const delta of [1, 1000]) {
    s.sim.step(delta)
    const detail = await s.details(late.id)
    assert.equal(detail.state, 'paid')
    assert.equal(detail.canDeliver, false)
    assert.equal(detail.deliveryExpired, true)
    await error(deliver(s, late.id), 409, 'delivery_expired')
    await error(s.request('/api/order', undefined, keys[1]), 404, 'not_found')
    const waiting = await s.details(unpaid.id)
    assert.equal(waiting.canDeliver, false)
    assert.notEqual(waiting.deliveryExpired, true)
    await error(deliver(s, unpaid.id), 409, 'conflict')
  }
  const saved = await one(s.env.DB, 'SELECT content FROM manual_orders WHERE order_id=?', late.id)
  assert.equal(saved.content, null)
  const [outstanding] = await queue()
  assert.equal(outstanding.id, late.id)
  assert.equal(outstanding.deliveryExpired, true)
  checkStock(await product(), 0, 2, 1)
  const { stats } = await s.dash()
  assert.equal(stats.delivered, 1)
  assert.equal(stats.sales, '10.5')
})
