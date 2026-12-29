import assert from 'node:assert/strict'
import test from 'node:test'
import { id, one } from '../src/basic.js'
import { policyFixture, units } from './collection-policy-fixture.js'
import { base, bscTether, enable, network, orderRow } from './multichain-fixture.js'
import { error, merchant, proof, purchase, store, treasury } from './shop-fixture.js'

const bytes = Uint8Array.of(0, 207, 255, 2, 10, 6)
const content = '付费内容第一版'
const result = '已开通一年'
const price = '0.1'

async function product(s, kind) {
  const data = { name: 'Digital ' + kind, price, fulfillment: kind }
  if (kind === 'content') data.content = content
  if (kind === 'api') data.apiSku = 'yearly'
  if (kind === 'file') {
    const file = await s.admin('files', { name: 'book.zip', size: bytes.length })
    const path = 'files/' + file.id
    const response = await s.send(new Request(s.origin + '/api/admin/' + path + '/0', {
      method: 'POST', headers: { cookie: s.cookie(), origin: s.origin, 'content-type': 'application/octet-stream' },
      body: bytes,
    }))
    assert.equal(response.status, 200)
    assert.equal((await s.admin(path + '/finish', {})).ready, true)
    data.fileId = file.id
  }
  return s.admin('product', data)
}

function digitalRelease(s, f, asset, kind, buyer) {
  const releases = []
  const fetch = s.options.payment.fetch
  s.options.payment.fetch = async (url, init) => {
    if (url !== 'https://collect.invalid/v1/policy/release') return fetch(url, init)
    const request = JSON.parse(init.body)
    const record = f.orders.get(request.id)
    const row = await one(s.env.DB, `SELECT o.*,d.kind,m.content AS delivered_content,j.status AS callback
      FROM orders o JOIN digital_orders d ON d.order_id=o.id JOIN manual_orders m ON m.order_id=o.id
      LEFT JOIN digital_api_jobs j ON j.order_id=o.id WHERE o.channel=?`, record.policy.request_id)
    releases.push(row.id)
    assert.equal(init.method, 'POST')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + f.bearer)
    assert.deepEqual(request, {
      id: 'pc_' + row.channel, authorization: f.draft.digest, treasury, token: asset.token,
      chainId: asset.chainId, shopId: f.registration.policy.shopId,
    })
    assert.equal(record.policy.deferred, true)
    assert.equal(record.policy.released, false)
    assert.equal(record.status, 'funded')
    assert.equal(row.policy_released, 0)
    assert.equal(row.state, 'delivered')
    assert.ok(row.verified && row.delivered_content)
    assert.equal(row.received, row.accepted)
    assert.equal(row.kind, kind)
    const delivered = await s.lookup(buyer)
    assert.equal(delivered.id, row.id)
    assert.equal(delivered.state, 'delivered')
    if (kind === 'file') {
      const { ticket } = await s.data('/api/order/download', {}, buyer)
      const data = await s.request('/api/download', { ticket, part: 0 })
      assert.equal(data.status, 200)
      assert.deepEqual(new Uint8Array(await data.arrayBuffer()), bytes)
    } else assert.equal(delivered.delivery, kind === 'content' ? content : result)
    if (kind === 'api') assert.equal(row.callback, 'delivered')
    record.policy.released = true
    return Response.json({ success: true, order: record })
  }
  return releases
}

async function checkout(t, asset, kind, failure) {
  const calls = []
  const buyer = proof()
  const net = network(t, 'hosted')
  const s = await store(t, {
    env: { SHOP_FULFILLMENT_URL: 'https://licenses.example.com/orders', SHOP_FULFILLMENT_SECRET: id() + id() },
    options: {
      payments: undefined, clock: net.now, payment: { fetch: net.fetch, now: net.now },
      fulfillmentFetch: async (_, { body, headers }) => {
        const payload = JSON.parse(body)
        const { orderId } = payload
        const row = await orderRow(s, { id: orderId })
        calls.push({ id: new Headers(headers).get('idempotency-key'), payload, state: row.state,
          verified: !!row.verified && row.received === row.accepted, released: row.policy_released })
        if (failure && calls.length === 1) return new Response(null, { status: failure })
        return Response.json({ orderId, content: result })
      },
    },
  })
  await s.open(merchant({ paymentMode: 'hosted' }))
  if (asset === base) await enable(s, [bscTether, base])
  const f = policyFixture(t, { s, net }, asset)
  await f.authorize()
  const releases = digitalRelease(s, f, asset, kind, buyer)
  const item = await product(s, kind)
  const body = purchase(item.id, { price, expectedAmount: price, ...(asset === base ? f.selected : {}) })
  const order = await s.order(buyer, body)
  const saved = await orderRow(s, order)
  const invoice = f.orders.get('pc_' + saved.channel)
  assert.equal(invoice.policy.deferred, true)
  assert.equal(JSON.parse(saved.collection_policy).digest, f.draft.digest)
  assert.equal(order.fulfillment, kind)
  const held = async (view, state) => {
    assert.equal(view.state, state)
    assert.equal(view.file, undefined)
    assert.equal(view.delivery, undefined)
    await error(s.request('/api/order/download', {}, buyer), 404, 'not_found')
    const row = await orderRow(s, order)
    assert.equal(row.policy_released, 0)
    assert.equal(row.verified != null, state === 'paid')
    assert.equal(invoice.policy.released, false)
    assert.deepEqual(releases, [])
    assert.deepEqual((await s.admin('sweep')).rows, [])
    assert.equal(calls.length, state === 'paid' ? 1 : 0)
  }
  await held(order, 'pending')
  const due = units(asset)
  if (asset === bscTether) {
    net.fund(asset, order.address, 5, due / 2n)
    net.at(20)
    await held(await s.refresh(buyer), 'partial')
    net.fund(asset, order.address, 39, due / 2n)
  } else net.fund(asset, order.address, 39, due)
  net.at(40)
  await held(await s.refresh(buyer), 'confirming')
  net.at(1200)
  const verified = await s.refresh(buyer)
  if (failure) {
    const manual = failure === 422
    await held(verified, 'paid')
    assert.equal(verified.apiStatus, manual ? 'attention' : 'retrying')
    assert.equal((await s.details(order.id)).collectionHold.channel, invoice.channel)
    net.at(manual ? 1330 : 1259)
    await s.tick()
    await s.admin('orders/' + order.id + '/refresh', {})
    await held(await s.lookup(buyer), 'paid')
    if (manual) {
      const retry = 'orders/' + order.id + '/retry-api'
      assert.equal((await s.admin(retry, { key: s.key })).apiStatus, 'delivered')
      await error(s.request('/api/admin/' + retry, { key: s.key }, 'admin'), 409, 'conflict')
    } else {
      net.at(1261)
      await s.tick()
    }
    assert.equal((await s.lookup(buyer)).delivery, result)
    await s.tick()
  } else assert.equal(verified.state, 'delivered')
  assert.equal((await orderRow(s, order)).policy_released, 1)
  assert.equal(invoice.policy.released, true)
  assert.equal((await s.details(order.id)).collectionHold, undefined)
  assert.deepEqual(releases, [order.id])
  assert.equal((await s.order(buyer, body)).id, order.id)
  assert.equal((await s.admin('sweep')).rows[0].channel, invoice.channel)
  const tx = net.sweep(asset, order.address, 1400)
  net.at(2600)
  await s.tick()
  const final = await s.details(order.id)
  assert.equal(final.state, 'delivered')
  assert.equal(final.tx, tx)
  assert.equal(final.swept, price)
  assert.equal(final.settlement, 'swept')
  assert.deepEqual(releases, [order.id])
  assert.equal(f.legacy, 0)
  assert.equal(f.orders.size, 1)
  assert.equal(calls.length, failure ? 2 : kind === 'api' ? 1 : 0)
  for (const call of calls) assert.deepEqual(call, {
    id: order.id, state: 'paid', verified: true, released: 0,
    payload: { orderId: order.id, sku: 'yearly', quantity: 1, amount: price, currency: asset.symbol, chainId: asset.chainId },
  })
}

for (const asset of [bscTether, base]) {
  for (const [kind, failure] of [['file'], ['content'], ['api'], ['api', 422], ['api', 503]]) {
    const step = failure === 422 ? 'manual retry' : failure ? 'scheduled retry' : 'first attempt'
    test(asset.chainId + ' ' + kind + ' releases only after delivery, ' + step, (t) => checkout(t, asset, kind, failure))
  }
}
