import assert from 'node:assert/strict'
import test from 'node:test'
import { alertPaidIndex } from '../migrations/alerts.js'
import { id, one, run } from '../src/basic.js'
import { baseline, digest } from '../src/telegram/alert-digest.js'
import { nextAlert } from '../src/telegram/alerts.js'
import { database } from './database.js'
import { client, error, local, merchant, proof, purchase, raw, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'
import { fakeTelegram, linkBot } from './telegram-fixture.js'

const endpoint = '/api/admin/telegram/alerts'
const defaults = { stock: false, threshold: 5, paid: false, delivered: false, tickets: false }
const everything = { stock: true, paid: true, delivered: true, tickets: true }
const interval = 300000

async function fixture(t, options = {}) {
  const tg = fakeTelegram()
  const api = await store(t, {
    env: { TELEGRAM_BOT_TOKEN: tg.token },
    options: { telegramFetch: tg.fetch, ...options },
  })
  const { id: pid } = await api.open(merchant({ firstProduct: local() }))
  const db = api.env.DB
  const ctx = { db, env: api.env, ...api.options }
  const read = async () => (await api.admin('telegram/alerts')).alerts
  const save = async (changes) => {
    const { revision } = await read()
    return (await api.admin('telegram/alerts', { ...defaults, revision, ...changes })).alerts
  }
  const send = () => nextAlert(ctx)
  const link = () => linkBot(api, tg)
  const disconnect = () => api.admin('telegram/disconnect', { key: api.key })
  const table = () => one(db, "SELECT name FROM sqlite_master WHERE name='telegram_alerts'")
  return { tg, api, db, pid, ctx, read, save, send, link, disconnect, table }
}

test('only the current bound owner can opt in, with explicit booleans and an integer threshold', async (t) => {
  const { api, tg, save, link, read, send, table } = await fixture(t)
  await error(api.request(endpoint), 401, 'unauthorized')
  await error(api.request(endpoint, {}, 'admin'), 409, 'conflict')
  await error(api.request(endpoint, {}, 'admin', { origin: 'https://other.example' }), 403, 'forbidden')
  assert.equal(await send(), false)
  assert.equal(tg.calls.length, 0)
  const bound = await link()
  const initial = await read()
  assert.deepEqual(initial, { revision: initial.revision, ...defaults, lastSentAt: null, retryAt: null })
  assert.deepEqual(initial, bound.alerts)
  assert.match(initial.revision, /^[a-f0-9]{32}$/)
  assert.equal(await table(), null)
  assert.equal(await send(), false)
  const body = { ...defaults, revision: initial.revision, stock: true }
  for (const invalid of [
    { threshold: -1 }, { threshold: 1000 }, { threshold: '1' }, { threshold: 1.5 },
    { stock: 1 }, { paid: 'false' }, { tickets: null }, { delivered: undefined },
    { chat_id: '123' }, { url: 'https://other.example' }, { token: id() },
  ]) await error(api.request(endpoint, { ...body, ...invalid }, 'admin'), 400, 'bad_request')
  assert.equal(await table(), null)
  const saved = await save({ stock: true, threshold: 0 })
  assert.equal(saved.threshold, 0)
  assert.equal(saved.stock, true)
  assert.notEqual(saved.revision, initial.revision)
  assert.deepEqual((await api.admin('telegram')).telegram.alerts, saved)
  await error(api.request(endpoint, body, 'admin'), 409, 'conflict')
  assert.equal(await send(), false)
  const alternate = await client(api.send, api.env, 'https://other.example')
  await alternate.login()
  await error(alternate.request(endpoint, body, 'admin'), 409, 'telegram_mismatch')
  api.options.demo = true
  await error(api.request(endpoint, body, 'admin'), 403, 'demo_only')
  await error(api.request(endpoint, undefined, 'admin'), 403, 'demo_only')
})

test('stock thresholds include zero, rearm after replenishment and skip unlimited, inactive or blocked items', async (t) => {
  const { api, tg, db, pid, read, save, send, link } = await fixture(t)
  await link()
  await save({ stock: true, threshold: 1 })
  const stock = (available, active = 1, issue = null) =>
    run(db, 'UPDATE products SET stock=?,active=?,stock_issue=? WHERE id=?', available, active, issue, pid)
  for (const values of [[null], [1, 0], [0, 1, 'supplier_unavailable'], [2]]) {
    await stock(...values)
    assert.equal(await send(), false)
  }
  await stock(1)
  assert.equal(await send(), true)
  assert.match(tg.messages.at(-1).text, /低库存 1 款/)
  assert.equal((await read()).lastSentAt, Math.floor(api.sim.clock() / 1000))
  await stock(0)
  api.sim.step(interval - 1)
  assert.equal(await send(), false)
  api.sim.step(1)
  assert.equal(await send(), true)
  assert.match(tg.messages.at(-1).text, /售罄 1 款/)
  api.sim.step(interval)
  assert.equal(await send(), false)
  await stock(2)
  assert.equal(await send(), false)
  await stock(1)
  assert.equal(await send(), true)
  await save({ stock: true, threshold: 0 })
  api.sim.step(interval)
  assert.equal(await send(), false)
  await stock(0)
  assert.equal(await send(), true)
  await save({})
  api.sim.step(interval)
  assert.equal(await send(), false)
})

test('payment has priority and the next idle tick sends one private aggregate without buyer or seller data', async (t) => {
  const { api, tg, db, pid, save, link, send } = await fixture(t)
  await link()
  await save(everything)
  const token = proof()
  const row = await api.order(token, purchase(pid))
  const question = 'private customer support body'
  await api.data('/api/order/ticket', { body: question }, token)
  await api.data('/api/order/ticket', { body: question + ' again' }, token)
  api.sim.fund(row.address, { state: 'collected', swept: raw(row.amount) })
  api.sim.step()
  assert.equal(await api.tick(), true)
  assert.equal((await api.lookup(token)).state, 'delivered')
  assert.equal(tg.messages.length, 1)
  await api.tick()
  assert.equal(tg.messages.length, 2)
  const notice = tg.messages.at(-1)
  assert.equal(notice.chat_id, tg.actor)
  assert.equal(notice.protect_content, true)
  assert.deepEqual(notice.link_preview_options, { is_disabled: true })
  assert.deepEqual(notice.reply_markup.inline_keyboard, [[{ text: '打开本店后台', url: api.origin + '/admin#overview' }]])
  assert.match(notice.text, /已交付 1 单/)
  assert.match(notice.text, /售罄 1 款/)
  assert.match(notice.text, /新工单或追问待回复 1 单/)
  assert.doesNotMatch(notice.text, /已付款待处理/)
  const rawRow = await one(db, 'SELECT * FROM telegram_alerts')
  const summary = JSON.stringify([notice, rawRow])
  for (const secret of [
    question, token, row.id, row.name, row.address, merchant().name, merchant().treasury, merchant().support,
    local().codes[0], api.key, api.env.SHOP_KEY, tg.token, tg.hook.secret_token, '192.0.2.1',
  ]) assert(!summary.includes(secret))
  api.sim.step(interval)
  assert.equal(await send(), false)
  await api.data('/api/order/ticket', { body: question }, token)
  await api.admin('orders/' + row.id + '/ticket', { body: 'private merchant reply' })
  assert.equal(await send(), false)
  await api.data('/api/order/ticket', { body: question }, token)
  assert.equal(await send(), true)
  assert.doesNotMatch(tg.messages.at(-1).text, /交付|售罄|private/)
})

test('manual orders verified in reverse order at one timestamp each count once, without answers or delivery text', async (t) => {
  const { api, tg, db, save, link, send } = await fixture(t)
  const prompt = 'private order prompt'
  const answer = 'private buyer answer'
  const content = 'private delivery message'
  const item = local({ name: 'private manual item', codes: [], fulfillment: 'manual', prompt })
  const { id: pid } = await api.admin('product', { ...item, capacity: 2 })
  await api.admin('product', { ...item, capacity: null })
  await link()
  await save({ stock: true, threshold: 0, paid: true, delivered: true })
  const first = proof()
  const second = proof()
  const a = await api.order(first, purchase(pid, { answer }))
  const b = await api.order(second, purchase(pid, { answer }))
  api.sim.fund(a.address)
  api.sim.fund(b.address)
  api.sim.step()
  assert.equal((await api.refresh(second)).state, 'paid')
  assert.equal(await send(), true)
  assert.match(tg.messages.at(-1).text, /已付款待处理 1 单（待人工交付 1 单）/)
  assert.match(tg.messages.at(-1).text, /售罄 1 款/)
  assert.equal((await api.refresh(first)).state, 'paid')
  api.sim.step(interval)
  assert.equal(await send(), true)
  assert.match(tg.messages.at(-1).text, /已付款待处理 1 单（待人工交付 1 单）/)
  assert.doesNotMatch(tg.messages.at(-1).text, /售罄|已交付/)
  api.sim.step(interval)
  assert.equal(await send(), false)
  for (const row of [a, b]) await api.admin('orders/' + row.id + '/deliver', { key: api.key, content })
  assert.equal(await send(), true)
  assert.match(tg.messages.at(-1).text, /已交付 2 单/)
  assert.doesNotMatch(tg.messages.at(-1).text, /待处理/)
  const summary = JSON.stringify([tg.messages, await one(db, 'SELECT * FROM telegram_alerts')])
  for (const hidden of [prompt, item.name, answer, content, a.id, b.id]) assert(!summary.includes(hidden))
})

test('paid pages exclude deposits and unverified reviews, and tolerate delayed commits without repeats', async (t) => {
  const db = database()
  t.after(() => db.close())
  await run(db, 'CREATE TABLE orders(id INTEGER PRIMARY KEY, verified INTEGER, origin TEXT, state TEXT)')
  await run(db, 'CREATE TABLE digital_orders(order_id INTEGER PRIMARY KEY)')
  await run(db, 'CREATE TABLE totals(id INTEGER, delivered INTEGER)')
  await run(db, 'CREATE TABLE messages(seq INTEGER)')
  await run(db, 'INSERT INTO totals VALUES(1,0)')
  await run(db, alertPaidIndex)
  await run(
    db,
    `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<205)
     INSERT INTO orders SELECT i,100000,'local','paid' FROM seq`,
  )
  await run(db, "INSERT INTO orders(verified,origin,state) VALUES(NULL,'local','review'),(100003,'deposit','paid'),(100003,'peer','review')")
  const settings = { paid: true }
  settings.seen = await baseline(db, settings)
  const read = async () => {
    const result = await digest(db, settings)
    settings.seen = result.seen
    return result.lines
  }
  assert.deepEqual(await read(), ['已付款待处理 200 单（待人工交付 200 单）'])
  assert.deepEqual(await read(), ['已付款待处理 6 单（待人工交付 5 单）'])
  assert.deepEqual(await read(), [])
  await run(db, "INSERT INTO orders(verified,origin,state) VALUES(100002,'local','paid')")
  assert.deepEqual(await read(), ['已付款待处理 1 单（待人工交付 1 单）'])
  assert.deepEqual(await read(), [])
  await run(db, "INSERT INTO orders VALUES(300,100004,'local','paid')")
  await run(db, 'INSERT INTO digital_orders VALUES(300)')
  assert.deepEqual(await read(), ['已付款待处理 1 单'])
  assert.deepEqual(await read(), [])
})

test('a verified purchase requiring review is counted once, independently of subsequent delivery', async (t) => {
  const supplier = createSupplyFixture()
  const { api, tg, save, link, send } = await fixture(t, { vendorFetch: supplier.fetch })
  const { id: sid } = await api.admin('supplier', supplier.supplier)
  const { productId, skuId, price, currency } = supplier.item
  const { id: pid } = await api.admin('suppliers/' + sid + '/import', {
    productId, skuId, price: '5.25', active: true, expectedCost: price, currency,
  })
  await link()
  await save({ paid: true, delivered: true })
  const token = proof()
  const row = await api.order(token, purchase(pid))
  assert.equal(await send(), false)
  api.options.vendorFetch = async (url, init) => {
    const result = await supplier.fetch(url, init)
    if (init.method === 'POST' && url.endsWith('/orders')) throw new Error('offline')
    return result
  }
  api.sim.fund(row.address)
  api.sim.step()
  assert.equal((await api.refresh(token)).state, 'review')
  assert.equal(await send(), true)
  assert.match(tg.messages.at(-1).text, /已付款待处理 1 单/)
  assert.doesNotMatch(tg.messages.at(-1).text, /已交付|售罄|工单|库存/)
  api.sim.step(interval)
  assert.equal(await send(), false)
  await api.admin('orders/' + row.id + '/deliver', { key: api.key, code: supplier.code })
  assert.equal(await send(), true)
  assert.match(tg.messages.at(-1).text, /已交付 1 单/)
  assert(!JSON.stringify(tg.messages).includes(supplier.code))
  api.sim.step(interval)
  assert.equal(await send(), false)
})

test('delivery and ticket subscriptions never replay completed history, including while switched off', async (t) => {
  const { api, pid, link, save, send } = await fixture(t)
  await link()
  const token = proof()
  const row = await api.order(token, purchase(pid))
  api.sim.fund(row.address)
  api.sim.step()
  await api.refresh(token)
  const ask = () => api.data('/api/order/ticket', { body: 'question' }, token)
  await ask()
  await save({ delivered: true, tickets: true })
  assert.equal(await send(), false)
  await save({})
  await ask()
  await save({ delivered: true, tickets: true })
  assert.equal(await send(), false)
  await ask()
  await save({ delivered: true, tickets: true })
  assert.equal(await send(), true)
})

test('token changes, demo, disconnect and re-pairing invalidate subscription and stale forms', async (t) => {
  const { api, tg, ctx, read, save, link, disconnect, send } = await fixture(t, { quick: true })
  await link()
  const saved = await save(everything)
  assert.equal(await nextAlert({ ...ctx, demo: true }), false)
  api.env.TELEGRAM_BOT_TOKEN = fakeTelegram().token
  assert.equal(await send(), false)
  await error(api.request(endpoint, undefined, 'admin'), 409, 'telegram_mismatch')
  delete api.env.TELEGRAM_BOT_TOKEN
  assert.equal(await send(), false)
  api.env.TELEGRAM_BOT_TOKEN = tg.token
  await disconnect()
  assert.equal(await send(), false)
  await link()
  assert.equal(await send(), false)
  const fresh = await read()
  assert.deepEqual(fresh, { ...defaults, revision: fresh.revision, lastSentAt: null, retryAt: null })
  await error(api.request(endpoint, { ...defaults, ...everything, revision: saved.revision }, 'admin'), 409, 'conflict')
  assert.equal(tg.messages.length, 2)
  await save({ stock: true })
  assert.equal(await send(), true)
})

test('concurrent scheduler passes share the bot lease, then deduplicate across restarts with no idle writes', async (t) => {
  const { db, ctx, api, tg, save, link, send } = await fixture(t)
  await link()
  await save(everything)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  tg.override = async (method) => {
    if (method === 'sendMessage') {
      entered.resolve()
      await release.promise
    }
  }
  let calls = 0
  const measured = { prepare: (query) => { calls++; return db.prepare(query) } }
  const first = nextAlert({ ...ctx, db: measured })
  await entered.promise
  try {
    assert.equal(await send(), false)
    await error(api.request('/api/admin/telegram/disconnect', { key: api.key }, 'admin'), 409, 'telegram_busy')
  } finally {
    release.resolve()
  }
  assert.equal(await first, true)
  assert(calls < 20)
  assert.equal(tg.messages.length, 2)
  api.sim.step(interval)
  const changes = async () => (await one(db, 'SELECT total_changes() AS n')).n
  const before = await changes()
  assert.equal(await nextAlert({ ...ctx }), false)
  assert.equal(await changes(), before)
  assert.equal(await nextAlert({ ...ctx, db: { prepare() { throw new Error('unavailable') } } }), false)
})

test('a rate limit extends exponential retry, transient failures leak no response and do not block orders', async (t) => {
  const { api, tg, pid, read, save, link, send, db } = await fixture(t)
  await link()
  await save({ stock: true, delivered: true })
  const secret = 'private failure ' + tg.token
  tg.override = () => Response.json({ ok: false, description: secret, parameters: { retry_after: 900 } }, { status: 429 })
  assert.equal(await send(), false)
  assert.equal((await read()).retryAt, Math.ceil((api.sim.clock() + 900000) / 1000))
  await save({ stock: true, delivered: true })
  const buyer = proof()
  const row = await api.order(buyer, purchase(pid))
  api.sim.fund(row.address)
  api.sim.step()
  assert.equal((await api.refresh(buyer)).state, 'delivered')
  const calls = tg.calls.length
  api.sim.step(884999)
  assert.equal(await send(), false)
  assert.equal(tg.calls.length, calls)
  api.sim.step(1)
  tg.override = () => { throw new Error(secret) }
  assert.equal(await send(), false)
  assert.equal((await read()).retryAt, Math.ceil((api.sim.clock() + 2 * interval) / 1000))
  assert(!JSON.stringify(await one(db, 'SELECT * FROM telegram_alerts')).includes(tg.token))
  tg.override = null
  api.sim.step(2 * interval)
  assert.equal(await send(), true)
  assert.equal((await read()).retryAt, null)
  assert.match(tg.messages.at(-1).text, /已交付 1 单/)
  assert.equal(tg.messages.length, 2)
})
