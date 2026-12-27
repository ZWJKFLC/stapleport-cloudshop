import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import test from 'node:test'
import { id, one, run, sql, tag } from '../src/basic.js'
import { catalogue, lookup, purchase, quote } from '../src/supply/index.js'
import { tables } from '../migrations/0001.js'
import { error, local, merchant, proof, store, purchase as retail } from './shop-fixture.js'

const base = '/api/v1/upstream'
const codes = Array.from({ length: 12 }, (_, i) => 'OFFLINE-INVENTORY-' + String(i + 1).padStart(2, '0'))

function transport(shop, dealer) {
  return async (suffix, input, status = 200, options = {}) => {
    const method = options.method ?? (input || suffix === '/ping' || suffix.endsWith('/cancel') ? 'POST' : 'GET')
    const path = base + suffix
    const body = options.raw ?? (input ? JSON.stringify(input) : '')
    const ts = options.ts ?? String(Math.floor(shop.sim.clock() / 1000))
    const message = [method, path.split('?')[0], ts, createHash('md5').update(body).digest('hex')].join('\n')
    const signature = createHmac('sha256', dealer.secret).update(message).digest('hex')
    const res = await shop.remote(shop.origin + path, {
      method,
      headers: {
        'Dujiao-Next-Api-Key': dealer.key, 'Dujiao-Next-Timestamp': ts,
        'Dujiao-Next-Signature': signature, ...(body && { 'Content-Type': 'application/json' }), ...options.headers,
      },
      body: body || undefined,
    })
    const result = await res.json()
    if (Array.isArray(status)) assert.ok(status.includes(res.status))
    else assert.equal(res.status, status, suffix + ' ' + (result.error_code ?? ''))
    assert.equal(result.ok, res.status === 200)
    assert.match(res.headers.get('cache-control'), /no-store/)
    assert.match(res.headers.get('x-robots-tag'), /noindex/)
    if (!result.ok) assert.deepEqual(Object.keys(result).sort(), ['error_code', 'error_message', 'ok'])
    return result
  }
}

async function issue(shop, name) {
  const dealer = await shop.admin('dealer', { name, kind: 'dujiao' })
  const route = 'dealers/' + dealer.id + '/'
  const deposit = (data) => shop.admin(route + 'deposit', data)
  async function topup(amount = '20') {
    const draft = { amount, action: 'topup', reference: id() }
    const pending = await deposit(draft)
    assert.equal(pending.state, 'pending')
    assert.equal((await deposit(draft)).id, pending.id)
    shop.sim.fund(pending.address)
    shop.sim.step()
    const status = { ...draft, action: 'status' }
    assert.equal((await deposit(status)).state, 'delivered')
    assert.equal((await deposit(status)).id, pending.id)
    return status
  }
  return { dealer, route, deposit, topup, send: transport(shop, dealer) }
}

const order = (extra) => ({ downstream_order_no: 'DJ-20261227_001-01', sku_id: 1, quantity: 2, ...extra })

async function warehouse(t, count = 4) {
  const shop = await store(t)
  const data = local({ wholesale: '2.5', codes: codes.slice(0, count) })
  const product = (await shop.open(merchant({ firstProduct: data }))).id
  const db = shop.env.DB
  const inventory = () => one(db, 'SELECT stock,held,sold FROM products WHERE id=?', product)
  return { shop, db, product, inventory, ...await issue(shop, '独角分销店') }
}

test('separate Dujiao dealer credentials and signed requests, with owner-only prepaid invoices', async (t) => {
  const { shop, db, dealer, topup, deposit, send, route } = await warehouse(t)
  assert.match(dealer.key, /^dj_[a-f0-9]{32}$/)
  assert.match(dealer.secret, /^djs_[a-f0-9]{64}$/)
  assert.notEqual(dealer.id, dealer.key)
  const normal = await shop.admin('dealer', { name: '另一家' })
  const dashboard = await shop.dash()
  assert.equal(dashboard.dealers.find((d) => d.id === dealer.id).kind, 'dujiao')
  assert.equal(dashboard.dealers.find((d) => d.id === normal.id).kind, undefined)
  const saved = await one(db, 'SELECT * FROM dujiao_dealers WHERE dealer=?', dealer.id)
  for (const secret of [dealer.key, dealer.secret]) {
    assert.ok(!JSON.stringify([saved, dashboard]).includes(secret))
  }
  await error(shop.request('/api/admin/dealer', { name: '其它', kind: 'unknown' }, 'admin'), 400, 'bad_request')
  const data = { action: 'topup', amount: '2', reference: id() }
  await error(shop.request('/api/admin/' + route + 'deposit', data), 401, 'unauthorized')
  await error(shop.request('/api/admin/dealers/' + normal.id + '/deposit', data, 'admin'), 404, 'not_found')
  await error(shop.request('/api/admin/' + route + 'deposit', { ...data, action: 'add' }, 'admin'), 400, 'bad_request')
  await error(shop.remote(shop.origin + '/api/peer', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dealer-key': dealer.id,
      authorization: 'Bearer ' + dealer.secret }, body: JSON.stringify(data),
  }), 403, 'forbidden')
  assert.equal((await transport(shop, normal)('/ping', null, 401)).error_code, 'invalid_api_key')
  assert.equal((await send('/ping')).balance, '0.00')
  const status = await topup('5.000001')
  assert.equal((await send('/ping')).balance, '5.000001')
  await error(shop.request('/api/admin/' + route + 'deposit', { ...status, amount: '6' }, 'admin'), 409, 'conflict')
  await shop.admin(route + 'status', { active: false })
  assert.equal((await send('/ping', null, 403)).error_code, 'user_disabled')
  assert.equal((await deposit(status)).state, 'delivered')
  await error(shop.request('/api/admin/' + route + 'deposit', data, 'admin'), 409, 'conflict')
  await shop.admin(route + 'status', { active: true })
  assert.equal((await send('/ping')).balance, '5.000001')
})

test('Dujiao API follows timestamp, body and origin rules before purchase', async (t) => {
  const { shop, send, topup, inventory } = await warehouse(t)
  await topup()
  const ts = Math.floor(shop.sim.clock() / 1000)
  for (const diff of [-60, 60]) await send('/ping', null, 200, { ts: String(ts + diff) })
  for (const diff of [-61, 61]) {
    assert.equal((await send('/ping', null, 401, { ts: String(ts + diff) })).error_code, 'timestamp_expired')
  }
  assert.equal((await send('/ping', null, 401, { ts: 'now' })).error_code, 'invalid_timestamp')
  await send('/ping', null, 413, { raw: '{}' })
  await send('/ping', null, 403, { headers: { origin: shop.origin } })
  await send('/categories', null, 403, { headers: { 'sec-fetch-site': 'same-origin' } })
  await send('/orders?x=1', order(), 400)
  await send('/orders', order(), 401, { headers: { 'Dujiao-Next-Signature': '0'.repeat(64) } })
  await send('/orders', order(), 415, { headers: { 'content-type': 'text/plain' } })
  await send('/orders', order(), 413, { raw: 'a'.repeat(4097) })
  await send('/orders', order(), 400, { raw: '{' })
  await send('/orders', order(), 400, { raw: '[]' })
  for (const wrong of [
    { quantity: 0 }, { quantity: 11 }, { quantity: 2.5 }, { sku_id: '1' }, { sku_id: 0 },
    { downstream_order_no: '' }, { downstream_order_no: '名' }, { downstream_order_no: 'x'.repeat(65) },
    { manual_form_data: { body: 'not an automated delivery' } }, { downstream_order_no: undefined },
  ]) await send('/orders', order(wrong), 400)
  assert.equal((await send('/ping')).balance, '20.00')
  assert.equal((await inventory()).stock, 4)
})

test('ten units produce one ledger item, no duplicated debit on concurrent retries, and stable original delivery', async (t) => {
  const { shop, db, product, inventory, topup, send, route } = await warehouse(t, 11)
  await topup('36.50')
  const data = order({ quantity: 10, trace_id: 'test', callback_url: 'https://callbacks.example/ignored' })
  const [first, ...retries] = await Promise.all(Array.from({ length: 6 }, () => send('/orders', data)))
  assert.equal(first.amount, '25')
  assert.equal(first.currency, 'USDT')
  assert.equal(first.status, 'delivered')
  assert.equal(first.fulfillment, undefined)
  for (const duplicate of retries) assert.deepEqual(duplicate, first)
  assert.equal((await send('/ping')).balance, '11.50')
  const path = '/orders/' + first.order_id
  const detail = await send(path)
  assert.equal(detail.items[0].quantity, 10)
  assert.equal(detail.fulfillment.payload, codes.slice(0, 10).join('\n'))
  assert.equal((await send(path + '/cancel', null, 409)).error_code, 'cancel_not_allowed')
  const { rows } = await shop.admin(route + 'ledger?q=' + data.downstream_order_no)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, first.order_no)
  assert.equal(rows[0].amount, '-25')
  assert.equal((await one(db, 'SELECT COUNT(*) n FROM wholesale_orders')).n, 1)
  assert.deepEqual({ ...await inventory() }, { stock: 1, sold: 10, held: 0 })
  await assert.rejects(run(db, "UPDATE codes SET owner=?,state='sent' WHERE state='free'", first.order_no), /invalid_inventory/)
  assert.equal((await send('/orders', order({ quantity: 1 }), 409)).error_code, 'duplicate_order')
  await shop.admin('product', { ...local(), codes: [], name: '新名称', id: product, active: false, wholesale: '2.80' })
  assert.deepEqual(await send('/orders', data), first)
  await shop.admin('shop', merchant({ open: false }))
  assert.deepEqual(await send(path), detail)
  assert.deepEqual(await send('/orders', data), first)
  await shop.admin(route + 'status', { active: false })
  await send(path, null, 403)
  await shop.admin(route + 'status', { active: true })
  assert.deepEqual(await send(path), detail)
  assert.equal((await send('/ping')).balance, '11.50')
})

test('the original offer cannot buy at a new price, even between quote and checkout', async (t) => {
  const { shop, product, topup, send } = await warehouse(t)
  await topup()
  const update = (price, active = true) =>
    shop.admin('product', local({ id: product, wholesale: price, active, codes: [], name: '改名' }))
  const current = async () => (await send('/products')).items.map((p) => p.id)
  await update('2.50')
  assert.deepEqual(await current(), [1])
  await update('2.500001')
  assert.deepEqual(await current(), [])
  await update('2.51', false)
  assert.deepEqual(await current(), [])
  await update('2.51')
  assert.deepEqual(await current(), [2])
  assert.equal((await send('/orders', order(), 400)).error_code, 'sku_unavailable')
  assert.equal((await send('/orders', order({ sku_id: 2 }))).amount, '5.02')
  await update('2.50')
  assert.deepEqual(await current(), [1])
  assert.equal((await send('/orders', order(), 409)).error_code, 'duplicate_order')
  assert.equal((await send('/ping')).balance, '14.98')
})

test('prepaid amount and every requested unit are delivered atomically, with no partial debit', async (t) => {
  const { shop, db, topup, product, send, inventory } = await warehouse(t, 3)
  const data = order()
  assert.equal((await send('/orders', data, 402)).error_code, 'insufficient_balance')
  await topup('20')
  assert.equal((await send('/orders', order({ quantity: 4 }), 409)).error_code, 'insufficient_stock')
  assert.equal((await send('/ping')).balance, '20.00')
  assert.deepEqual({ ...await inventory() }, { stock: 3, held: 0, sold: 0 })
  for (const table of ['dujiao_orders', 'wholesale_orders']) {
    assert.equal((await one(db, 'SELECT count(*) AS n FROM ' + table)).n, 0)
  }
  const reserved = await shop.order(proof(), retail(product))
  assert.equal(reserved.state, 'pending')
  const orders = [data, order({ downstream_order_no: 'SECOND' })]
  const results = await Promise.all(orders.map((o) => send('/orders', o, [200, 409])))
  const ledger = await shop.admin('dealers/' + (await shop.dash()).dealers[0].id + '/ledger')
  const debit = ledger.rows.find((r) => r.kind === 'wholesale')
  assert.equal(ledger.rows.length, 2)
  assert.equal(ledger.balance, '15')
  assert.deepEqual({ ...await inventory() }, { stock: 0, held: 1, sold: 2 })
  const winner = orders.find((o) => o.downstream_order_no === debit.reference)
  assert.ok(winner)
  const receipt = await send('/orders', winner)
  const loser = orders.find((o) => o !== winner)
  assert.equal((await send('/orders', loser, 409)).error_code, 'insufficient_stock')
  assert.equal((await send('/orders/' + receipt.order_id)).fulfillment.payload, codes.slice(1, 3).join('\n'))
  assert.deepEqual(results.filter((r) => r.ok), [receipt])
  assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.error_code), ['insufficient_stock'])
  shop.sim.fund(reserved.address)
  shop.sim.step()
  await shop.tick()
  assert.deepEqual({ ...await inventory() }, { stock: 0, held: 0, sold: 3 })
})

test('reference and order access are scoped to a single dealer and plain CloudShop clients can source an item', async (t) => {
  const { shop, dealer, topup, send } = await warehouse(t)
  await topup()
  const other = await issue(shop, '第二家')
  await other.topup()
  const site = { ...dealer, origin: shop.origin }
  const options = { fetch: shop.remote }
  const { items } = await catalogue(site, options)
  const sku = items[0]
  assert.equal(sku.price, '2.50')
  const invoice = { ...sku, orderId: 'DJ-Test-02', cost: sku.price }
  assert.deepEqual(await quote(site, invoice, options), { ...sku, balance: '20.00' })
  const result = await purchase(site, invoice, options)
  assert.equal(result.state, 'waiting')
  const check = await lookup(site, { ...invoice, ...result }, options)
  assert.equal(check.state, 'delivered')
  assert.equal(check.code, codes[0])
  const first = '/orders/' + result.remoteId
  assert.equal((await other.send(first, null, 404)).error_code, 'order_not_found')
  assert.equal((await other.send(first + '/cancel', null, 404)).error_code, 'order_not_found')
  const also = await other.send('/orders', order({ downstream_order_no: invoice.orderId, quantity: 1 }))
  assert.notEqual(also.order_id, Number(result.remoteId))
  const second = '/orders/' + also.order_id
  assert.equal((await other.send(second)).fulfillment.payload, codes[1])
  assert.equal((await send(second, null, 404)).error_code, 'order_not_found')
  for (const client of [send, other.send]) assert.equal((await client('/ping')).balance, '17.50')
})

test('version one already published stock is mapped once, superseded wholesale triggers are replaced', async (t) => {
  const shop = await store(t)
  const db = shop.env.DB
  const ctx = { db, env: shop.env }
  await db.batch(tables.map((query) => sql(db, query)))
  await run(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,1,?)', await tag(ctx, 'schema', 'v1'))
  await run(db, "CREATE TRIGGER wholesale_stock AFTER INSERT ON wholesale_orders BEGIN SELECT RAISE(ABORT,'version_one'); END")
  await run(db, "INSERT INTO shop VALUES(1,'Legacy','','','',?,1,'hosted',1,1)", merchant().treasury)
  const pid = id('p_')
  await run(db, "INSERT INTO products(id,name,category,description,price,active,wholesale,origin,created,updated) VALUES(?,'A','','',5000000,1,1000000,'local',1,1)", pid)
  const unknown = transport(shop, { key: id('dj_'), secret: 'djs_' + id() + id() })
  await unknown('/ping', null, 401)
  assert.equal((await one(db, 'SELECT version FROM app_meta WHERE id=1')).version, 1)
  await shop.login()
  await shop.login()
  await shop.admin('stock', { id: pid, codes: codes.slice(0, 2) })
  const { topup, send } = await issue(shop, '分销')
  await topup()
  assert.deepEqual((await send('/products')).items.map((p) => p.id), [1])
  const paid = await send('/orders', order())
  assert.equal((await send('/orders/' + paid.order_id)).fulfillment.payload, codes.slice(0, 2).join('\n'))
})
