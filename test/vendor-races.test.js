import assert from 'node:assert/strict'
import test from 'node:test'
import { id, one } from '../src/basic.js'
import { error, hash, local, merchant, proof, purchase, raw, simulated, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

async function interleave(s, match, first, second) {
  const send = s.options.vendorFetch
  const intercepted = Promise.withResolvers()
  const resume = Promise.withResolvers()
  s.options.vendorFetch = async (url, init) => {
    const response = await send(url, init)
    if (match(url, init)) {
      s.options.vendorFetch = send
      intercepted.resolve()
      await resume.promise
    }
    return response
  }
  const earlier = first()
  let later
  try {
    await Promise.race([intercepted.promise, earlier.then(() => assert.fail('expected an upstream request'))])
    later = await second()
  } finally {
    resume.resolve()
  }
  return [await earlier, later]
}

const peerAction = (action) => (url, init) => JSON.parse(init.body).action === action
const productQuote = (url) => url.endsWith('/products/501')
const itemInput = (item) => ({
  productId: item.productId,
  skuId: item.skuId,
  price: '5.25',
  expectedCost: item.price,
  currency: item.currency,
  active: true,
})

async function supplierStore(t, stock = 3) {
  const fixture = (stock) => createSupplyFixture({ stock, price: '2.00', balance: '20.00' })
  const upstream = fixture(stock)
  const s = await store(t, { options: { vendorFetch: upstream.fetch } })
  await s.open(merchant())
  const { id: sid } = await s.admin('supplier', upstream.supplier)
  const path = 'suppliers/' + sid + '/import'
  const input = itemInput(upstream.item)
  const sync = () => s.admin(path, input)
  const { id: pid } = await sync()
  const restock = async (count) => {
    const next = fixture(count)
    s.options.vendorFetch = next.fetch
    assert.equal((await sync()).id, pid)
    return next
  }
  const reserve = async () => {
    const token = proof()
    const row = await s.order(token, purchase(pid))
    assert.equal(row.state, 'pending')
    return { ...row, token }
  }
  const inventory = async () => {
    const p = await one(s.env.DB, 'SELECT stock,held,stock_deficit,sold FROM products WHERE id=?', pid)
    return [p.stock, p.held, p.stock_deficit, p.sold]
  }
  const resyncRequest = () => s.request('/api/admin/' + path, input, 'admin')
  return { s, pid, reserve, restock, sync, resyncRequest, inventory }
}

async function partners(t) {
  const sim = simulated()
  const issuer = await store(t, { origin: 'https://warehouse.example', sim })
  await issuer.open(merchant({ firstProduct: local({ wholesale: '2', codes: ['WAREHOUSE-A'] }) }))
  await issuer.admin('product', local({ name: 'Second SKU', wholesale: '2', codes: ['WAREHOUSE-B'] }))
  const dealer = await issuer.admin('dealer', { name: '店铺' })
  const s = await store(t, { sim, options: { vendorFetch: issuer.remote } })
  await s.open(merchant())
  const { id: sid } = await s.admin('supplier', {
    name: '上游',
    kind: 'peer',
    origin: issuer.origin,
    key: dealer.key,
    secret: dealer.secret,
  })
  const path = 'suppliers/' + sid + '/'
  const topup = async (amount) => {
    const reference = id()
    const invoice = await s.admin(path + 'topup', { amount, reference })
    const status = () => s.admin(path + 'topup/' + reference)
    return { invoice, status, reference }
  }
  const importItems = async () => {
    const { items } = await s.admin(path + 'catalogue')
    const result = []
    for (const item of items) result.push((await s.admin(path + 'import', itemInput(item))).id)
    return result
  }
  const balance = async () => (await issuer.dash()).dealers[0].balance
  return { s, issuer, sim, topup, importItems, balance }
}

test('late peer snapshots cannot re-open payment instructions, lower receipts by one wei or clear settled net', async (t) => {
  const { s, issuer, sim, topup, balance } = await partners(t)
  const { invoice, status } = await topup('5')
  const race = async (update) => {
    const [delayed, fresh] = await interleave(s, peerAction('status'), status, async () => {
      await update()
      sim.step()
      return status()
    })
    assert.deepEqual(delayed, fresh)
    return fresh
  }
  const partial = await race(() => sim.fund(invoice.address, { state: 'partial', received: raw('1') }))
  assert.equal(partial.state, 'partial')
  assert.equal(partial.received, '1')
  const more = await race(() =>
    sim.fund(invoice.address, { state: 'partial', received: String(BigInt(raw('1')) + 1n) }),
  )
  assert.equal(more.received, '1.000000000000000001')
  assert.equal(await balance(), '0')
  const paid = await race(() => sim.fund(invoice.address))
  assert.equal(paid.state, 'delivered')
  assert.equal(paid.net, null)
  const settled = await race(async () => {
    sim.fund(invoice.address, {
      state: 'collected',
      swept: raw('5'),
      extra: { tx: hash(), net: raw('4.95') },
    })
    await issuer.admin('orders/' + invoice.id + '/refresh', {})
  })
  assert.equal(settled.net, '4.95')
  assert.equal(await balance(), '5')
})

test('confirming and review do not roll back to pending even before a receipt is available', async (t) => {
  const { s, sim, topup } = await partners(t)
  for (const state of ['confirming', 'review']) {
    const { invoice, status } = await topup('5')
    const [delayed, fresh] = await interleave(s, peerAction('status'), status, async () => {
      sim.record(invoice.address).state = state
      sim.step()
      return status()
    })
    assert.equal(fresh.state, state)
    assert.deepEqual(delayed, fresh)
  }
})

test('the latest partial or confirming response wins at equal amounts and sequential changes still work', async (t) => {
  const { s, sim, topup } = await partners(t)
  const { invoice, status } = await topup('5')
  const record = sim.fund(invoice.address, { state: 'partial', received: raw('1') })
  sim.step()
  assert.equal((await status()).state, 'partial')
  for (const state of ['confirming', 'partial']) {
    const [delayed, fresh] = await interleave(s, peerAction('status'), status, async () => {
      record.state = state
      sim.step()
      return status()
    })
    assert.equal(fresh.state, state)
    assert.equal(fresh.received, '1')
    assert.deepEqual(delayed, fresh)
  }
})

test('a quote made before another SKU consumes the last balance cannot authorize a second checkout', async (t) => {
  const { s, sim, topup, importItems, balance } = await partners(t)
  const { invoice, status } = await topup('2')
  sim.fund(invoice.address)
  sim.step()
  assert.equal((await status()).state, 'delivered')
  const [a, b] = await importItems()
  const token = proof()
  const order = await s.order(token, purchase(a))
  sim.fund(order.address)
  sim.step()
  const buyB = () => s.request('/api/orders', purchase(b), proof())
  const [stale, done] = await interleave(s, peerAction('quote'), buyB, () => s.refresh(token))
  assert.equal(done.state, 'delivered')
  await error(stale, 409, 'conflict')
  assert.equal(await balance(), '0')
  await error(buyB(), 409, 'supplier_unavailable')
  assert.equal(sim.records.size, 2)
})

test('review keeps the last SKU reserved until an authoritative empty expiry, invalidating in-flight imports', async (t) => {
  const { s, pid, reserve, sync, resyncRequest, inventory } = await supplierStore(t, 1)
  const held = await reserve()
  const record = s.sim.record(held.address)
  record.state = 'review'
  s.sim.step()
  assert.equal((await s.refresh(held.token)).state, 'review')
  await sync()
  assert.deepEqual(await inventory(), [0, 1, 0, 0])
  await error(s.request('/api/orders', purchase(pid), proof()), 409, 'out_of_stock')
  record.state = 'pending'
  s.sim.step(1800001)
  const [stale] = await interleave(s, productQuote, resyncRequest, () =>
    s.admin('orders/' + held.id + '/refresh', {}),
  )
  await error(stale, 409, 'conflict')
  assert.equal((await s.lookup(held.token)).state, 'expired')
  assert.deepEqual(await inventory(), [1, 0, 0, 0])
})

test('stale synchronizations cannot replace a newer sold-out snapshot or create stock on expiry', async (t) => {
  const { s, pid, reserve, restock, resyncRequest, inventory } = await supplierStore(t)
  const a = await reserve()
  const b = await reserve()
  const [stale] = await interleave(s, productQuote, resyncRequest, () => restock(0))
  await error(stale, 409, 'conflict')
  assert.deepEqual(await inventory(), [0, 2, 2, 0])
  s.sim.step(1800001)
  await Promise.all([s.refresh(a.token), s.refresh(b.token), s.refresh(a.token)])
  assert.deepEqual(await inventory(), [0, 0, 0, 0])
  assert.equal((await s.data('/api/shop')).products[0].stock, 0)
  await error(s.request('/api/orders', purchase(pid), proof()), 409, 'out_of_stock')
})

test('a sold-out sync cancels an older preflight without issuing an invoice', async (t) => {
  const { s, pid, restock, inventory } = await supplierStore(t)
  const token = proof()
  const [stale] = await interleave(
    s,
    productQuote,
    () => s.request('/api/orders', purchase(pid), token),
    () => restock(0),
  )
  await error(stale, 409, 'conflict')
  assert.equal(s.sim.records.size, 0)
  assert.deepEqual(await inventory(), [0, 0, 0, 0])
  await restock(1)
  assert.equal((await s.order(token, purchase(pid))).state, 'pending')
  assert.deepEqual(await inventory(), [0, 1, 0, 0])
})

test('three reservations and a reduced upstream stock of one release exactly one unit', async (t) => {
  const { s, reserve, restock, inventory } = await supplierStore(t)
  const a = await reserve()
  const b = await reserve()
  const c = await reserve()
  await restock(1)
  assert.deepEqual(await inventory(), [0, 3, 2, 0])
  s.sim.step(1800001)
  await s.refresh(a.token)
  assert.deepEqual(await inventory(), [0, 2, 1, 0])
  await Promise.all([s.refresh(b.token), s.refresh(c.token), s.refresh(c.token)])
  assert.deepEqual(await inventory(), [1, 0, 0, 0])
  await reserve()
  assert.deepEqual(await inventory(), [0, 1, 0, 0])
})

test('first Dujiao dispatch looks up the delivery once and consumed stock is not released by other expiries', async (t) => {
  const { s, reserve, restock, inventory } = await supplierStore(t)
  const a = await reserve()
  const b = await reserve()
  const c = await reserve()
  const upstream = await restock(1)
  s.sim.fund(a.address)
  s.sim.step()
  const delivered = await s.refresh(a.token)
  assert.equal(delivered.state, 'delivered')
  assert.deepEqual(delivered.codes, [upstream.code])
  assert.deepEqual(await inventory(), [0, 2, 2, 1])
  s.sim.step(1800001)
  await Promise.all([s.refresh(a.token), s.refresh(b.token), s.refresh(c.token), s.tick()])
  assert.deepEqual(await inventory(), [0, 0, 0, 1])
  assert.deepEqual(
    upstream.calls.filter((c) => c.path.startsWith('/orders')).map((c) => c.path),
    ['/orders', '/orders/241'],
  )
  assert.equal(upstream.balance, '18.00')
})

test('a later restock clears the deficit and unlimited stock survives reservations and expiry', async (t) => {
  const { s, reserve, restock, inventory } = await supplierStore(t)
  const a = await reserve()
  await restock(0)
  assert.deepEqual(await inventory(), [0, 1, 1, 0])
  await restock(5)
  assert.deepEqual(await inventory(), [4, 1, 0, 0])
  await restock(null)
  const b = await reserve()
  assert.deepEqual(await inventory(), [null, 2, 0, 0])
  s.sim.step(1800001)
  await Promise.all([s.refresh(a.token), s.refresh(b.token)])
  assert.deepEqual(await inventory(), [null, 0, 0, 0])
})
