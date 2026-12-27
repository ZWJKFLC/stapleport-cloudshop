import assert from 'node:assert/strict'
import test from 'node:test'
import { id, one, run } from '../src/basic.js'
import { store, error, merchant, local, proof, raw, purchase, simulated } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

async function link(s, supplier) {
  const connected = await s.admin('supplier', supplier)
  const sid = connected.id
  const path = 'suppliers/' + sid + '/'
  const cat = await s.admin(path + 'catalogue')
  assert.equal(cat.items.length, 1)
  const item = cat.items[0]
  const input = {
    productId: item.productId,
    skuId: item.skuId,
    price: '5.25',
    active: true,
    expectedCost: item.price,
    currency: item.currency,
  }
  const imported = await s.admin(path + 'import', input)
  return { sid, path, input, product: imported.id }
}
async function external(t, options = {}) {
  const upstream = createSupplyFixture(options)
  const s = await store(t, { options: { vendorFetch: upstream.fetch } })
  await s.open(merchant())
  const linked = await link(s, upstream.supplier)
  return {
    s,
    upstream,
    ...linked,
    orders: () => upstream.calls.filter((c) => c.method === 'POST' && c.path === '/orders').length,
  }
}
async function native(t) {
  const sim = simulated()
  const issuer = await store(t, { origin: 'https://warehouse.example', sim })
  await issuer.open(
    merchant({
      paymentMode: 'direct',
      firstProduct: local({ price: '3', wholesale: '2', codes: ['SAMPLE-A', 'SAMPLE-B', 'SAMPLE-C'] }),
    }),
  )
  const dealer = await issuer.admin('dealer', { name: '零售店' })
  const s = await store(t, { sim, options: { vendorFetch: issuer.remote } })
  await s.open(merchant())
  const linked = await link(s, {
    kind: 'peer',
    name: '授权库',
    origin: issuer.origin,
    key: dealer.key,
    secret: dealer.secret,
  })
  const path = linked.path + 'topup'
  const balance = async () => (await issuer.dash()).dealers[0].balance
  const topup = async (amount) => {
    const reference = id()
    const row = await s.admin(path, { reference, amount })
    sim.fund(row.address)
    sim.step()
    await issuer.tick()
    return s.admin(path + '/' + reference)
  }
  return { issuer, s, sim, dealer, ...linked, path, balance, topup }
}

test('Dujiao directory, encrypted credentials, currency check, per-order USD debit, delivery, private admin view', async (t) => {
  const { s, upstream, product, path, input, sid, orders } = await external(t, {
    currency: 'USD',
    balance: '5.00',
    price: '2.75',
  })
  const encrypted = await one(s.env.DB, 'SELECT * FROM suppliers WHERE id=?', sid)
  for (const key of [upstream.supplier.key, upstream.supplier.secret]) {
    assert(!JSON.stringify(encrypted).includes(key))
    assert(!JSON.stringify(await s.dash()).includes(key))
  }
  for (const overrides of [{ expectedCost: '0.01' }, { currency: 'CNY' }]) {
    await error(
      s.request('/api/admin/' + path + 'import', { ...input, ...overrides }, 'admin'),
      409,
      'price_changed',
    )
  }
  assert.equal((await s.admin(path + 'import', input)).id, product)
  await error(
    s.request('/api/admin/' + path + 'topup', { amount: '5', reference: id() }, 'admin'),
    400,
    'bad_request',
  )
  await error(s.request('/api/admin/stock', { id: product, codes: ['wrong'] }, 'admin'), 400, 'bad_request')
  const token = proof()
  const order = await s.order(token, purchase(product))
  assert.equal(orders(), 0)
  await error(s.request('/api/orders', purchase(product), proof()), 409, 'supplier_unavailable')
  s.sim.fund(order.address)
  s.sim.step()
  await Promise.all([s.tick(), s.refresh(token), s.refresh(token)])
  const done = await s.lookup(token)
  assert.deepEqual(done.codes, [upstream.code])
  assert.equal(orders(), 1)
  assert.equal(upstream.balance, '2.25')
  const detail = await s.details(done.id)
  assert.equal(detail.currency, 'USD')
  assert.equal(detail.cost, '2.75')
  assert.equal(detail.settlement, 'unswept')
  assert(!JSON.stringify(detail).includes(upstream.code))
  for (const key of ['supplierId', 'cost', 'remoteId', 'txReceipt', 'currency', 'verified'])
    assert(!(key in done))
  await s.admin('orders/' + done.id + '/refresh', {})
  await s.order(token, purchase(product))
  assert.equal(orders(), 1)
  const list = await s.admin(path + 'catalogue')
  assert.equal(list.balance, '2.25')
  assert.equal(list.items[0].stock, 3)
})

test('lost Dujiao submission response never retransmits, even with admin retries and after a restart', async (t) => {
  const { s, upstream, product, orders } = await external(t)
  const token = proof()
  const row = await s.order(token, purchase(product))
  s.options.vendorFetch = async (url, init) => {
    const result = await upstream.fetch(url, init)
    if (init.method === 'POST' && url.endsWith('/orders')) throw new Error('dropped after commit')
    return result
  }
  s.sim.fund(row.address)
  s.sim.step()
  await s.tick()
  const path = 'orders/' + row.id
  assert.equal((await s.lookup(token)).state, 'review')
  assert.equal((await s.details(row.id)).canDeliver, true)
  assert.equal((await s.details(row.id)).reason, 'purchase_uncertain')
  for (let i = 0; i < 3; i++) {
    s.sim.step(100000)
    await s.admin(path + '/refresh', {})
    await s.refresh(token)
    await s.tick()
  }
  assert.equal(orders(), 1)
  assert.equal(upstream.orders.size, 1)
  await error(
    s.request('/api/admin/' + path + '/deliver', { key: 'wrong', code: upstream.code }, 'admin'),
    403,
    'invalid_key',
  )
  await s.admin(path + '/deliver', { key: s.key, code: upstream.code })
  assert.deepEqual((await s.lookup(token)).codes, [upstream.code])
  await error(
    s.request('/api/admin/' + path + '/deliver', { key: s.key, code: 'again' }, 'admin'),
    409,
    'conflict',
  )
  assert.equal((await s.dash()).products[0].sold, 1)
})

test('lost read-after-write holds a known purchase and does GET lookup only', async (t) => {
  const { s, upstream, product, orders } = await external(t)
  const token = proof()
  const row = await s.order(token, purchase(product))
  s.options.vendorFetch = (url, init) => {
    if (init.method === 'GET' && url.includes('/orders/')) throw new Error('network')
    return upstream.fetch(url, init)
  }
  s.sim.fund(row.address)
  s.sim.step()
  const waiting = await s.refresh(token)
  assert.equal(waiting.state, 'procuring')
  assert.equal((await s.details(row.id)).remoteId, '241')
  assert.equal(orders(), 1)
  s.options.vendorFetch = upstream.fetch
  s.sim.step(61000)
  await s.tick()
  assert.deepEqual((await s.lookup(token)).codes, [upstream.code])
  assert.equal(orders(), 1)
})

test('an upstream cannot reissue a previously stocked local code', async (t) => {
  const { s, upstream, product, orders } = await external(t)
  await s.admin('product', local({ codes: [upstream.code] }))
  const token = proof()
  const pending = await s.order(token, purchase(product))
  s.sim.fund(pending.address)
  s.sim.step()
  await s.tick()
  const view = await s.lookup(token)
  assert.equal(view.state, 'review')
  assert.deepEqual(view.codes, [])
  assert.equal((await s.details(pending.id)).reason, 'duplicate_code')
  assert.equal(orders(), 1)
  await error(
    s.request('/api/admin/orders/' + pending.id + '/deliver', { key: s.key, code: upstream.code }, 'admin'),
    409,
    'conflict',
  )
  await s.admin('orders/' + pending.id + '/deliver', { key: s.key, code: 'Another unused license' })
  assert.deepEqual((await s.lookup(token)).codes, ['Another unused license'])
})

test('no self connection, non-HTTPS, credentials embedded in a URL, mutable endpoint or leaking peer API', async (t) => {
  const { s, upstream } = await external(t)
  const before = upstream.calls.length
  for (const origin of [
    s.origin,
    'https://foo:password@store.org',
    'http://supply.example',
    'https://127.0.0.1',
    'https://corp.internal',
  ]) {
    await error(
      s.request('/api/admin/supplier', { ...upstream.supplier, origin }, 'admin'),
      400,
      'invalid_supplier_origin',
    )
  }
  assert.equal(upstream.calls.length, before)
  await error(s.request('/api/peer', { action: 'catalogue', page: 1 }), 403, 'forbidden')
  const partner = new Request(s.origin + '/api/peer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  await error(s.send(partner), 403, 'forbidden')
  await error(s.request('/api/admin/supplier', upstream.supplier, 'admin'), 409, 'conflict')
})

test('status polling keeps the local deposit row untouched until the upstream state changes', async (t) => {
  const { s, path, sim } = await native(t)
  const reference = id()
  const row = await s.admin(path, { reference, amount: '8' })
  const poll = () => s.admin(path + '/' + reference)
  await run(
    s.env.DB,
    "CREATE TRIGGER no_rewrite BEFORE UPDATE ON topups WHEN old.state=new.state AND old.received=new.received BEGIN SELECT raise(ABORT,'duplicate write'); END",
  )
  for (let i = 0; i < 2; i++) assert.deepEqual(await poll(), row)
  sim.fund(row.address)
  sim.step()
  const paid = await poll()
  assert.equal(paid.state, 'delivered')
  assert.deepEqual(await poll(), paid)
})

test('two shops: deposit credits the confirmed face amount before sweep, topup retries are idempotent', async (t) => {
  const { issuer, s, sim, product, path, balance } = await native(t)
  assert.equal(await balance(), '0')
  await error(s.request('/api/orders', purchase(product), proof()), 409, 'supplier_unavailable')
  const reference = id()
  const row = await s.admin(path, { reference, amount: '10' })
  assert.equal((await s.admin(path, { reference, amount: '10' })).id, row.id)
  await error(s.request('/api/admin/' + path, { reference, amount: '20' }, 'admin'), 409, 'conflict')
  assert.equal(sim.records.size, 1)
  const invoice = sim.fund(row.address, { state: 'partial', received: raw('9') })
  sim.step()
  assert.equal((await s.admin(path + '/' + reference)).state, 'partial')
  assert.equal(await balance(), '0')
  sim.fund(row.address)
  sim.step()
  await Promise.all([issuer.tick(), s.admin(path + '/' + reference), s.admin(path + '/' + reference)])
  assert.equal((await s.admin(path + '/' + reference)).state, 'delivered')
  assert.equal(await balance(), '10')
  assert.equal((await issuer.dash()).stats.sales, '0')
  invoice.state = 'collected'
  invoice.swept = invoice.received
  invoice.extra = { tx: '0x' + '2'.repeat(64), net: raw('9.95') }
  await issuer.admin('orders/' + row.id + '/refresh', {})
  const checked = await s.admin(path + '/' + reference)
  assert.equal(checked.net, '9.95')
  assert.equal(await balance(), '10')
  assert.equal((await issuer.dash()).stats.unswept, '0')
})

test('interrupted native purchase can find the original delivery by reference, never duplicates the debit', async (t) => {
  const { issuer, s, sim, dealer, product, topup, balance } = await native(t)
  await topup('3')
  const token = proof()
  const pending = await s.order(token, purchase(product))
  const calls = []
  s.options.vendorFetch = async (url, init) => {
    const result = await issuer.remote(url, init)
    const { action } = JSON.parse(init.body)
    calls.push(action)
    if (action === 'purchase') throw new Error('lost response')
    return result
  }
  sim.fund(pending.address)
  sim.step()
  assert.equal((await s.refresh(token)).state, 'procuring')
  assert.equal(await balance(), '1')
  sim.step(61000)
  await s.tick()
  assert.deepEqual((await s.lookup(token)).codes, ['SAMPLE-A'])
  assert.deepEqual(calls, ['purchase', 'lookup'])
  assert.equal(await balance(), '1')
  const warehouse = await issuer.dash()
  assert.equal(warehouse.products[0].stock, 2)
  const body = {
    action: 'purchase',
    orderId: pending.id,
    productId: warehouse.products[0].id,
    skuId: warehouse.products[0].id,
    cost: '2',
    currency: 'USDT',
  }
  const call = (payload) =>
    issuer.remote(issuer.origin + '/api/peer', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + dealer.secret,
        'x-dealer-key': dealer.key,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    })
  assert.equal((await (await call(body)).json()).code, 'SAMPLE-A')
  await error(call({ ...body, cost: '1' }), 409, 'conflict')
  await error(call({ ...body, orderId: 'new' }), 409, 'insufficient_balance')
  assert.equal(await balance(), '1')
  await issuer.admin('dealers/' + dealer.id + '/status', { active: false })
  await error(call(body), 403, 'forbidden')
  const encrypted = JSON.stringify(await one(issuer.env.DB, 'SELECT * FROM dealers WHERE id=?', dealer.id))
  assert(!encrypted.includes(dealer.secret))
  assert(!JSON.stringify(await issuer.dash()).includes(dealer.secret))
})

test('wholesale depletion rolls back the debit and downstream order, no negative balances', async (t) => {
  const { issuer, dealer, topup, balance } = await native(t)
  await topup('10')
  const productId = (await issuer.dash()).products[0].id
  const call = (orderId) =>
    issuer.remote(issuer.origin + '/api/peer', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + dealer.secret,
        'x-dealer-key': dealer.key,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        action: 'purchase',
        orderId,
        productId,
        skuId: productId,
        cost: '2',
        currency: 'USDT',
      }),
    })
  const rows = await Promise.all(Array.from({ length: 6 }, () => call(id())))
  assert.equal(rows.filter((r) => r.ok).length, 3)
  const codes = new Set(await Promise.all(rows.filter((r) => r.ok).map(async (r) => (await r.json()).code)))
  assert.equal(codes.size, 3)
  assert.equal(await balance(), '4')
  assert.equal((await one(issuer.env.DB, 'SELECT COUNT(*) n FROM wholesale_orders')).n, 3)
})
