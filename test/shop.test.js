import assert from 'node:assert/strict'
import test from 'node:test'
import { amount, one, all, run, id, DAY, WEEK } from '../src/basic.js'
import { error, store, merchant, local, purchase, proof, treasury, raw, hash } from './shop-fixture.js'

async function stocked(t, overrides) {
  const s = await store(t)
  const result = await s.open(merchant({ firstProduct: local(overrides) }))
  return { s, pid: result.id, buyer: proof() }
}

test('empty binding is harmless, schema bootstrap authenticates first and locks the vault to the original key', async (t) => {
  const s = await store(t)
  assert.deepEqual(await s.data('/api/shop'), { shop: null, products: [] })
  assert.equal(await s.tick(), false)
  await error(s.request('/api/admin/dashboard'), 401, 'unauthorized')
  const initial = s.env.SHOP_KEY
  s.env.SHOP_KEY = ''
  await error(s.request('/api/admin/login', { key: 'a' }), 503, 'setup_required')
  s.env.SHOP_KEY = 'shop_' + 'a'.repeat(64)
  await error(s.request('/api/admin/login', { key: 'b' }), 503, 'setup_required')
  s.env.SHOP_KEY = initial
  await error(s.request('/api/admin/login', { key: initial }), 403, 'invalid_key')
  assert.equal((await one(s.env.DB, 'SELECT COUNT(*) AS n FROM sqlite_master')).n, 0)
  const response = await s.request('/api/admin/login', { key: s.key })
  assert.match(response.headers.get('set-cookie'), /^__Host-.*Secure; HttpOnly; SameSite=Strict/)
  assert.equal((await s.dash()).shop, null)
  await s.open(merchant())
  const other = await store(t, { db: s.env.DB })
  await error(other.request('/api/admin/login', { key: other.key }), 503, 'key_mismatch')
  s.env.SHOP_KEY = other.env.SHOP_KEY
  await error(s.request('/api/admin/dashboard', undefined, 'admin'), 503, 'key_mismatch')
  await assert.rejects(s.tick(), /key_mismatch/)
  s.env.SHOP_KEY = initial
  const cookie = s.cookie()
  await s.admin('logout', {})
  await error(s.request('/api/admin/dashboard', undefined, null, { cookie }), 401, 'unauthorized')
  await s.login()
  s.sim.step(DAY)
  await error(s.request('/api/admin/dashboard', undefined, 'admin'), 401, 'unauthorized')
})

test('same-origin, method, request type, IP and body limits are enforced before business logic', async (t) => {
  const { s, pid, buyer } = await stocked(t, { codes: ['a', 'b', 'c', 'd'] })
  const create = (headers, p = buyer) => s.request('/api/orders', purchase(pid), p, headers)
  await error(create({ origin: 'https://other.example' }), 403, 'forbidden')
  await error(create({ 'sec-fetch-site': 'cross-site' }), 403, 'forbidden')
  await error(create({ origin: 'null' }), 403, 'forbidden')
  await error(create({ 'user-agent': 'Telegram/9' }), 403, 'open_in_browser')
  await error(create({ 'content-type': 'text/plain' }), 415, 'bad_request')
  await error(
    s.request('/api/orders', purchase(pid, { attack: '*'.repeat(5000) }), buyer),
    413,
    'bad_request',
  )
  await error(s.request('/api/orders?receipts=a', purchase(pid), buyer), 400, 'bad_request')
  await error(s.request('/api/orders'), 405, 'method_not_allowed')
  await error(s.request('/api/order', {}, buyer), 405, 'method_not_allowed')
  await error(s.request('/api/order', undefined, 'wc_short'), 404, 'not_found')
  await error(s.request('/api/admin/treasury', { treasury, key: s.key }), 401, 'unauthorized')
  for (let i = 0; i < 3; i++) assert.equal((await create({}, proof())).status, 200)
  await error(create({}), 429, 'rate_limited')
  assert.equal((await s.dash()).products[0].stock, 1)
})

test('first product transaction validates every code and deduplicates raw and previously sold stock', async (t) => {
  const s = await store(t)
  await s.login()
  for (const treasury of ['', '0x' + '0'.repeat(40), 'wrong wallet']) {
    await error(s.request('/api/admin/shop', merchant({ treasury }), 'admin'), 400, 'invalid_address')
  }
  const shop = (firstProduct) => s.request('/api/admin/shop', merchant({ firstProduct }), 'admin')
  for (const codes of [['valid', '\n'], ['first', 'two\nlines'], ['x'.repeat(501)], Array(26).fill('test')]) {
    await error(shop(local({ codes })), 400, 'bad_request')
    assert.equal((await s.dash()).shop, null)
  }
  const result = await s.admin(
    'shop',
    merchant({ firstProduct: local({ codes: ['alpha', 'beta', 'alpha', ' alpha '] }) }),
  )
  assert.equal(result.added, 2)
  const rows = await all(s.env.DB, 'SELECT * FROM codes')
  assert.equal(rows.length, 2)
  assert(!JSON.stringify(rows).includes('alpha'))
  assert.equal((await s.admin('product', local({ codes: ['alpha'] }))).added, 0)
  const bearer = proof()
  const pending = await s.order(bearer, purchase(result.id, { quantity: 2 }))
  s.sim.fund(pending.address)
  s.sim.step()
  assert.deepEqual((await s.refresh(bearer)).codes, ['alpha', 'beta'])
  assert.equal((await s.admin('stock', { id: result.id, codes: ['alpha', 'gamma'] })).added, 1)
  assert.equal((await s.admin('stock', { id: result.id, codes: ['alpha', 'gamma'] })).added, 0)
  const selected = (await s.dash()).products.find((p) => p.id === result.id)
  assert.deepEqual([selected.stock, selected.held, selected.sold], [1, 0, 2])
  await assert.rejects(
    run(s.env.DB, `UPDATE codes SET state='free',owner=NULL WHERE owner=?`, pending.id),
    /invalid_inventory/,
  )
})

test('buyer cannot forge confirmation, cross receipts, switch price or spend a coupon below minimum', async (t) => {
  const { s, pid, buyer } = await stocked(t)
  for (const value of [0, 1.5, '1', 11])
    await error(s.request('/api/orders', purchase(pid, { quantity: value }), buyer), 400, 'bad_request')
  await error(s.request('/api/orders', purchase(pid, { price: '1' }), buyer), 409, 'price_changed')
  await s.admin('coupon', { code: 'SAVE', discount: '5.150001', limit: 1, active: true })
  await error(s.request('/api/orders', purchase(pid, { coupon: 'save' }), buyer), 409, 'invalid_coupon')
  const data = purchase(pid, {
    state: 'delivered',
    tx: hash(),
    code: 'my code',
    received: raw('10'),
    verified: 1,
  })
  const row = await s.order(buyer, data)
  assert.equal(row.state, 'pending')
  assert.equal(row.received, '0')
  assert.deepEqual(row.codes, [])
  await error(s.request('/api/orders', purchase(pid, { quantity: 2 }), buyer), 409, 'conflict')
  await error(s.request('/api/order', undefined, proof()), 404, 'not_found')
  await error(s.request('/api/order?id=' + row.id, undefined, buyer), 400, 'bad_request')
  await error(
    s.request('/api/admin/orders/' + row.id + '/deliver', { code: 'manual', key: s.key }, 'admin'),
    409,
    'conflict',
  )
  await assert.rejects(
    run(s.env.DB, "UPDATE orders SET state='delivered' WHERE id=?", row.id),
    /not_confirmed/,
  )
  assert.equal((await s.lookup(buyer)).state, 'pending')
  const privateView = JSON.stringify(await s.lookup(buyer))
  for (const field of [treasury, 'channel', 'proof', 'fingerprint', 'supplier', 'SEA-LICENSE', 'lock_id'])
    assert(!privateView.includes(field))
})

test('last unit + coupon race rolls back the losing purchase and the same proof recovers after pausing and repricing', async (t) => {
  const { s, pid } = await stocked(t)
  await s.admin('coupon', { code: 'SAVE', discount: '0.25', limit: 1, active: true })
  const data = purchase(pid, { coupon: 'save' })
  const keys = [proof(), proof()]
  const results = await Promise.all(keys.map((key) => s.request('/api/orders', data, key)))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const winner = keys[results.findIndex((r) => r.ok)]
  const row = await s.lookup(winner)
  assert.equal(row.amount, '5')
  assert.equal((await s.dash()).coupons[0].used, 1)
  assert.equal(s.sim.records.size, 1)
  await s.admin('product', local({ id: pid, price: '6.5', codes: [], active: false }))
  await s.admin('shop', merchant({ open: false }))
  assert.equal((await s.order(winner, data)).id, row.id)
  await error(s.request('/api/orders', data, proof()), 409, 'shop_paused')
  const pending = s.sim.fund(row.address)
  s.sim.step()
  await Promise.all([
    s.tick(),
    s.refresh(winner),
    s.refresh(winner),
    s.admin('orders/' + row.id + '/refresh', {}),
  ])
  assert.equal(pending.queries, 1)
  assert.equal((await s.lookup(winner)).codes.length, 1)
  assert.equal((await s.dash()).stats.sales, '5')
  assert.equal((await s.dash()).stats.unswept, '5')
  s.sim.step(WEEK)
  await error(s.request('/api/order', undefined, winner), 404, 'not_found')
  await error(s.request('/api/orders', data, winner), 404, 'not_found')
  assert.equal(s.sim.records.size, 1)
})

test('an empty expired invoice releases its codes and coupon exactly once', async (t) => {
  const { s, pid, buyer } = await stocked(t, { codes: ['x', 'y'] })
  await s.admin('coupon', { code: 'SAVE', discount: '1.25', limit: 1, active: true })
  const body = purchase(pid, { quantity: 2, coupon: 'SAVE' })
  const row = await s.order(buyer, body)
  assert.equal(row.amount, '9.25')
  s.sim.step(1800100)
  await s.tick()
  assert.equal((await s.refresh(buyer)).state, 'expired')
  await s.admin('orders/' + row.id + '/refresh', {})
  const dash = await s.dash()
  assert.equal(dash.coupons[0].used, 0)
  assert.equal(dash.products[0].stock, 2)
  const later = await s.order(proof(), body)
  assert.notEqual(later.address, row.address)
  assert.equal((await s.lookup(buyer)).address, null)
})

test('mode and treasury changes preserve existing channels, grant no arbitrary gateway from the browser', async (t) => {
  const { s, pid, buyer } = await stocked(t, { codes: ['a', 'b'] })
  const order = await s.order(buyer, purchase(pid))
  const other = '0x' + 'e'.repeat(40)
  await error(s.request('/api/admin/shop', merchant({ treasury: other }), 'admin'), 409, 'conflict')
  await error(s.request('/api/admin/treasury', { treasury: other, key: 'bad' }, 'admin'), 403, 'invalid_key')
  await s.admin('treasury', { treasury: other, key: s.key })
  const delegated = merchant({ treasury: other, paymentMode: 'delegated', rpcUrl: 'https://malicious.org/' })
  await error(s.request('/api/admin/shop', delegated, 'admin'), 409, 'rpc_required')
  s.env.SHOP_RPC_URL = 'https://rpc.vendor.org/api/rpc'
  await s.admin('shop', delegated)
  const second = await s.order(proof(), purchase(pid))
  assert.equal(s.sim.record(second.address).input.mode, 'delegated')
  assert.equal(s.sim.record(second.address).input.treasury, other)
  s.sim.fund(order.address)
  s.sim.step()
  assert.equal((await s.refresh(buyer)).state, 'delivered')
  const detail = await s.details(order.id)
  assert.equal(detail.treasury, treasury)
  assert.equal(detail.paymentMode, 'hosted')
  assert(!JSON.stringify(await s.dash()).includes('rpc.vendor.org'))
})
