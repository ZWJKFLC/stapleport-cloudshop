import assert from 'node:assert/strict'
import test from 'node:test'
import { one } from '../src/basic.js'
import { blockAt, markets } from './market-fixture.js'
import { base, bscTether, enable, marketId, orderRow, supplierShop } from './multichain-fixture.js'
import { error, merchant, proof, purchase } from './shop-fixture.js'

const modes = ['hosted', 'direct', 'delegated']
const due = '100000000000000000'
const units = (asset) => asset.decimals === 6 ? 100000n : 100000000000000000n
const countCodes = async (s, id) =>
  (await one(s.env.DB, "SELECT count(*) AS n FROM codes WHERE owner=? AND state='sent'", id)).n

async function supplierBalance(upstream, order) {
  if (upstream.ledger) {
    const { balance, rows } = await upstream.ledger()
    assert.equal(balance, order ? '0.95' : '1')
    assert.deepEqual(rows.map((row) => row.amount), order ? ['-0.05', '+1'] : ['+1'])
    if (order) assert.equal(rows[0].reference, order.id)
  } else {
    assert.deepEqual([...upstream.orders.keys()], order ? [order.id] : [])
    assert.equal(upstream.calls.filter((c) => c.path === '/orders').length, order ? 1 : 0)
    assert.equal(upstream.balance, order ? '4.70' : '5.00')
    assert.equal(upstream.item.stock, order ? 3 : 4)
  }
}

async function noPurchase({ s, upstream, dispatches }, order) {
  assert.equal(dispatches.length, 0)
  const saved = await orderRow(s, order)
  assert.equal(saved.verified, null)
  assert.equal(saved.dispatch, null)
  assert.equal(saved.remote, null)
  assert.equal(await countCodes(s, order.id), 0)
  await supplierBalance(upstream)
  const { stats } = await s.dash()
  assert.equal(stats.sales, '0')
  assert.equal(stats.unswept, '0')
  assert.equal(stats.delivered, 0)
}

async function checkDispatch({ s, dispatches, upstream }, order, received = due) {
  assert.equal(dispatches.length, 1)
  const [dispatch] = dispatches
  assert.equal(dispatch.id, order.id)
  assert.equal(dispatch.state, 'procuring')
  assert.ok(dispatch.verified <= dispatch.dispatched && dispatch.verified >= order.createdAt)
  assert.ok(dispatch.block_time >= order.createdAt && dispatch.block_time < order.expiresAt)
  assert.equal(dispatch.block_hash, blockAt((dispatch.block_time - order.createdAt) / 1000).hash)
  assert.match(dispatch.dispatch, /^[a-f0-9]{32}$/)
  assert.equal(dispatch.accepted, due)
  assert.equal(dispatch.received, received)
  assert.equal(dispatch.swept, '0')
  assert.equal(dispatch.tx, null)
  assert.ok(dispatch.sweep_due > dispatch.verified)
  assert.equal((await orderRow(s, order)).dispatch, dispatch.dispatch)
  await supplierBalance(upstream, order)
}

async function repeat({ s, upstream }, { token, order, body, refreshAdmin }) {
  await Promise.all([s.refresh(token), s.refresh(token), s.tick(), refreshAdmin()])
  const replay = await s.order(token, body)
  assert.equal(replay.id, order.id)
  assert.equal(replay.state, 'delivered')
  assert.deepEqual(replay.codes, [upstream.code])
  assert.deepEqual((await s.lookup(token)).codes, replay.codes)
  assert.equal(await countCodes(s, order.id), 1)
}

for (const asset of markets) {
  for (const mode of modes) {
    for (const kind of ['dujiao', 'peer']) {
      test(`${asset.chainId} ${asset.symbol} ${mode} verifies 0.1 before one ${kind} purchase and reconciles later`, async (t) => {
        const shop = await supplierShop(t, mode, { kind })
        const { s, net, upstream } = shop
        const sale = await shop.invoice(asset)
        const { order, token, choice } = sale
        assert.equal(net.orders.size, mode === 'hosted' ? 1 : 0)
        if (mode === 'hosted') {
          const [hosted] = net.orders.values()
          assert.equal(hosted.order.expect_amount, String(units(asset)))
          assert.equal(hosted.order.wallet_address, order.address)
        }
        net.fund(asset, order.address, 19, units(asset))
        net.at(20)
        const waiting = await s.refresh(token)
        assert.ok(['pending', 'confirming'].includes(waiting.state))
        assert.equal(waiting.received, '0')
        assert.deepEqual(waiting.codes, [])
        await noPurchase(shop, order)

        net.at(1200)
        await Promise.all([s.tick(), s.refresh(token), s.refresh(token)])
        const done = await s.lookup(token)
        assert.equal(done.state, 'delivered')
        assert.equal(done.received, '0.1')
        assert.deepEqual(done.market, choice)
        assert.deepEqual(done.codes, [upstream.code])
        const detail = await s.details(order.id)
        assert.deepEqual(detail.market, choice)
        assert.equal(detail.source, kind)
        assert.equal(detail.paymentMode, mode)
        assert.equal(detail.accepted, '0.1')
        assert.equal(detail.settlement, 'unswept')
        assert.equal(detail.swept, '0')
        assert.equal(detail.net, null)
        assert.equal(detail.currency, kind === 'peer' ? 'USDT' : 'CNY')
        const { rows } = await s.admin('sweep')
        assert.equal(rows.length, 1)
        assert.equal(rows[0].id, order.id)
        assert.equal(rows[0].balance, '0.1')
        assert.deepEqual(rows[0].market, choice)
        assert.equal((await s.dash()).stats.unswept, '0.1')
        await repeat(shop, sale)
        await checkDispatch(shop, order)

        const tx = net.sweep(asset, order.address, 1201)
        net.at(2400)
        await s.tick()
        const settled = await s.details(order.id)
        assert.equal(settled.state, 'delivered')
        assert.equal(settled.settlement, 'swept')
        assert.equal(settled.received, '0.1')
        assert.equal(settled.swept, '0.1')
        assert.equal(settled.tx, tx ?? null)
        const netAmount = asset.decimals === 6 ? '0.099998' : '0.099999999999999998'
        assert.equal(settled.net, mode === 'hosted' ? netAmount : null)
        const saved = await orderRow(s, order)
        assert.equal(saved.swept, due)
        assert.equal(saved.sweep_due, null)
        const payout = asset.decimals === 6 ? '99998000000000000' : '99999999999999998'
        assert.equal(saved.net, mode === 'hosted' ? payout : null)
        await repeat(shop, sale)
        await checkDispatch(shop, order)
        assert.deepEqual((await s.admin('sweep')).rows, [])
        const { stats } = await s.dash()
        assert.equal(stats.sales, '0.1')
        assert.equal(stats.unswept, '0')
        assert.equal(stats.delivered, 1)
        assert.ok(net.reads.length > 0 && net.reads.every((r) => r.chainId === asset.chainId))
        assert.equal(net.reads.some((r) => r.method === 'eth_getTransactionReceipt'), mode === 'hosted')
      })
    }
  }
}

for (const mode of modes) {
  test(mode + ' ignores same-address transfers in another market and rejects mismatched RPC evidence', async (t) => {
    const shop = await supplierShop(t, mode)
    const { s, net } = shop
    const { order, token, refreshAdmin } = await shop.invoice(bscTether)
    const otherChain = markets.find((m) => m.chainId === 1 && m.symbol === 'USDT')
    const otherToken = markets.find((m) => m.chainId === 56 && m.symbol === 'USDC')
    for (const other of [otherChain, otherToken]) net.fund(other, order.address, 10, units(other))
    net.at(20)
    assert.equal((await s.refresh(token)).state, 'pending')
    await noPurchase(shop, order)
    net.fund(bscTether, order.address, 21, units(bscTether))
    net.reportedChain = 1
    net.at(40)
    assert.equal((await s.refresh(token)).state, 'review')
    await refreshAdmin()
    await noPurchase(shop, order)
    net.reportedChain = undefined
    await refreshAdmin()
    assert.equal((await s.lookup(token)).state, 'delivered')
    await checkDispatch(shop, order)
  })

  test(mode + ' retries the original Base invoice and supplier lookup after disabling Base and switching modes', async (t) => {
    const shop = await supplierShop(t, mode)
    const { s, net, upstream } = shop
    const sale = await shop.invoice(base)
    const { order, token, body, choice, refreshAdmin } = sale
    await enable(s, [bscTether])
    const nextMode = mode === 'hosted' ? 'direct' : 'hosted'
    await s.admin('shop', merchant({ paymentMode: nextMode }))
    await error(s.request('/api/orders', body, proof()), 409, 'market_changed')
    assert.equal((await s.dash()).shop.paymentMode, nextMode)
    net.fund(base, order.address, 21, units(base))
    net.offline = true
    net.at(1180)
    await s.refresh(token)
    assert.equal((await s.details(order.id)).reason, 'payment_unavailable')
    await noPurchase(shop, order)

    net.offline = false
    net.at(1200)
    const vendorFetch = s.options.vendorFetch
    let failed = 0
    s.options.vendorFetch = async (url, init) => {
      if (!failed && url.endsWith('/orders/241')) {
        failed++
        return new Response(null, { status: 503 })
      }
      return vendorFetch(url, init)
    }
    const delayed = await s.refresh(token)
    assert.equal(failed, 1)
    assert.equal(delayed.state, 'procuring')
    assert.deepEqual(delayed.codes, [])
    await checkDispatch(shop, order)
    net.at(1250)
    await Promise.all([s.refresh(token), s.tick()])
    assert.deepEqual((await s.lookup(token)).codes, [upstream.code])
    const detail = await s.details(order.id)
    assert.equal(detail.paymentMode, mode)
    assert.deepEqual(detail.market, choice)
    net.sweep(base, order.address, 1251)
    net.at(2400)
    net.offline = true
    await refreshAdmin()
    assert.equal((await s.details(order.id)).reason, 'sweep_unavailable')
    assert.equal((await s.dash()).stats.unswept, '0.1')
    net.offline = false
    await refreshAdmin()
    assert.equal((await s.details(order.id)).settlement, 'swept')
    assert.equal((await s.dash()).stats.unswept, '0')
    await repeat(shop, sale)
    await checkDispatch(shop, order)
  })

  test(mode + ' separates 6 and 18 decimal orders, finalizes late and tracks one-unit partial sweeps', async (t) => {
    const shop = await supplierShop(t, mode, { price: '0.100001' })
    const { s, net, upstream } = shop
    const a = await shop.invoice(base)
    const b = await shop.invoice(bscTether)
    assert.notEqual(a.order.address, b.order.address)
    const changed = await s.request('/api/orders', { ...a.body, marketId: marketId(bscTether) }, a.token)
    assert.equal(changed.status, 409)
    net.fund(base, a.order.address, 19, 100000n)
    net.fund(bscTether, b.order.address, 19, 100000999999999999n)
    net.at(1200)
    const [first, second] = await Promise.all([s.refresh(a.token), s.refresh(b.token)])
    assert.equal(first.state, 'partial')
    assert.equal(second.state, 'partial')
    assert.equal(first.received, '0.1')
    assert.equal(second.received, '0.100000999999999999')
    await noPurchase(shop, a.order)
    await noPurchase(shop, b.order)
    net.fund(base, a.order.address, 1201, 1n)
    net.fund(bscTether, b.order.address, 1201, 1n)
    net.at(1850)
    assert.equal((await s.refresh(a.token)).state, 'confirming')
    await noPurchase(shop, a.order)
    net.at(3000)
    const x = await s.refresh(a.token)
    assert.deepEqual(x.codes, [upstream.code])
    assert.deepEqual((await s.lookup(b.token)).codes, [])
    const y = await s.refresh(b.token)
    assert.deepEqual(y.codes, ['TEST-124'])
    assert.equal(x.received, '0.100001')
    assert.equal(y.received, '0.100001')
    assert.equal((await s.dash()).stats.unswept, '0.200002')
    for (const sale of [a, b]) {
      assert.equal((await orderRow(s, sale.order)).accepted, '100001000000000000')
      assert.equal(await countCodes(s, sale.order.id), 1)
    }

    net.sweep(base, a.order.address, 3001, 1n)
    net.sweep(bscTether, b.order.address, 3001, 1n)
    net.at(4100)
    await Promise.all([a.refreshAdmin(), b.refreshAdmin()])
    const { rows } = await s.admin('sweep')
    assert.equal(rows.find((r) => r.id === a.order.id).balance, '0.1')
    assert.equal(rows.find((r) => r.id === b.order.id).balance, '0.100000999999999999')
    assert.equal((await s.dash()).stats.unswept, '0.200000999999999999')
    net.sweep(bscTether, b.order.address, 4101)
    net.at(4200)
    await b.refreshAdmin()
    assert.equal((await s.dash()).stats.unswept, '0.1')
    assert.deepEqual((await s.admin('sweep')).rows.map((r) => r.id), [a.order.id])
    net.sweep(base, a.order.address, 4201)
    net.at(5300)
    await a.refreshAdmin()
    const { stats } = await s.dash()
    assert.equal(stats.unswept, '0')
    assert.equal(stats.sales, '0.200002')
    assert.equal(stats.delivered, 2)
    assert.equal(upstream.balance, '4.40')
    assert.equal(shop.dispatches.length, 2)
    assert.deepEqual((await s.refresh(a.token)).codes, x.codes)
    assert.deepEqual((await s.refresh(b.token)).codes, y.codes)
  })
}

test('a single excess unit cannot initiate a supplier order on a six-decimal market', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net } = shop
  const { order, token, refreshAdmin } = await shop.invoice(base)
  net.fund(base, order.address, 21, 100001n)
  net.at(1200)
  const excess = await s.refresh(token)
  assert.equal(excess.state, 'review')
  assert.equal(excess.received, '0.100001')
  await refreshAdmin()
  assert.equal((await s.details(order.id)).reason, 'overpaid')
  await noPurchase(shop, order)
})

test('loss of the Dujiao POST response after a debit never triggers another purchase', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net } = shop
  const { token, order, refreshAdmin } = await shop.invoice(base)
  const send = s.options.vendorFetch
  s.options.vendorFetch = async (url, init) => {
    const response = await send(url, init)
    if (url.endsWith('/orders')) throw new Error('lost purchase acknowledgement')
    return response
  }
  net.fund(base, order.address, 21, units(base))
  net.at(1200)
  const uncertain = await s.refresh(token)
  assert.equal(uncertain.state, 'review')
  assert.equal((await s.details(order.id)).reason, 'purchase_uncertain')
  assert.deepEqual(uncertain.codes, [])
  await checkDispatch(shop, order)
  net.sweep(base, order.address, 1201)
  net.at(2400)
  await Promise.all([s.tick(), refreshAdmin(), s.refresh(token)])
  await refreshAdmin()
  const detail = await s.details(order.id)
  assert.equal(detail.state, 'review')
  assert.equal(detail.settlement, 'swept')
  assert.equal(await countCodes(s, order.id), 0)
  await checkDispatch(shop, order)
})

test('a lost peer purchase response recovers by reference without a second wholesale debit', async (t) => {
  const shop = await supplierShop(t, 'delegated', { kind: 'peer' })
  const { s, net, upstream } = shop
  const sale = await shop.invoice(base)
  const { token, order } = sale
  const send = s.options.vendorFetch
  const actions = []
  s.options.vendorFetch = async (url, init) => {
    const data = JSON.parse(init.body)
    const response = await send(url, init)
    actions.push([data.action, data.orderId])
    if (data.action === 'purchase') throw new Error('lost peer acknowledgement')
    return response
  }
  net.fund(base, order.address, 21, units(base))
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'procuring')
  assert.equal((await s.details(order.id)).reason, 'supplier_lookup')
  await checkDispatch(shop, order)
  net.at(1240)
  await Promise.all([s.tick(), s.refresh(token)])
  assert.deepEqual((await s.lookup(token)).codes, [upstream.code])
  assert.deepEqual(actions, [['purchase', order.id], ['lookup', order.id]])
  assert.equal((await s.details(order.id)).settlement, 'unswept')
  await repeat(shop, sale)
  await checkDispatch(shop, order)
})

test('disabling a market during a supplier stock check prevents reservation and invoice issuance', async (t) => {
  const { s, net, upstream, dispatches } = await supplierShop(t, 'hosted')
  const [item] = (await s.dash()).products
  const body = purchase(item.id, { price: '0.1', expectedAmount: '0.1', marketId: marketId(base) })
  const token = proof()
  assert.equal((await s.data('/api/quote', body)).amount, body.price)
  const send = s.options.vendorFetch
  s.options.vendorFetch = async (url, init) => {
    const response = await send(url, init)
    if (url.endsWith('/products/501')) {
      s.options.vendorFetch = send
      await enable(s, [bscTether])
    }
    return response
  }
  await error(s.request('/api/orders', body, token), 409, 'market_changed')
  assert.equal(net.orders.size, 0)
  assert.equal(net.reads.length, 0)
  assert.equal(dispatches.length, 0)
  await supplierBalance(upstream)
  const after = await s.dash()
  assert.equal(after.orders.length, 0)
  assert.equal(after.products[0].stock, item.stock)
  await enable(s, [bscTether, base])
  assert.equal((await s.order(token, body)).state, 'pending')
  assert.equal(net.orders.size, 1)
})

test('a hosted payment hint without finalized funds and a mismatched Collect token both withhold delivery', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { net, s } = shop
  const { token, order, refreshAdmin } = await shop.invoice(base)
  const [hosted] = net.orders.values()
  Object.assign(hosted.order, { status: 'funded', arrived: true, live_received: '100000' })
  net.at(1100)
  const waiting = await s.refresh(token)
  assert.equal(waiting.state, 'confirming')
  assert.equal(waiting.received, '0')
  await noPurchase(shop, order)
  hosted.order.live_received = '0'
  net.fund(base, order.address, 1101, units(base))
  net.at(3000)
  hosted.order.token.address = bscTether.token
  assert.equal((await s.refresh(token)).state, 'review')
  assert.equal((await s.details(order.id)).reason, 'order_mismatch')
  await noPurchase(shop, order)
  hosted.order.token.address = base.token
  await refreshAdmin()
  assert.equal((await s.lookup(token)).state, 'delivered')
  await checkDispatch(shop, order)
})

test('first transfer at the deadline needs review even when the exact amount later finalizes', async (t) => {
  const shop = await supplierShop(t, 'direct')
  const { s, net } = shop
  const { token, order, refreshAdmin } = await shop.invoice(base)
  net.fund(base, order.address, 1800, units(base))
  net.at(1850)
  assert.equal((await s.refresh(token)).state, 'confirming')
  net.at(3000)
  assert.equal((await s.refresh(token)).state, 'review')
  await refreshAdmin()
  assert.equal((await s.details(order.id)).reason, 'late_payment')
  await noPurchase(shop, order)
})

test('a deadline top-up is accounted separately from the earlier exact payment and cannot buy a second code', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net } = shop
  const sale = await shop.invoice(base)
  const { token, order, refreshAdmin } = sale
  net.fund(base, order.address, 1799, units(base))
  net.fund(base, order.address, 1800, 1n)
  net.at(3000)
  assert.equal((await s.refresh(token)).state, 'delivered')
  const detail = await s.details(order.id)
  assert.equal(detail.accepted, '0.1')
  assert.equal(detail.received, '0.100001')
  assert.equal(detail.reason, 'additional_payment')
  assert.equal((await s.dash()).stats.unswept, '0.100001')
  await checkDispatch(shop, order, '100001000000000000')
  net.sweep(base, order.address, 3001)
  net.at(4100)
  await refreshAdmin()
  const settled = await s.details(order.id)
  assert.equal(settled.swept, '0.100001')
  assert.equal(settled.reason, 'additional_payment')
  assert.equal(settled.net, null)
  await repeat(shop, sale)
  await checkDispatch(shop, order, '100001000000000000')
  const { stats } = await s.dash()
  assert.equal(stats.unswept, '0')
  assert.equal(stats.sales, '0.1')
  assert.equal(stats.delivered, 1)
})
