import test from 'node:test'
import assert from 'node:assert/strict'
import { retryTime, transport } from '../src/payment/transport.js'
import { base, orderRow, supplierShop } from './multichain-fixture.js'
import { hash, local, merchant, proof, purchase, raw, store } from './shop-fixture.js'

async function settled(t, { early = false, kind, limit } = {}) {
  const { s, net, invoice, dispatches } = await supplierShop(t, 'hosted', { kind })
  const start = net.now()
  const { order, refreshAdmin } = await invoice(base)
  const [hosted] = net.orders.values()
  net.fund(base, order.address, 19, 100000n)
  if (!early) {
    net.at(1200)
    await s.tick()
    assert.equal((await s.details(order.id)).settlement, 'unswept')
  }
  const tx = net.sweep(base, order.address, early ? 25 : 1210)
  const reported = hosted.order.executed
  let requests = 0
  if (limit) {
    s.options.payment.fetch = (url, init) => {
      if (!url.startsWith('https://collect.invalid/v1/orders/')) return net.fetch(url, init)
      requests++
      return new Response(null, { status: 429, headers: { 'Retry-After': String(limit) } })
    }
  } else delete hosted.order.executed
  net.at(early ? 1200 : 2410)
  await s.tick()
  const row = () => orderRow(s, order)
  async function verify(reason) {
    const detail = await s.details(order.id)
    assert.equal(detail.state, 'delivered')
    assert.equal(detail.settlement, 'swept')
    assert.equal(detail.reason, reason)
    assert.equal(detail.net, reason ? null : '0.099998')
    assert.equal(detail.tx, reason ? null : tx)
    assert.equal((await row()).sweep_due, null)
    assert.equal((await s.dash()).stats.unswept, '0')
    assert.deepEqual((await s.admin('sweep')).rows, [])
    assert.equal(dispatches.length, 1)
  }
  await verify('receipt_pending')
  const resume = () => {
    hosted.order.executed = reported
    s.options.payment.fetch = net.fetch
  }
  async function due(offset = 0) {
    net.at(((await row()).sweep_until - start) / 1000 + offset)
  }
  return { s, net, row, verify, resume, due, refreshAdmin, requests: () => requests }
}

test('late hosted receipt fills in net once without scheduling the settled balance for collection', async (t) => {
  const { s, net, row, verify, resume, due, refreshAdmin } = await settled(t, { kind: 'peer' })
  assert.equal((await row()).sweep_until, net.now() + 60000)
  resume()
  await due(-1)
  await Promise.all([s.tick(), refreshAdmin()])
  await verify('receipt_pending')
  await due()
  await Promise.all([s.tick(), refreshAdmin(), s.tick()])
  await verify(null)
  assert.equal(net.reads.filter((r) => r.method === 'eth_getTransactionReceipt').length, 1)
  assert.equal((await row()).sweep_until, 0)
})

test('a missing early receipt survives RPC failure, exhausts five retries and still allows owner recovery', async (t) => {
  const { s, net, row, verify, due, resume, refreshAdmin } = await settled(t, { early: true })
  for (let i = 0; i < 5; i++) {
    assert.equal((await row()).sweep_until, net.now() + 60000 * 3 ** i)
    await due()
    net.offline = i === 1
    await s.tick()
    assert.equal((await row()).sweep_attempts, i + 1)
    await verify(i < 4 ? 'receipt_pending' : 'receipt_missing')
  }
  await due()
  resume()
  const count = net.reads.length
  await s.tick()
  assert.equal(net.reads.length, count)
  await verify('receipt_missing')
  await refreshAdmin()
  await verify(null)
})

test('a hosted 429 delays only receipt enrichment and also blocks a manual refresh until retry', async (t) => {
  const { s, net, row, verify, due, resume, refreshAdmin, requests } = await settled(t, { limit: 733 })
  assert.equal(requests(), 1)
  assert.equal((await row()).sweep_until, net.now() + 733000)
  await due(-1)
  await Promise.all([refreshAdmin(), s.tick()])
  assert.equal(requests(), 1)
  await verify('receipt_pending')
  resume()
  await due()
  await s.tick()
  await verify(null)
})

async function legacyOrder(t, mode = 'hosted', rpcUrl) {
  const s = await store(t, { env: { ...(rpcUrl && { SHOP_RPC_URL: rpcUrl }) } })
  const { id } = await s.open(merchant({ firstProduct: local(), paymentMode: mode }))
  const bearer = proof()
  const order = await s.order(bearer, purchase(id))
  assert.equal(order.state, 'pending')
  return { s, order, bearer, manual: () => s.admin('orders/' + order.id + '/refresh', {}) }
}

test('without the v4 index a missing receipt is recoverable by owner without automatic balance scans', async (t) => {
  const { s, order, manual } = await legacyOrder(t)
  const record = s.sim.fund(order.address, { state: 'collected', swept: raw('5.25') })
  s.sim.step()
  await s.tick()
  assert.equal((await s.details(order.id)).reason, 'receipt_missing')
  record.extra = { net: raw('5.2'), tx: hash() }
  await manual()
  assert.equal(record.sweepQueries, 0)
  s.sim.step(61000)
  await s.tick()
  assert.equal(record.sweepQueries, 0)
  await manual()
  assert.equal((await s.details(order.id)).net, '5.2')
  assert.equal(record.sweepQueries, 1)
})

test('verification and sweep locks both respect retry hints across manual and scheduled polls', async (t) => {
  const { s, order, bearer, manual } = await legacyOrder(t)
  const original = s.options.payments.checkPayment
  let count = 0
  s.options.payments.checkPayment = async (...args) => {
    if (++count % 2) throw Object.assign(new Error('busy'), { code: 'chain_rate_limited', retryAfter: 211 })
    return original(...args)
  }
  s.sim.fund(order.address)
  s.sim.step()
  await s.refresh(bearer)
  for (const phase of ['payment', 'sweep']) {
    const initial = phase === 'payment'
    if (!initial) {
      s.sim.fund(order.address, { state: 'collected', swept: raw('5.25'), extra: { net: raw('5'), tx: hash() } })
      s.sim.step(61000)
      await s.tick()
    }
    const row = await orderRow(s, order)
    assert.equal(initial ? row.lock_until : row.sweep_until, s.sim.clock() + 211000)
    assert.equal(initial ? row.due : row.sweep_due, s.sim.clock() + 211000)
    s.sim.step(210999)
    await Promise.all([s.refresh(bearer), manual(), s.tick()])
    assert.equal(count, initial ? 1 : 3)
    s.sim.step(1)
    await s.tick()
    assert.equal(count, initial ? 2 : 4)
    assert.equal((await s.details(order.id)).settlement, initial ? 'unswept' : 'swept')
  }
})

test('only the exact official proxy reduces the successful pending poll frequency', async (t) => {
  for (const url of ['https://api.stapleport.com/api/rpc', 'https://other.example.org/api/rpc']) {
    const { s, order, bearer } = await legacyOrder(t, 'delegated', 'https://node.example.org/rpc')
    s.env.SHOP_RPC_URL = url
    s.sim.step()
    await s.refresh(bearer)
    const delay = url.includes('stapleport') ? 90000 : 12000
    assert.equal((await orderRow(s, order)).due, s.sim.clock() + delay)
  }
})

test('Retry-After accepts seconds and a future HTTP date, defaults to one minute and caps at one day', async () => {
  const now = Date.UTC(2026, 11, 21)
  for (const [hint, seconds] of [['300', 300], [new Date(now + 421000).toUTCString(), 421],
    ['-1', 60], ['0', 60], ['n/a', 60], [new Date(now - 8000).toUTCString(), 60], ['90001', 86400]]) {
    const client = transport({ now: () => now,
      fetch: async () => new Response(null, { status: 429, headers: { 'Retry-After': hint } }),
    }, 'hosted', base)
    await assert.rejects(client.health(), (error) => retryTime(error, now) === now + seconds * 1000)
    await assert.rejects(client.rpc([['eth_chainId', []]]), (error) => retryTime(error, now) === now + seconds * 1000)
  }
  assert.equal(retryTime({ code: 'chain_unavailable', retryAfter: 60 }, now), 0)
})
