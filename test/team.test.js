import assert from 'node:assert/strict'
import test from 'node:test'
import { tables } from '../migrations/0001.js'
import { all, DAY, id, one, run, seal, sql, tag, WEEK } from '../src/basic.js'
import { submitBasket } from './basket-fixture.js'
import { client, error, local, merchant, proof, purchase, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

const create = (s, role = 'support', name = '小周') => ({ action: 'create', name, role, key: s.key })
const revoke = (s, member) => ({ action: 'revoke', id: member.id, key: s.key })
const team = '/api/admin/team'
const add = (s, ...args) => s.admin('team', create(s, ...args))
const ask = (s, buyer, body = '请帮我核对订单') => s.data('/api/order/ticket', { body }, buyer)
const activities = async (s) => (await s.admin('team/log')).entries
const actions = async (s) => (await activities(s)).map((entry) => entry.action)

async function browser(s, account) {
  const b = await client(s.send, s.env)
  const request = (path, data, extra) => b.request('/api/team/' + path, data, 'admin', extra)
  const call = (path, data) => b.data('/api/team/' + path, data, 'admin')
  const login = () => call('login', { key: account.key })
  return { ...account, b, request, call, login }
}

async function staff(s, ...args) {
  const user = await browser(s, await add(s, ...args))
  await user.login()
  return user
}

async function ticketCase(t) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const buyer = proof()
  const row = await s.order(buyer, purchase(id))
  await ask(s, buyer)
  return { s, row, path: 'tickets/' + row.id, buyer, user: await staff(s) }
}

function beforeBatch(db, action) {
  const batch = db.batch
  db.batch = async (statements) => {
    db.batch = batch
    await action()
    return batch(statements)
  }
}

test('team setup is optional, owner-confirmed, single-role and never echoes a stored key', async (t) => {
  const s = await store(t)
  await s.login()
  await error(s.request(team, create(s), 'admin'), 409, 'shop_required')
  await s.admin('shop', merchant())
  assert.deepEqual(await s.admin('team'), { members: [], limit: 12 })
  await error(s.request(team, create(s)), 401, 'unauthorized')
  await error(s.request(team, { ...create(s), key: '' }, 'admin'), 403, 'invalid_key')
  for (const bad of [
    { role: 'admin' }, { role: ['support', 'inventory'] }, { role: 'support,inventory' },
    { name: '' }, { name: '客服\n经理' }, { name: 'x'.repeat(33) }, { permissions: ['all'] },
  ]) await error(s.request(team, { ...create(s), ...bad }, 'admin'), 400, 'bad_request')
  assert.deepEqual(await activities(s), [])
  const account = await add(s, 'support', '  小周  ')
  const { member, key } = account
  assert.match(key, /^staff_[a-f0-9]{64}$/)
  assert.match(member.id, /^m_[a-f0-9]{32}$/)
  assert.deepEqual(account, { ok: true, key, member: {
    id: member.id, name: '小周', role: 'support', createdAt: s.sim.clock(),
  } })
  assert.deepEqual(await s.admin('team'), { members: [member], limit: 12 })
  await error(s.request(team, { ...revoke(s, member), key }, 'admin'), 403, 'invalid_key')
  assert.deepEqual(await activities(s), [{
    id: 1, action: 'create', memberId: member.id, name: member.name, role: member.role,
    orderId: null, createdAt: member.createdAt,
  }])
  const row = await one(s.env.DB, 'SELECT * FROM team_members')
  assert.match(row.key_hash, /^[a-f0-9]{64}$/)
  assert.equal(JSON.stringify(row).includes(key.slice(6)), false)
  assert.equal(JSON.stringify(row).includes(s.key), false)
})

test('staff cookies are scoped separately, replaceable, short-lived and revoked on logout or removal', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const user = await browser(s, await add(s))
  const { key, member, b } = user
  await error(user.request('session', undefined, { cookie: s.cookie() }), 401, 'unauthorized')
  await error(user.request('login', { key: s.key }), 401, 'unauthorized')
  await error(user.request('login', { key }, { origin: 'https://other.example' }), 403, 'forbidden')
  await error(user.request('login', { key, role: 'inventory' }), 400, 'bad_request')
  const login = await user.request('login', { key })
  assert.equal(login.status, 200)
  assert.match(login.headers.get('set-cookie'),
    /^__Host-shop-team=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=7200$/)
  assert.match(login.headers.get('cache-control'), /no-store/)
  const session = { member, expiresAt: s.sim.clock() + 7200000 }
  assert.deepEqual(await login.json(), { ok: true, ...session })
  assert.deepEqual(await user.call('session'), session)
  const cookie = b.cookie()
  const row = await one(s.env.DB, 'SELECT * FROM team_members')
  assert.match(row.session_hash, /^[a-f0-9]{64}$/)
  assert(!JSON.stringify(row).includes(cookie.split('=')[1]))
  for (const path of [team, team + '/log', '/api/admin/dashboard', '/api/admin/inventory'])
    await error(b.request(path, undefined, 'admin'), 401, 'unauthorized')
  await error(b.request(team, create(s), 'admin'), 401, 'unauthorized')
  await error(b.request('/api/admin/login', { key }), 403, 'invalid_key')
  await error(b.request(team, undefined, null, { cookie: cookie.replace('-team=', '-session=') }), 401, 'unauthorized')
  await error(user.request('session', undefined, {
    cookie: s.cookie().replace('-session=', '-team='),
  }), 401, 'unauthorized')
  await error(user.request('session', undefined, { cookie: cookie + '; ' + cookie }), 401, 'unauthorized')
  const both = { cookie: s.cookie() + '; ' + cookie }
  assert.deepEqual(await (await user.request('session', undefined, both)).json(), session)
  assert.equal((await b.request(team, undefined, null, both)).status, 200)
  await user.login()
  await error(user.request('session', undefined, { cookie }), 401, 'unauthorized')
  const saved = b.cookie()
  const logout = await user.request('logout', {})
  assert.equal(logout.status, 200)
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0$/)
  await error(user.request('session', undefined, { cookie: saved }), 401, 'unauthorized')
  await user.login()
  s.sim.step(7199999)
  await user.call('session')
  s.sim.step(1)
  await error(user.request('session'), 401, 'unauthorized')
  await user.login()
  assert.deepEqual(await s.admin('team', revoke(s, member)), { ok: true })
  await error(user.request('session'), 401, 'unauthorized')
  await error(user.request('login', { key }), 401, 'unauthorized')
  await error(s.request(team, revoke(s, member), 'admin'), 409, 'conflict')
  assert.deepEqual((await s.admin('team')).members, [])
  const revoked = await one(s.env.DB, 'SELECT key_hash,session_hash,expires FROM team_members')
  assert.deepEqual(Object.values(revoked), [null, null, null])
  assert.deepEqual(await actions(s), ['revoke', 'login', 'login', 'logout', 'login', 'login', 'create'])
})

test('demonstration mode blocks all staff and team management endpoints', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const user = await staff(s)
  s.options.demo = true
  await error(s.request('/api/team/session'), 403, 'demo_only')
  for (const path of ['session', 'stock', 'tickets', 'tickets?filter=open'])
    await error(user.request(path), 403, 'demo_only')
  for (const path of [team, team + '/log']) await error(s.request(path, undefined, 'admin'), 403, 'demo_only')
  await error(user.request('login', { key: user.key }), 403, 'demo_only')
  await error(user.request('logout', {}), 403, 'demo_only')
  await error(s.request(team, create(s), 'admin'), 403, 'demo_only')
})

test('a version-one shop upgrades without staff, new settings or credential changes', async (t) => {
  const s = await store(t)
  const db = s.env.DB
  const old = merchant()
  await db.batch([
    ...tables.map((q) => sql(db, q)),
    sql(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,1,?)', await tag({ env: s.env }, 'schema', 'v1')),
    sql(db, `INSERT INTO shop(id,name,headline,notice,support,treasury,open,payment_mode,created,updated)
      VALUES(1,?,'','',?,?,1,'hosted',1,1)`, old.name, old.support, old.treasury),
  ])
  await s.login()
  assert.deepEqual(await s.admin('team'), { members: [], limit: 12 })
  const inventory = await staff(s, 'inventory')
  assert.deepEqual(await inventory.call('stock'), { products: [] })
  assert.equal((await s.dash()).shop.treasury, old.treasury)
})

test('the active cap is atomic and the creation quota and audit cursor survive revocation', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const { limit } = await s.admin('team')
  for (let i = 0; i < limit - 1; i++) await add(s)
  const pair = await Promise.all([1, 2].map(() => s.request(team, create(s), 'admin')))
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409])
  await error(pair.find((r) => !r.ok), 409, 'team_limit')
  const { members } = await s.admin('team')
  assert.equal(members.length, 12)
  for (const member of members) await s.admin('team', revoke(s, member))
  for (let i = 0; i < limit; i++) await s.admin('team', revoke(s, (await add(s)).member))
  await error(s.request(team, create(s), 'admin'), 429, 'rate_limited')
  assert.deepEqual((await s.admin('team')).members, [])
  const page = await s.admin('team/log')
  assert.equal(page.entries.length, 40)
  assert.equal(page.next, '9')
  s.sim.step(DAY)
  await s.login()
  await add(s)
  const rest = await s.admin('team/log?cursor=' + page.next)
  assert.equal(rest.next, null)
  assert.deepEqual(rest.entries.map((r) => r.id), [8, 7, 6, 5, 4, 3, 2, 1])
  for (const query of ['?cursor=', '?cursor=-1', '?cursor=1&cursor=2', '?cursor=9999999999999999', '?key=1'])
    await error(s.request(team + '/log' + query, undefined, 'admin'), 400, 'bad_request')
})

test('a throttled login rolls back its session rotation and leaves other accounts usable', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const user = await staff(s)
  for (let i = 1; i < 24; i++) await user.login()
  await error(user.request('login', { key: user.key }), 429, 'rate_limited')
  await user.call('session')
  assert.equal((await activities(s)).length, 25)
  await staff(s, 'inventory')
  s.sim.step(3600000)
  await user.login()
})

test('inventory can read quantity snapshots without accessing codes, instructions, costs or suppliers', async (t) => {
  const source = createSupplyFixture()
  const s = await store(t, { options: { vendorFetch: source.fetch } })
  const localProduct = local({
    group: '手册', variant: '中文版', instructions: '不公开的使用说明', codes: ['A', 'B', 'C'],
  })
  const { id } = await s.open(merchant({ firstProduct: localProduct }))
  const buyer = proof()
  const row = await s.order(buyer, purchase(id))
  s.sim.fund(row.address)
  s.sim.step()
  await s.refresh(buyer)
  await s.order(proof(), purchase(id))
  await ask(s, buyer)
  const supplier = await s.admin('supplier', source.supplier)
  const { productId, skuId, price, currency } = source.item
  const remote = await s.admin('suppliers/' + supplier.id + '/import', {
    productId, skuId, currency, expectedCost: price, price: '5.25',
  })
  const remoteProduct = (await s.dash()).products.find((p) => p.id === remote.id)
  const inventory = await staff(s, 'inventory')
  assert.deepEqual(await inventory.call('stock'), { products: [
    { name: remoteProduct.name, group: null, variant: null, stock: remoteProduct.stock, held: 0, sold: 0 },
    { name: localProduct.name, group: '手册', variant: '中文版', stock: 1, held: 1, sold: 1 },
  ] })
  for (const path of ['tickets', 'tickets/' + row.id]) await error(inventory.request(path), 403, 'forbidden')
  await error(inventory.request('tickets/' + row.id, { version: 1, close: true }), 403, 'forbidden')
  await error(inventory.request('stock', { id, codes: ['D'] }), 404, 'not_found')
  await error(inventory.request('stock?product=' + id), 400, 'bad_request')
  await error(inventory.request('log'), 404, 'not_found')
  const support = await staff(s)
  await error(support.request('stock'), 403, 'forbidden')
})

test('support sees only ticket fields and messages, never the manual answer or fulfillment', async (t) => {
  const s = await store(t)
  const firstProduct = local({
    fulfillment: 'manual', codes: [], group: '手工', variant: '定制', prompt: '需求',
    instructions: '私人指南', capacity: null,
  })
  const { id } = await s.open(merchant({ firstProduct }))
  const buyer = proof()
  const row = await s.order(buyer, purchase(id, { answer: '私密回答' }))
  const user = await staff(s)
  const path = 'tickets/' + row.id
  assert.deepEqual(await user.call('tickets'), { tickets: [], next: null })
  await error(user.request(path), 404, 'not_found')
  await error(user.request(path, { version: 0, body: '不能主动联系' }), 404, 'not_found')
  await error(user.request(path, { version: 0, close: true }), 404, 'not_found')
  s.sim.fund(row.address)
  s.sim.step()
  await s.refresh(buyer)
  await s.admin('orders/' + row.id + '/deliver', { key: s.key, content: '私密成果' })
  const body = '我在工单中填写的文字'
  await ask(s, buyer, body)
  const summary = {
    id: row.id, name: firstProduct.name, quantity: 1, state: 'delivered', ticketStatus: 'open',
    variant: '定制', createdAt: row.createdAt, accessUntil: row.createdAt + WEEK, expired: false,
  }
  assert.deepEqual(await user.call('tickets?filter=open'), { tickets: [summary], next: null })
  assert.deepEqual(await user.call(path), { ticket: {
    ...summary, items: [], messages: [{ role: 'buyer', body, createdAt: s.sim.clock() }], version: 1,
  } })
  assert.equal((await s.lookup(buyer)).delivery, '私密成果')
  assert.equal((await s.details(row.id)).answer, '私密回答')
  await error(user.request('orders/' + row.id), 404, 'not_found')
  await error(user.request(path + '/deliver', { key: user.key, content: 'x' }), 404, 'not_found')
  assert.deepEqual(await actions(s), ['login', 'create'])
})

test('support sees the original cart quantities and variants without revealing issued codes or promotions', async (t) => {
  const s = await store(t)
  const firstProduct = local({ codes: ['FIRST-1', 'FIRST-2'], instructions: 'FIRST-PRIVATE' })
  const { id } = await s.open(merchant({ firstProduct }))
  const { buyer, row } = await submitBasket(s, id)
  s.sim.fund(row.address)
  s.sim.step()
  assert.equal((await s.refresh(buyer)).codes.length, 3)
  await ask(s, buyer)
  const user = await staff(s)
  const { ticket } = await user.call('tickets/' + row.id)
  assert.equal(ticket.quantity, 3)
  assert.deepEqual(ticket.items, [
    { name: firstProduct.name, variant: '', quantity: 2 },
    { name: '双语字典', variant: '年版', quantity: 1 },
  ])
  assert.doesNotMatch(JSON.stringify(ticket), /FIRST-|SECOND-|ALL10|0x[a-f0-9]{40}/)
})

test('staff never receive dealer deposits or internal system messages', async (t) => {
  const { s, row, path, user } = await ticketCase(t)
  const dealer = await s.admin('dealer', { name: '分销商' })
  const payment = await s.remote(s.origin + '/api/peer', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + dealer.secret, 'x-dealer-key': dealer.key },
    body: JSON.stringify({ action: 'topup', reference: id(), amount: '5' }),
  })
  assert.equal(payment.status, 200)
  const deposit = await payment.json()
  await s.admin('orders/' + deposit.id + '/ticket', { body: '采购预存附言' })
  await run(s.env.DB, "INSERT INTO messages(order_id,role,body,created) VALUES(?,'system',?,?)",
    row.id, await seal({ env: s.env }, 'message:' + row.id + ':system', '内部记录'), s.sim.clock())
  assert.deepEqual((await user.call('tickets')).tickets.map((t) => t.id), [row.id])
  const { ticket } = await user.call(path)
  assert.equal(ticket.version, 1)
  assert.deepEqual(ticket.messages.map((message) => message.role), ['buyer'])
  await error(user.request('tickets/' + deposit.id), 404, 'not_found')
  await error(user.request('tickets/' + deposit.id, { version: 1, close: true }), 404, 'not_found')
})

test('racing replies and stale closes return conflict, successful writes are encrypted and logged once', async (t) => {
  const { s, row, path, buyer, user } = await ticketCase(t)
  const second = await staff(s, 'support', '小张')
  for (const body of [{}, { version: 1, body: '' }, { version: 1, body: 'x'.repeat(801) },
    { version: 1, close: true, body: 'x' }, { version: '1', close: true }, { version: 1, role: 'buyer', body: 'x' }])
    await error(user.request(path, body), 400, 'bad_request')
  const agents = [user, second]
  const pair = await Promise.all(agents.map((u) => u.request(path, { version: 1, body: '已核对，请查看' })))
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409])
  await error(pair.find((r) => !r.ok), 409, 'conflict')
  const winner = agents[pair.findIndex((r) => r.ok)]
  const message = { body: '已核对，请查看', role: 'merchant', createdAt: s.sim.clock() }
  assert.deepEqual((await s.lookup(buyer)).ticket.messages.at(-1), message)
  assert.deepEqual((await second.call(path)).ticket.messages.at(-1), message)
  assert.equal((await user.call('tickets?filter=replied')).tickets.length, 1)
  assert.equal((await s.dash()).stats.openTickets, 0)
  const messages = await all(s.env.DB, 'SELECT * FROM messages')
  assert.equal(messages.length, 2)
  assert.doesNotMatch(JSON.stringify(messages), /已核对|请帮我/)
  await ask(s, buyer, '补充一条消息')
  await error(user.request(path, { version: 2, close: true }), 409, 'conflict')
  assert.equal((await s.dash()).stats.openTickets, 1)
  assert.deepEqual(await second.call(path, { version: 3, close: true }), { ok: true })
  assert.equal((await s.lookup(buyer)).ticket.status, 'closed')
  await error(user.request(path, { version: 3, body: '不应发送' }), 409, 'conflict')
  await error(user.request(path, { version: 3, close: true }), 409, 'conflict')
  assert.equal((await user.call('tickets?filter=closed')).tickets.length, 1)
  const entries = await activities(s)
  assert.deepEqual(entries.filter((e) => e.orderId).map((e) => [e.action, e.memberId, e.orderId]), [
    ['close', second.member.id, row.id], ['reply', winner.member.id, row.id],
  ])
  const log = await all(s.env.DB, 'SELECT * FROM team_log')
  assert.doesNotMatch(JSON.stringify([log, entries]), /staff_|admin_|shop_|192\.0\.2\.|已核对|补充|请帮我/)
  await ask(s, buyer, '再次打开')
  assert.equal((await user.call(path)).ticket.ticketStatus, 'open')
})

test('buyer access lasts seven days, then replies are blocked and only closing is allowed', async (t) => {
  const { s, row, path, buyer, user } = await ticketCase(t)
  s.sim.step(WEEK - 1)
  await user.login()
  const { ticket } = await user.call(path)
  assert.equal(ticket.expired, false)
  assert.equal(ticket.accessUntil, row.createdAt + WEEK)
  await user.call(path, { version: 1, body: '截止前回复' })
  assert.equal((await s.lookup(buyer)).ticket.messages.length, 2)
  s.sim.step(1)
  await error(s.request('/api/order', undefined, buyer), 404, 'not_found')
  assert.equal((await user.call('tickets')).tickets[0].expired, true)
  assert.equal((await user.call(path)).ticket.expired, true)
  await error(user.request(path, { version: 2, body: '不应发送' }), 409, 'ticket_expired')
  await user.call(path, { version: 2, close: true })
  assert.equal((await user.call(path)).ticket.ticketStatus, 'closed')
  await s.login()
  assert.deepEqual((await actions(s)).slice(0, 3), ['close', 'reply', 'login'])
})

test('revocation after authorization but before each write prevents login, reply and close', async (t) => {
  const { s, path, buyer, user } = await ticketCase(t)
  const second = await staff(s)
  const third = await browser(s, await add(s))
  for (const [actor, endpoint, data] of [
    [user, path, { version: 1, body: '不应发送' }],
    [second, path, { version: 1, close: true }],
    [third, 'login', { key: third.key }],
  ]) {
    beforeBatch(s.env.DB, () => s.admin('team', revoke(s, actor.member)))
    await error(actor.request(endpoint, data), 401, 'unauthorized')
  }
  const { ticket } = await s.lookup(buyer)
  assert.equal(ticket.status, 'open')
  assert.equal(ticket.messages.length, 1)
  assert.deepEqual((await actions(s)).slice(0, 4), ['revoke', 'revoke', 'revoke', 'create'])
})

test('an unavailable audit journal rolls back all mutations including ticket status and totals', async (t) => {
  const { s, path, buyer, user } = await ticketCase(t)
  await run(s.env.DB, `CREATE TRIGGER reject_audit BEFORE INSERT ON team_log
    BEGIN SELECT RAISE(ABORT,'journal_unavailable'); END`)
  for (const payload of [{ version: 1, body: '需要回滚' }, { version: 1, close: true }])
    await error(user.request(path, payload), 503, 'unavailable')
  await error(s.request(team, revoke(s, user.member), 'admin'), 503, 'unavailable')
  await error(s.request(team, create(s), 'admin'), 503, 'unavailable')
  await error(user.request('logout', {}), 503, 'unavailable')
  await error(user.request('login', { key: user.key }), 503, 'unavailable')
  await user.call('session')
  assert.deepEqual((await s.admin('team')).members, [user.member])
  const { ticket } = await s.lookup(buyer)
  assert.equal(ticket.status, 'open')
  assert.equal(ticket.messages.length, 1)
  assert.equal((await s.dash()).stats.openTickets, 1)
  assert.deepEqual(await actions(s), ['login', 'create'])
})

test('support pagination is deterministic for simultaneous orders and rejects unsupported parameters', async (t) => {
  const s = await store(t)
  const firstProduct = local({ fulfillment: 'manual', codes: [], capacity: null })
  const { id } = await s.open(merchant({ firstProduct }))
  const ids = []
  for (let i = 1; i <= 42; i++) {
    const buyer = proof()
    const row = await s.order(buyer, purchase(id), { 'cf-connecting-ip': '192.0.2.' + i })
    await ask(s, buyer)
    ids.push(row.id)
  }
  const user = await staff(s)
  const first = await user.call('tickets?filter=open')
  const rest = await user.call('tickets?filter=open&cursor=' + first.next)
  assert.equal(first.tickets.length, 40)
  assert.equal(rest.next, null)
  assert.deepEqual([...first.tickets, ...rest.tickets].map((ticket) => ticket.id), ids.sort().reverse())
  for (const query of ['?cursor=', '?cursor=bad', '?filter=review', '?filter=open&filter=closed', '?q=all'])
    await error(user.request('tickets' + query), 400, 'bad_request')
})
