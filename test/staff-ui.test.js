import test from 'node:test'
import assert from 'node:assert/strict'
import { teamPage } from '../public/admin/team.js'
import { teamApi } from '../public/admin/team-api.js'
import { filterStock, stockPage, supportPage } from '../public/admin/team-work.js'
import { Element } from './basket-browser-fixture.js'

const key = 'staff_' + 'b'.repeat(64)
const now = Date.now()
const member = { name: '青禾', role: 'support', id: 'm_' + 'd'.repeat(32), createdAt: now }
const identity = { member, expiresAt: now + 7200000 }
const id = 'o_' + 'e'.repeat(32)
const ticket = {
  id, ticketStatus: 'open', name: '阅读包', variant: '标准', quantity: 1, state: 'delivered',
  createdAt: now, accessUntil: now + 3600000, expired: false, version: 1, items: [],
  messages: [{ role: 'buyer', body: '<img src=x>留言', createdAt: now }],
}
const products = [
  { name: '课程', group: 'Study', variant: '月卡', stock: 3, held: 1, sold: 9 },
  { name: '课程', group: 'Study', variant: '年卡', stock: 0, held: 0, sold: 12 },
  { name: '电子书', group: null, variant: null, stock: null, held: 0, sold: 2 },
]

function withDom(t) {
  const document = {
    createElement: (name) => new Element(name),
    createElementNS: (_, name) => new Element(name),
  }
  for (const [key, value] of Object.entries({ Node: Element, document })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
}

test('staff access uses a separate same-origin JSON API and only sends the key on login', async (t) => {
  const calls = []
  const responses = [
    { ...identity, ok: true, key }, identity, { products }, { tickets: [ticket], next: null },
    { ticket }, { ok: true }, { ok: true }, { ok: true },
  ]
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    calls.push([path, opts])
    return Response.json(responses.shift())
  })
  assert.deepEqual(await teamApi.login(key), identity)
  assert.deepEqual(await teamApi.session(), identity)
  assert.deepEqual(await teamApi.stock(), products)
  const cursor = now + '.' + id
  await teamApi.tickets('open', cursor)
  assert.deepEqual(await teamApi.ticket(id), ticket)
  await teamApi.update(id, 1, { body: ' 处理建议 ', key })
  await teamApi.update(id, 2, { close: true, body: 'ignored' })
  await teamApi.logout()
  const detail = '/api/team/tickets/' + id
  assert.deepEqual(calls.map(([url]) => url), [
    '/api/team/login', '/api/team/session', '/api/team/stock',
    '/api/team/tickets?filter=open&cursor=' + cursor, detail, detail, detail, '/api/team/logout',
  ])
  assert.deepEqual(calls.map(([, opts]) => opts.body && JSON.parse(opts.body)), [
    { key }, undefined, undefined, undefined, undefined, { version: 1, body: '处理建议' },
    { version: 2, close: true }, {},
  ])
  for (const [url, opts] of calls) {
    assert(!url.includes(key))
    assert.equal(opts.credentials, 'same-origin')
    assert.equal(opts.mode, 'same-origin')
    assert.equal(opts.referrerPolicy, 'same-origin')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.cache, 'no-store')
    assert.equal(opts.headers.Authorization, undefined)
    assert.equal(opts.method, opts.body ? 'POST' : 'GET')
    if (opts.body) assert.equal(opts.headers['Content-Type'], 'application/json')
  }
})

test('unrecognized credentials, routes, cursors and empty replies never reach the network', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'))
  for (const input of ['admin_' + 'a'.repeat(64), '', key + 'x', 'staff_example']) {
    await assert.rejects(teamApi.login(input), { code: 'invalid_staff_key' })
  }
  for (const input of ['../admin', 'orders', key, id + '?extra=1']) {
    await assert.rejects(teamApi.ticket(input), { code: 'not_found' })
    await assert.rejects(teamApi.update(input, 1, { close: true }), { code: 'not_found' })
  }
  await assert.rejects(teamApi.tickets('open', key), { code: 'bad_request' })
  await assert.rejects(teamApi.tickets('invalid'), { code: 'bad_request' })
  for (const version of [-1, 81, 1.5]) {
    await assert.rejects(teamApi.update(id, version, { close: true }), { code: 'bad_request' })
  }
  await assert.rejects(teamApi.update(id, 2, { body: ' ' }), { code: 'bad_request' })
  await assert.rejects(teamApi.update(id, 2, { body: '文'.repeat(801) }), { code: 'bad_request' })
  assert.equal(fetch.mock.callCount(), 0)
})

test('expired sessions, stale tickets and uncertain writes are distinct and never retried', async (t) => {
  const responses = [
    new Response(null, { status: 401 }),
    Response.json({ ...identity, member: { ...member, role: 'owner' } }),
    Response.json({ error: 'conflict' }, { status: 409 }),
    Response.json({ error: 'ticket_expired' }, { status: 409 }),
    Response.json({ ok: false }),
    new Response('unexpected'),
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses.shift())
  await assert.rejects(teamApi.session(), { code: 'unauthorized', status: 401 })
  await assert.rejects(teamApi.session(), { code: 'unavailable' })
  for (const code of ['conflict', 'ticket_expired', 'uncertain', 'uncertain'])
    await assert.rejects(teamApi.update(id, 1, { body: '建议' }), { code })
  assert.equal(fetch.mock.callCount(), 6)
})

test('the merchant page lists active accounts and order-linked audit records but disables demo access', async (t) => {
  withDom(t)
  const entries = [{
    name: member.name, role: member.role, memberId: member.id, action: 'reply', orderId: id, createdAt: now,
  }]
  const fetch = t.mock.method(globalThis, 'fetch', async (path) => {
    if (path === '/api/admin/team/log') return Response.json({ entries, next: '42' })
    assert.equal(path, '/api/admin/team')
    return Response.json({ members: [member], limit: 12 })
  })
  const demo = await teamPage({ demo: true })
  assert(!demo.querySelector('form'))
  assert.equal(fetch.mock.callCount(), 0)
  const page = await teamPage({})
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(page.querySelector('h1').textContent, '员工权限')
  assert(page.field('team-create'))
  assert(page.nodes.some((node) => node.attrs.href === '/team'))
  assert(page.nodes.some((node) => node.attrs.href === '#orders/' + id && node.attrs.title === id))
  assert.match(page.textContent, /青禾/)
  assert.match(page.textContent, /回复工单/)
  assert.match(page.textContent, /显示更多/)
  assert.match(page.textContent, /撤销/)
  assert.doesNotMatch(page.textContent, /staff_/)
})

test('a full team keeps its account list and revoke controls even if the audit feed is offline', async (t) => {
  withDom(t)
  t.mock.method(globalThis, 'fetch', async (path) => {
    if (path === '/api/admin/team/log') return new Response(null, { status: 503 })
    assert.equal(path, '/api/admin/team')
    return Response.json({ members: [member], limit: 1 })
  })
  const page = await teamPage({})
  assert(!page.field('team-create'))
  assert.match(page.textContent, /在用账号已达上限/)
  assert.match(page.textContent, /撤销/)
  assert.match(page.textContent, /暂时无法读取操作记录/)
  assert.match(page.textContent, /重试/)
})

test('ticket filters and cursors persist on opening and returning from a paginated ticket', async (t) => {
  withDom(t)
  const start = '#tickets?filter=open'
  const cursor = now + '.' + id
  const page = start + '&cursor=' + cursor
  const detail = page.replace('#tickets', '#tickets/' + id)
  const urls = []
  t.mock.method(globalThis, 'fetch', async (path) => {
    urls.push(path)
    if (path.endsWith(id) && !path.includes('?')) return Response.json({ ticket })
    return Response.json({ tickets: [ticket], next: path.includes('cursor=') ? null : cursor })
  })
  const first = await supportPage({}, start)
  assert(first.nodes.some((node) => node.attrs.href === page && node.textContent === '下一页'))
  const second = await supportPage({}, page)
  assert(second.nodes.some((node) => node.attrs.href === start && node.textContent === '回到首页'))
  assert.equal(second.querySelector('.team-ticket').attrs.href, detail)
  assert(second.nodes.some((node) => node.attrs.href === '#tickets?filter=closed'))
  const view = await supportPage({}, detail)
  assert(view.nodes.some((node) => node.attrs.href === page && node.textContent === '返回工单列表'))
  assert.deepEqual(urls, [
    '/api/team/tickets?filter=open',
    '/api/team/tickets?filter=open&cursor=' + cursor,
    '/api/team/tickets/' + id,
  ])
})

test('stock staff can search names and variants locally and tell unknown stock from zero', async (t) => {
  withDom(t)
  assert.deepEqual(filterStock(products, ' STUDY ', 'all'), products.slice(0, 2))
  assert.deepEqual(filterStock(products, '月卡', 'available'), [products[0]])
  assert.deepEqual(filterStock(products, '', 'empty'), [products[1]])
  assert.deepEqual(filterStock(products, '', 'unset'), [products[2]])
  const fetch = t.mock.method(globalThis, 'fetch', async (path) => {
    assert.equal(path, '/api/team/stock')
    return Response.json({ products: products.map((p) => ({ ...p, secret: 'hidden' })) })
  })
  const view = await stockPage()
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(view.querySelectorAll('.team-item').length, 3)
  assert.match(view.textContent, /未设置/)
  assert.doesNotMatch(view.textContent, /hidden|工单|卡密/)
  assert(!view.querySelector('form'))
  view.querySelector('input').input('年卡')
  assert.equal(view.querySelectorAll('.team-item').length, 1)
  assert.equal(fetch.mock.callCount(), 1)
})

test('ticket views show only buyer-facing content and allow closing expired tickets without replying', async (t) => {
  withDom(t)
  let current = { ...ticket, items: [{ name: '书签', variant: '蓝色', quantity: 2 }], secret: 'hidden' }
  t.mock.method(globalThis, 'fetch', async (path) => {
    assert.equal(path, '/api/team/tickets/' + id)
    return Response.json({ ticket: current })
  })
  const read = () => supportPage({}, '#tickets/' + id + '?filter=open')
  const view = await read()
  assert(view.field('team-reply'))
  assert.match(view.textContent, /书签 · 蓝色 × 2/)
  assert.match(view.textContent, /<img src=x>留言/)
  assert(!view.querySelector('img'))
  assert.doesNotMatch(view.textContent, /hidden/)
  assert(view.nodes.some((node) => node.attrs.href === '#tickets?filter=open'))
  current = { ...current, expired: true }
  const expired = await read()
  assert(!expired.field('team-reply'))
  assert.match(expired.textContent, /关闭工单/)
  current = { ...current, ticketStatus: 'closed' }
  const closed = await read()
  assert(!closed.field('team-reply'))
  assert.doesNotMatch(closed.textContent, /关闭工单/)
  current = { ...ticket, messages: [{ role: 'private', body: 'hidden', createdAt: now }] }
  await assert.rejects(read(), { code: 'unavailable' })
})
