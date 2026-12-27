import assert from 'node:assert/strict'
import test from 'node:test'
import { one, run, DAY } from '../src/basic.js'
import { error, store, merchant, local, purchase, proof, raw, hash } from './shop-fixture.js'

async function prepare(t, price = '1') {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ price }) }))
  const key = proof()
  const pending = await s.order(key, purchase(id, { price }))
  const row = s.sim.record(pending.address)
  s.sim.step()
  return {
    s,
    key,
    pending,
    row,
    refresh: () => s.refresh(key),
    recheck: () => s.admin('orders/' + pending.id + '/refresh', {}),
  }
}

test('a 1 USDT paid order delivers without a sweep, tracks partial 18-decimal progress and never reopens', async (t) => {
  const { s, key, pending, row, recheck } = await prepare(t)
  s.sim.fund(pending.address)
  await s.tick()
  const delivered = await s.lookup(key)
  assert.equal(delivered.state, 'delivered')
  assert.equal(delivered.tx, null)
  assert.equal(delivered.received, '1')
  assert.equal((await s.dash()).stats.unswept, '1')
  assert.equal((await s.details(pending.id)).settlement, 'unswept')
  const parts = ['1', '999999999999', '1000000000000', '123450000000000001', '999999999999999999']
  const balances = [
    '0.999999999999999999',
    '0.999999000000000001',
    '0.999999',
    '0.876549999999999999',
    '0.000000000000000001',
  ]
  for (let i = 0; i < parts.length; i++) {
    row.swept = parts[i]
    await recheck()
    const view = await s.admin('sweep')
    assert.equal(view.rows.length, 1)
    assert.equal(view.rows[0].balance, balances[i])
    assert.equal((await s.dash()).stats.unswept, balances[i])
    assert.equal((await s.details(pending.id)).settlement, 'partial')
  }
  row.swept = '0'
  await recheck()
  assert.equal((await s.dash()).stats.unswept, balances.at(-1))
  s.sim.step(2 * DAY)
  await s.login()
  row.swept = row.received
  row.state = 'collected'
  row.extra = { tx: hash(), net: raw('0.99') }
  await Promise.all([recheck(), s.tick()])
  const detail = await s.details(pending.id)
  assert.equal(detail.settlement, 'swept')
  assert.equal(detail.net, '0.99')
  assert.equal((await s.dash()).stats.unswept, '0')
  assert.deepEqual((await s.admin('sweep')).rows, [])
  assert.deepEqual((await s.lookup(key)).codes, delivered.codes)
  assert.equal((await s.dash()).products[0].sold, 1)
  await assert.rejects(
    run(s.env.DB, "UPDATE orders SET state='expired' WHERE id=?", pending.id),
    /terminal_order/,
  )
})

test('partial credit plus atomic full payment cannot be released as empty after a contradictory read', async (t) => {
  const { s, row, refresh, key } = await prepare(t)
  row.state = 'partial'
  row.received = '999999999999999999'
  let order = await refresh()
  assert.equal(order.state, 'partial')
  assert.equal(order.address, null)
  assert.equal(order.received, '0.999999999999999999')
  assert.deepEqual(order.codes, [])
  row.state = 'expired'
  row.received = '0'
  s.sim.step(1800001)
  await s.tick()
  order = await s.lookup(key)
  assert.equal(order.state, 'review')
  assert.equal(order.received, '0.999999999999999999')
  assert.equal((await s.dash()).products[0].held, 1)
})

test('deferred issuer and network failure keep the same channel and resume automatically after the lease', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const key = proof()
  let channel
  let first = true
  const submit = s.sim.payments.issuePayment
  s.sim.payments.issuePayment = async (input) => {
    if (first) {
      first = false
      channel = input.channel
      await submit(input)
      throw new Error('response lost')
    }
    assert.equal(input.channel, channel)
    return submit(input)
  }
  const pending = await s.order(key, purchase(id))
  assert.equal(pending.state, 'creating')
  assert.equal(pending.address, null)
  assert.equal((await s.order(key, purchase(id))).id, pending.id)
  s.sim.step(16000)
  await s.tick()
  const recovered = await s.lookup(key)
  assert.equal(recovered.state, 'pending')
  assert.equal(s.sim.records.size, 1)
  const record = s.sim.fund(recovered.address, { error: true })
  s.sim.step()
  await s.tick()
  assert.equal((await s.lookup(key)).state, 'pending')
  record.error = false
  await run(
    s.env.DB,
    "UPDATE orders SET lock_id='lost',lock_until=? WHERE id=?",
    s.sim.clock() + 90000,
    recovered.id,
  )
  s.sim.step(20000)
  assert.equal((await s.refresh(key)).state, 'pending')
  s.sim.step(71000)
  await s.tick()
  assert.equal((await s.lookup(key)).state, 'delivered')
})

test('empty evidence, a stale timestamp, invalid hashes and excess amounts never authorize stock', async (t) => {
  for (const data of [
    { extra: { blockHash: undefined } },
    { extra: { blockHash: '0x' + '0'.repeat(64) } },
    { extra: { time: 1 } },
    { extra: { time: Date.now() + 7200000 } },
    { extra: { block: 0 } },
    { received: '1000000000000000001' },
    { state: 'collected', swept: '5' },
    { state: 'collected', swept: raw('1'), extra: { net: raw('2'), tx: hash() } },
    { state: 'confirming', received: raw('1') },
    { state: 'review', extra: { reason: 'deadline_unverified' } },
  ]) {
    const { s, pending, refresh } = await prepare(t)
    s.sim.fund(pending.address, data)
    const order = await refresh()
    assert.deepEqual(order.codes, [])
    assert.equal(order.state, data.state === 'confirming' ? 'confirming' : 'review')
    const dash = await s.dash()
    assert.equal(dash.stats.sales, '0')
    assert.equal(dash.products[0].held, 1)
    assert.equal((await s.details(pending.id)).canDeliver, false)
  }
})

test('admin can recover a timely receipt after a delayed first check but cannot issue a code based only on an alert', async (t) => {
  const { s, pending, refresh, key, recheck } = await prepare(t)
  const current = s.sim.fund(pending.address, { state: 'review', extra: { reason: 'deadline_unverified' } })
  s.sim.step(1900000)
  assert.equal((await refresh()).state, 'review')
  await error(
    s.request('/api/admin/orders/' + pending.id + '/deliver', { code: 'x', key: s.key }, 'admin'),
    409,
    'conflict',
  )
  current.state = 'funded'
  current.extra = { time: pending.expiresAt - 1000 }
  await recheck()
  assert.equal((await s.lookup(key)).state, 'delivered')
  assert.equal((await s.dash()).stats.review, 0)
})

test('buyer and merchant ticket history stays private, closes and reopens, and dashboard paginates', async (t) => {
  const { s, pending, key } = await prepare(t)
  const question = '订单咨询 / My <script> order'
  await error(s.request('/api/order/ticket', { body: ' ' }, key), 400, 'bad_request')
  await error(s.request('/api/order/ticket', { body: question }, proof()), 404, 'not_found')
  await s.data('/api/order/ticket', { body: question }, key)
  assert.equal((await s.dash()).stats.openTickets, 1)
  const stored = await one(s.env.DB, 'SELECT * FROM messages LIMIT 1')
  assert(!stored.body.includes('咨询'))
  assert.equal((await s.details(pending.id)).ticket.messages[0].body, question)
  const thread = 'orders/' + pending.id + '/ticket'
  await s.admin(thread, { body: '已收到' })
  assert.equal((await s.lookup(key)).ticket.status, 'replied')
  await s.admin(thread, { close: true })
  assert.equal((await s.lookup(key)).ticket.status, 'closed')
  await s.data('/api/order/ticket', { body: '再问一次' }, key)
  assert.equal((await s.dash()).stats.openTickets, 1)
  assert.equal((await s.admin('orders?filter=tickets')).orders[0].id, pending.id)
  assert.equal((await s.admin('orders?q=' + pending.id)).orders.length, 1)
  await error(s.request('/api/admin/orders?filter=constructor', undefined, 'admin'), 400, 'bad_request')
  await error(s.request('/api/admin/orders?cursor=invalid', undefined, 'admin'), 400, 'bad_request')
  assert.equal((await s.admin('orders?filter=review')).orders.length, 0)
})

test('public HTML is escaped, structured offers contain only available listings and private pages never allow caching or indexing', async (t) => {
  const s = await store(t)
  const code = 'PRIVATE-SAMPLE-SHOULD-NOT-LEAK'
  const malicious = '</script><img src=x onerror=alert(1)>'
  const { id } = await s.open(
    merchant({ name: 'ACME ' + malicious, firstProduct: local({ codes: [code], description: malicious }) }),
  )
  const hidden = await s.admin('product', local({ name: 'Hidden plan', codes: [], active: false }))
  for (const path of ['/', '/p/' + id, '/sitemap.xml', '/llms.txt', '/robots.txt']) {
    const res = await s.request(path)
    assert.equal(res.status, 200)
    const body = await res.text()
    for (const omitted of [code, hidden.id, s.key, s.env.SHOP_KEY, 'Hidden plan'])
      assert(!body.includes(omitted))
    if (path === '/' || path === '/p/' + id) {
      assert(!body.includes(malicious))
      assert.match(body, /rel="canonical"/)
      const schema = JSON.parse(body.match(/application\/ld\+json">(.+?)<\/script>/s)[1])
      assert.equal(schema['@type'], path === '/' ? 'ItemList' : 'Product')
      assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    }
  }
  assert.equal((await s.request('/p/' + hidden.id)).status, 404)
  for (const path of ['/admin', '/orders', '/order/o_x', '/api/shop', '/api/admin/dashboard', '/api/order']) {
    const r = await s.request(path)
    assert.match(r.headers.get('x-robots-tag'), /noindex/)
    assert.match(r.headers.get('cache-control'), /no-store/)
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
  }
})

test('a delayed first check honors the exact deadline receipt and accounts for a later transfer down to one wei', async (t) => {
  const { s, pending, row, key, refresh, recheck } = await prepare(t)
  s.sim.step(1900000)
  s.sim.fund(pending.address, {
    received: '1000000000000000001',
    extra: { deadlineReceived: raw('1'), time: pending.expiresAt - 1, reason: 'additional_payment' },
  })
  const delivered = await refresh()
  assert.equal(delivered.state, 'delivered')
  assert.equal(delivered.received, '1.000000000000000001')
  const dash = await s.dash()
  assert.equal(dash.stats.sales, '1')
  assert.equal(dash.stats.unswept, delivered.received)
  assert.equal((await s.details(pending.id)).reason, 'additional_payment')
  const dbRow = await one(s.env.DB, 'SELECT accepted FROM orders WHERE id=?', pending.id)
  assert.equal(dbRow.accepted, raw('1'))
  await assert.rejects(
    run(s.env.DB, 'UPDATE orders SET accepted=received WHERE id=?', pending.id),
    /sweep_conflict/,
  )
  row.swept = raw('1')
  row.state = 'collected'
  row.extra = { reason: 'additional_payment' }
  await recheck()
  assert.equal((await s.admin('sweep')).rows[0].balance, '0.000000000000000001')
  assert.equal((await s.dash()).stats.unswept, '0.000000000000000001')
  row.received = '2000000000000000007'
  row.swept = '1000000000000000006'
  await recheck()
  assert.equal((await s.dash()).stats.unswept, '1.000000000000000001')
  row.swept = row.received
  await recheck()
  const final = await s.details(pending.id)
  assert.equal(final.received, '2.000000000000000007')
  assert.equal(final.settlement, 'swept')
  assert.equal(final.reason, 'additional_payment')
  assert.equal((await s.dash()).stats.unswept, '0')
  assert.equal((await s.dash()).stats.sales, '1')
  assert.equal((await s.dash()).products[0].sold, 1)
  assert.deepEqual((await s.lookup(key)).codes, delivered.codes)
})

test('extra funds require a past deadline, exact historical value and qualifying evidence', async (t) => {
  for (const option of ['early', 'invalid', 'unspecified', 'missing', 'atDeadline', 'future']) {
    const { s, pending, refresh } = await prepare(t)
    const received = '1000000000000000001'
    const after = option !== 'early' && option !== 'future'
    if (after) s.sim.step(1900000)
    const extra = {
      reason: option === 'unspecified' ? undefined : 'additional_payment',
      deadlineReceived: option === 'invalid' ? received : option === 'missing' ? undefined : raw('1'),
      time: after
        ? pending.expiresAt - (option === 'atDeadline' ? 0 : 1)
        : s.sim.clock() + (option === 'future' ? 60000 : 0),
    }
    s.sim.fund(pending.address, { received: option === 'future' ? raw('1') : received, extra })
    const order = await refresh()
    assert.equal(order.state, 'review', option)
    assert.equal(order.codes.length, 0)
    assert.equal((await s.dash()).stats.unswept, '0')
  }
})
