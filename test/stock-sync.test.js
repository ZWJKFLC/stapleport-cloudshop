import assert from 'node:assert/strict'
import test from 'node:test'
import { id, one } from '../src/basic.js'
import { nextStock, syncStock } from '../src/vendors.js'
import { error, local, merchant, proof, purchase, simulated, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

const minutes = (n) => n * 60000
const terms = (item) => ({
  productId: item.productId,
  skuId: item.skuId,
  price: '5.25',
  active: true,
  expectedCost: item.price,
  currency: item.currency,
})
const context = (s) => ({
  db: s.env.DB,
  env: s.env,
  clock: s.sim.clock,
  vendorFetch: (...args) => s.options.vendorFetch(...args),
})
const fixture = (options) => createSupplyFixture({ stock: 4, price: '2.00', balance: '20.00', ...options })

async function retail(t, options) {
  const source = fixture(options)
  const s = await store(t, { options: { vendorFetch: source.fetch } })
  await s.open(merchant())
  const { id: sid } = await s.admin('supplier', source.supplier)
  const path = 'suppliers/' + sid + '/import'
  const { id: pid } = await s.admin(path, terms(source.item))
  const ctx = context(s)
  const change = (options) => {
    const next = fixture(options)
    s.options.vendorFetch = next.fetch
    return next
  }
  const read = () => one(ctx.db, 'SELECT * FROM products WHERE id=?', pid)
  const sync = () => syncStock(ctx, pid)
  const auto = () => nextStock(ctx)
  const storefront = async () => (await s.data('/api/shop')).products.find((p) => p.id === pid)
  return { source, s, sid, pid, path, ctx, change, read, sync, auto, storefront }
}

async function overlap(s, first, second) {
  const send = s.options.vendorFetch
  const reached = Promise.withResolvers()
  const resume = Promise.withResolvers()
  s.options.vendorFetch = async (url, init) => {
    const result = await send(url, init)
    if (url.endsWith('/products/501')) {
      s.options.vendorFetch = send
      reached.resolve()
      await resume.promise
    }
    return result
  }
  const pending = first()
  try {
    await Promise.race([reached.promise, pending.then(() => assert.fail('expected a quote'))])
    await second()
  } finally {
    resume.resolve()
  }
  return pending
}

test('sold-out stock reopens after 15 minutes with one read-only quote, even with concurrent ticks', async (t) => {
  const { s, pid, change, read, auto, storefront } = await retail(t, { stock: 0 })
  const initial = await read()
  assert.equal(initial.stock_checked, s.sim.clock())
  assert.equal(initial.stock, 0)
  const restocked = change({ stock: 5, balance: '11.00' })
  s.sim.step(minutes(15) - 1)
  assert.equal(await auto(), false)
  assert.equal(restocked.calls.length, 0)
  s.sim.step(1)
  const results = await Promise.all([auto(), auto(), auto()])
  assert.equal(results.filter(Boolean).length, 1)
  assert.deepEqual(restocked.calls.map((c) => c.path).sort(), ['/ping', '/products/501'])
  assert.equal(restocked.balance, '11.00')
  assert.equal((await s.dash()).suppliers[0].balance, '11.00')
  assert.equal((await storefront()).stock, 5)
  const p = await read()
  assert.equal(p.id, pid)
  assert.equal(p.stock_checked, s.sim.clock())
  assert.equal(p.stock_issue, null)
  assert.equal(p.stock_due, s.sim.clock() + minutes(15))
  assert.equal(p.updated, initial.updated)
  assert.equal(s.sim.records.size, 0)
})

test('automatic refresh takes the earliest active SKU only, skips closed shops and never purchases from peers', async (t) => {
  const sim = simulated()
  const issuer = await store(t, { sim, origin: 'https://warehouse.example' })
  await issuer.open(merchant())
  for (const label of ['A', 'B', 'C'])
    await issuer.admin('product', local({ name: label, wholesale: '2', codes: [label] }))
  const dealer = await issuer.admin('dealer', { name: '采购店铺' })
  const calls = []
  const s = await store(t, {
    sim,
    options: {
      vendorFetch: async (url, init) => {
        calls.push(JSON.parse(init.body))
        return issuer.remote(url, init)
      },
    },
  })
  await s.open(merchant({ firstProduct: local() }))
  const { id: sid } = await s.admin('supplier', {
    kind: 'peer',
    origin: issuer.origin,
    name: '上游',
    key: dealer.key,
    secret: dealer.secret,
  })
  const path = 'suppliers/' + sid + '/'
  const reference = id()
  const bill = await s.admin(path + 'topup', { amount: '10', reference })
  sim.fund(bill.address)
  sim.step()
  assert.equal((await s.admin(path + 'topup/' + reference)).state, 'delivered')
  const { items } = await s.admin(path + 'catalogue')
  const ids = []
  for (const [i, item] of items.entries()) {
    ids.push((await s.admin(path + 'import', { ...terms(item), active: i !== 0 })).id)
    sim.step(10)
  }
  const ctx = context(s)
  calls.length = 0
  sim.step(minutes(16))
  await s.admin('shop', merchant({ open: false }))
  assert.equal(await nextStock(ctx), false)
  assert.equal(calls.length, 0)
  await s.admin('shop', merchant())
  for (const i of [1, 2]) {
    assert.equal(await nextStock(ctx), true)
    assert.equal(calls.length, i)
    assert.deepEqual(calls.at(-1), { action: 'quote', productId: items[i].productId, skuId: items[i].skuId })
  }
  assert.equal(await nextStock(ctx), false)
  assert.equal(calls.length, 2)
  assert.equal((await issuer.dash()).dealers[0].balance, '10')
  const products = (await s.dash()).products
  assert(products.find((p) => p.id === ids[0]).stockCheckedAt < sim.clock() - minutes(15))
  for (const id of ids.slice(1)) assert.equal(products.find((p) => p.id === id).stockCheckedAt, sim.clock())
  assert.equal((await one(ctx.db, 'SELECT COUNT(*) n FROM orders')).n, 0)
})

test('manual refresh can inspect a paused listing without changing merchant edits or local stock', async (t) => {
  const { s, pid, ctx, change, read, sync, auto } = await retail(t)
  const localId = (await s.admin('product', local())).id
  const custom = {
    id: pid,
    name: '我的商品名',
    category: '独立分类',
    description: '自己的文案',
    price: '9.12',
    active: false,
  }
  await s.admin('product', custom)
  await s.admin('shop', merchant({ open: false }))
  const remote = change({ stock: null })
  s.sim.step(minutes(16))
  assert.equal(await auto(), false)
  await assert.rejects(syncStock(ctx, localId), { status: 404, code: 'not_found' })
  await assert.rejects(syncStock(ctx, 'unknown'), { status: 404, code: 'not_found' })
  assert.equal(remote.calls.length, 0)
  assert.deepEqual(await sync(), {
    ok: true,
    id: pid,
    stock: null,
    stockCheckedAt: s.sim.clock(),
    stockIssue: null,
  })
  const p = await read()
  assert.equal(p.name, custom.name)
  assert.equal(p.description, custom.description)
  assert.equal(p.category, custom.category)
  assert.equal(p.price, 9120000)
  assert.equal(p.active, 0)
  assert.equal((await one(ctx.db, 'SELECT stock FROM products WHERE id=?', localId)).stock, 1)
})

test('cost or currency changes stop sales until a matching quote or a confirmed import, retaining merchant names', async (t) => {
  const { s, pid, path, change, sync, read, storefront } = await retail(t)
  await s.admin('product', { id: pid, name: '保留此名', price: '5.25', active: true })
  for (const modified of [{ price: '1.99' }, { price: '2.01' }, { currency: 'USD' }]) {
    const remote = change(modified)
    const result = await sync()
    assert.equal(result.stockIssue, 'price_changed')
    const p = await read()
    assert.deepEqual([p.cost, p.currency, p.price, p.active, p.name], ['2.00', 'CNY', 5250000, 1, '保留此名'])
    const publicItem = await storefront()
    assert.equal(publicItem.stock, 0)
    assert(!('stockIssue' in publicItem))
    await error(s.request('/api/orders', purchase(pid), proof()), 409, 'supplier_unavailable')
    assert.equal(s.sim.records.size, 0)
    assert.equal(remote.orders.size, 0)
    change({})
    assert.equal((await sync()).stockIssue, null)
    assert.equal((await storefront()).stock, 4)
  }
  const newQuote = change({ price: '3.00', currency: 'USD', stock: 9 })
  await sync()
  const input = terms(newQuote.item)
  await error(
    s.request('/api/admin/' + path, { ...input, expectedCost: '2.00' }, 'admin'),
    409,
    'price_changed',
  )
  assert.equal((await read()).stock_issue, 'price_changed')
  assert.equal((await s.admin(path, input)).id, pid)
  const p = await read()
  assert.deepEqual([p.stock_issue, p.cost, p.currency, p.stock, p.name], [null, '3.00', 'USD', 9, '保留此名'])
  assert.equal((await s.order(proof(), purchase(pid))).state, 'pending')
})

test('outages suspend sales without inventing stock, back off for up to four hours and recover manually', async (t) => {
  const { s, read, sync, auto, change, storefront } = await retail(t)
  let requests = 0
  s.options.vendorFetch = async () => {
    requests++
    return Response.json({}, { status: 503 })
  }
  s.sim.step(minutes(15))
  for (const delay of [30, 60, 120, 240, 240]) {
    assert.equal(await auto(), true)
    const after = await read()
    assert.equal(after.stock, 4)
    assert.equal(after.stock_issue, 'supplier_unavailable')
    assert.equal(after.stock_checked, s.sim.clock())
    assert.equal(after.stock_due, s.sim.clock() + minutes(delay))
    assert.equal((await storefront()).stock, 0)
    const count = requests
    s.sim.step(minutes(delay) - 1)
    assert.equal(await auto(), false)
    assert.equal(requests, count)
    s.sim.step(1)
  }
  assert.equal((await sync()).stockIssue, 'supplier_unavailable')
  change({ stock: 7 })
  assert.equal((await sync()).stockIssue, null)
  const fresh = await read()
  assert.deepEqual([fresh.stock, fresh.stock_attempts, fresh.stock_due], [7, 0, s.sim.clock() + minutes(15)])
  assert.equal((await storefront()).stock, 7)
})

test('available funds cover all reservations plus the next purchase, and an unknown balance fails closed', async (t) => {
  const { s, pid, sync, change, storefront } = await retail(t)
  const token = proof()
  await s.order(token, purchase(pid))
  change({ stock: 5, balance: '3.99' })
  assert.deepEqual(await sync(), {
    ok: true,
    id: pid,
    stock: 4,
    stockCheckedAt: s.sim.clock(),
    stockIssue: 'insufficient_balance',
  })
  assert.equal((await storefront()).stock, 0)
  await error(s.request('/api/orders', purchase(pid), proof()), 409, 'supplier_unavailable')
  const remote = change({ stock: 5, balance: '4.00' })
  s.options.vendorFetch = async (url, init) => {
    const response = await remote.fetch(url, init)
    if (!url.endsWith('/ping')) return response
    return Response.json({ ...(await response.json()), balance: null })
  }
  assert.equal((await sync()).stockIssue, 'supplier_unavailable')
  s.options.vendorFetch = remote.fetch
  assert.equal((await sync()).stockIssue, null)
  assert.equal((await storefront()).stock, 4)
  assert.equal((await s.order(proof(), purchase(pid))).state, 'pending')
  assert.equal(remote.orders.size, 0)
})

test('sync deducts reservations and releases just the upstream remainder even after a stock drop', async (t) => {
  const { s, pid, read, change, auto, sync } = await retail(t)
  const tokens = [proof(), proof(), proof()]
  for (const token of tokens) await s.order(token, purchase(pid))
  change({ stock: 1 })
  s.sim.step(minutes(15))
  assert.equal(await auto(), true)
  const held = await read()
  assert.deepEqual([held.stock, held.held, held.stock_deficit], [0, 3, 2])
  s.sim.step(minutes(16))
  await Promise.all(tokens.map((token) => s.refresh(token)))
  const expired = await read()
  assert.deepEqual([expired.stock, expired.held, expired.stock_deficit], [1, 0, 0])
  change({ stock: null })
  await sync()
  const token = proof()
  await s.order(token, purchase(pid))
  assert.equal((await sync()).stock, null)
  s.sim.step(minutes(31))
  await s.refresh(token)
  assert.equal((await read()).stock, null)
})

test('stale automatic quotes cannot overwrite a newer manual sync or its balance', async (t) => {
  const { s, change, auto, sync, read } = await retail(t)
  s.sim.step(minutes(15))
  await overlap(s, auto, async () => {
    change({ stock: 0, balance: '7.00' })
    assert.equal((await sync()).stock, 0)
  })
  assert.equal((await read()).stock, 0)
  assert.equal((await s.dash()).suppliers[0].balance, '7.00')
  assert.equal(await auto(), false)
})

test('a reservation invalidates a refresh in flight and preserves held inventory', async (t) => {
  const { s, pid, read, sync } = await retail(t)
  await assert.rejects(
    overlap(s, sync, async () => {
      assert.equal((await s.order(proof(), purchase(pid))).state, 'pending')
    }),
    { status: 409, code: 'conflict' },
  )
  const after = await read()
  assert.deepEqual([after.stock, after.held, after.stock_deficit], [3, 1, 0])
})

test('a new stock warning invalidates a delayed preflight before any payment address is issued', async (t) => {
  const { s, pid, change, sync, read } = await retail(t)
  const stale = await overlap(
    s,
    () => s.request('/api/orders', purchase(pid), proof()),
    async () => {
      change({ price: '2.01' })
      assert.equal((await sync()).stockIssue, 'price_changed')
    },
  )
  await error(stale, 409, 'conflict')
  assert.equal(s.sim.records.size, 0)
  assert.equal((await read()).held, 0)
})

test('a stale import cannot overwrite a later edit, even in the same millisecond', async (t) => {
  const { s, sid, source, pid, ctx, read, path } = await retail(t)
  const before = await read()
  const input = { ...terms(source.item), existingId: pid, expectedUpdated: before.updated }
  const send = (data) => s.request('/api/admin/' + path, data, 'admin')
  const generation = async () =>
    (await one(ctx.db, 'SELECT generation FROM suppliers WHERE id=?', sid)).generation
  const initial = await generation()
  await error(send({ ...input, existingId: null }), 409, 'conflict')
  await error(send({ ...input, expectedUpdated: before.updated - 1 }), 409, 'conflict')
  const stale = await overlap(
    s,
    () => send(input),
    () =>
      s.admin('product', {
        id: pid,
        name: '保留此名称',
        description: '保留此说明',
        price: '7',
        category: '数字资料',
        active: false,
      }),
  )
  await error(stale, 409, 'conflict')
  const edited = await read()
  assert.ok(edited.updated > before.updated)
  assert.equal(await generation(), initial)
  assert.deepEqual(
    [edited.name, edited.description, edited.price, edited.active],
    ['保留此名称', '保留此说明', 7000000, 0],
  )
  const committed = { ...input, price: '7', active: false, expectedUpdated: edited.updated }
  assert.equal((await send(committed)).status, 200)
  await error(send(committed), 409, 'conflict')
  assert.equal(await generation(), initial + 1)
  assert.ok((await read()).updated > edited.updated)
})

test('the admin route refreshes only the requested SKU and cron gives order checks priority', async (t) => {
  const { s, pid, read, change } = await retail(t)
  const pending = await s.order(proof(), purchase(pid))
  const initial = await read()
  const out = change({ stock: 0 })
  s.sim.step(minutes(15))
  assert.equal(await s.tick(), true)
  assert.equal(s.sim.record(pending.address).queries, 1)
  assert.equal(out.calls.length, 0)
  assert.equal((await read()).stock_checked, initial.stock_checked)
  assert.equal(await s.tick(), true)
  assert.equal((await read()).stock, 0)
  const source = change({ stock: 3 })
  const endpoint = 'products/' + pid + '/sync'
  await error(s.request('/api/admin/' + endpoint, {}), 401, 'unauthorized')
  assert.equal(source.calls.length, 0)
  const result = await s.admin(endpoint, {})
  assert.deepEqual(result, { ok: true, id: pid, stock: 2, stockIssue: null, stockCheckedAt: s.sim.clock() })
  assert.equal(source.orders.size, 0)
  assert.equal(await s.tick(), false)
})

test('only first confirmed credit wakes balance-blocked listings, and repeated status checks are idempotent', async (t) => {
  const sim = simulated()
  const issuer = await store(t, { sim, origin: 'https://warehouse.example' })
  await issuer.open(merchant({ firstProduct: local({ wholesale: '2' }) }))
  const dealer = await issuer.admin('dealer', { name: '采购商' })
  const s = await store(t, { sim, options: { vendorFetch: issuer.remote } })
  await s.open(merchant())
  const { id: sid } = await s.admin('supplier', {
    kind: 'peer',
    origin: issuer.origin,
    name: '上游',
    key: dealer.key,
    secret: dealer.secret,
  })
  const path = 'suppliers/' + sid + '/'
  const { items } = await s.admin(path + 'catalogue')
  const { id: pid } = await s.admin(path + 'import', terms(items[0]))
  const read = () => one(s.env.DB, 'SELECT * FROM products WHERE id=?', pid)
  const initial = await read()
  assert.equal(initial.stock_issue, 'insufficient_balance')
  const add = async () => {
    const reference = id()
    const invoice = await s.admin(path + 'topup', { amount: '1', reference })
    const check = () => s.admin(path + 'topup/' + reference)
    assert.equal((await check()).state, 'pending')
    assert.equal(await s.tick(), false)
    sim.fund(invoice.address)
    sim.step()
    assert.equal((await check()).state, 'delivered')
    assert.equal((await read()).stock_due, sim.clock())
    assert.equal(await s.tick(), true)
    return check
  }
  const status = await add()
  const short = await read()
  assert.equal(short.stock_issue, 'insufficient_balance')
  assert.equal(short.stock_due, sim.clock() + minutes(15))
  await Promise.all([status(), status()])
  assert.equal((await read()).stock_version, short.stock_version)
  assert.equal(await s.tick(), false)
  await add()
  assert.equal((await read()).stock_issue, null)
  assert.equal((await s.data('/api/shop')).products[0].stock, 1)
  assert.equal((await issuer.dash()).dealers[0].balance, '2')
})
