import assert from 'node:assert/strict'
import test from 'node:test'
import { one, run } from '../src/basic.js'
import { markets } from './market-fixture.js'
import { base, bscTether, enable, network, orderRow, supplierShop } from './multichain-fixture.js'
import { error, hash, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'
import { policyFixture, units } from './collection-policy-fixture.js'

for (const asset of markets) {
  test(asset.chainId + ' ' + asset.symbol + ' releases only after one finalized supplier delivery', async (t) => {
    const shop = await supplierShop(t, 'hosted')
    const { net, s, dispatches, upstream } = shop
    const f = policyFixture(t, shop, asset)
    const context = await f.admin('context')
    assert.equal(context.current, null)
    await f.authorize()
    assert.equal(context.ruleHashDeferred, f.registration.policy.ruleHash)
    const { token, order } = await shop.invoice(asset)
    const saved = await orderRow(s, order)
    assert.equal(saved.policy_released, 0)
    assert.equal(JSON.parse(saved.collection_policy).digest, f.draft.digest)
    await assert.rejects(run(s.env.DB, 'UPDATE orders SET policy_released=1 WHERE id=?', order.id), /policy_changed/)
    await assert.rejects(run(s.env.DB, 'UPDATE orders SET collection_policy=NULL WHERE id=?', order.id), /policy_changed/)
    const data = JSON.stringify([saved, await one(s.env.DB, 'SELECT * FROM collection_policies'), await s.dash(),
      await f.admin('local'), await f.admin('context'), await s.details(order.id), await s.lookup(token)])
    for (const value of [f.bearer, f.registration.signature, ...f.registration.salts]) assert.ok(!data.includes(value))
    assert.ok(!JSON.stringify(order).includes(f.draft.digest))
    net.fund(asset, order.address, 19, units(asset))
    net.at(20)
    assert.equal((await s.refresh(token)).state, 'confirming')
    assert.equal(dispatches.length, 0)
    assert.equal(f.calls.includes('release'), false)
    net.at(1200)
    await Promise.all([s.tick(), s.refresh(token), s.refresh(token)])
    assert.deepEqual((await s.lookup(token)).codes, [upstream.code])
    assert.equal((await orderRow(s, order)).policy_released, 1)
    assert.equal((await s.details(order.id)).settlement, 'unswept')
    assert.equal((await s.admin('sweep')).rows[0].channel, f.orders.get('pc_' + saved.channel).channel)
    const tx = net.sweep(asset, order.address, 1201)
    net.at(2400)
    await s.tick()
    const final = await s.details(order.id)
    assert.equal(final.tx, tx)
    assert.equal(final.net, asset.decimals === 6 ? '0.099998' : '0.099999999999999998')
    assert.equal(final.fee, asset.decimals === 6 ? '0.000002' : '0.000000000000000002')
    assert.equal(final.swept, '0.1')
    assert.equal(final.state, 'delivered')
    assert.equal(f.calls.filter((c) => c === 'release').length, 1)
    assert.equal(dispatches.length, 1)
    assert.equal(f.legacy, 0)
  })
}

for (const failure of ['drop', 'lost']) {
  test('release retry after restart and ' + failure + ' does not repeat procurement', async (t) => {
    const shop = await supplierShop(t, 'hosted', { kind: 'peer' })
    const { s, net, dispatches, upstream } = shop
    const f = policyFixture(t, shop, base)
    await f.authorize()
    const { token, order } = await shop.invoice(base)
    f[failure] = true
    net.fund(base, order.address, 19, units(base))
    net.at(1200)
    assert.deepEqual((await s.refresh(token)).codes, [upstream.code])
    const row = await orderRow(s, order)
    assert.equal(row.policy_released, 0)
    assert.equal(row.sweep_due, net.now() + 60000)
    assert.equal(row.sweep_issue, 'sweep_unavailable')
    const restart = await store(t, { db: s.env.DB, env: s.env, options: s.options })
    f[failure] = false
    net.at(1259)
    await restart.tick()
    assert.equal((await orderRow(restart, order)).policy_released, 0)
    net.at(1265)
    await Promise.all([restart.tick(), restart.tick(), s.refresh(token)])
    assert.equal((await orderRow(s, order)).policy_released, 1)
    assert.equal(dispatches.length, 1)
    assert.equal(f.calls.filter((c) => c === 'release').length, failure === 'drop' ? 2 : 1)
  })
}

for (const expired of [false, true]) test('uncertain supplier order, delivery expired = ' + expired, async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net, upstream } = shop
  const f = policyFixture(t, shop, base)
  await f.authorize()
  const { token, order, refreshAdmin } = await shop.invoice(base)
  s.options.vendorFetch = async (url, init) => {
    const result = await upstream.fetch(url, init)
    if (init.method === 'POST' && url.endsWith('/orders')) throw new Error('lost after purchase')
    return result
  }
  net.fund(base, order.address, 19, units(base))
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'review')
  assert.equal((await s.lookup(token)).collectionHold, undefined)
  const held = await orderRow(s, order)
  net.at(expired ? 8 * 86400 : 2400)
  if (expired) await s.login()
  await s.tick()
  await refreshAdmin()
  const info = await s.details(order.id)
  const { channel, path } = f.orders.get('pc_' + held.channel)
  assert.deepEqual(info.collectionHold, { channel, path, treasury, expired })
  assert.equal((await orderRow(s, order)).sweep_due, held.sweep_due)
  assert.deepEqual((await s.admin('sweep')).rows, [])
  assert.equal(f.calls.includes('release'), false)
  if (expired) {
    const url = '/api/admin/orders/' + order.id + '/deliver'
    await error(s.request(url, { key: s.key, code: upstream.code }, 'admin'), 409, 'delivery_expired')
    assert.equal(f.calls.includes('release'), false)
    return
  }
  await s.admin('orders/' + order.id + '/deliver', { key: s.key, code: upstream.code })
  assert.deepEqual((await s.lookup(token)).codes, [upstream.code])
  assert.equal((await s.details(order.id)).collectionHold, undefined)
  assert.equal((await orderRow(s, order)).policy_released, 1)
  assert.equal(upstream.orders.size, 1)
})

test('partial payments and mismatched slots cannot release an order', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net, dispatches } = shop
  const f = policyFixture(t, shop, base)
  await f.authorize()
  const { token, order, refreshAdmin } = await shop.invoice(base)
  net.fund(base, order.address, 19, units(base) / 2n)
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'partial')
  net.fund(base, order.address, 1201, units(base) / 2n)
  net.at(2300)
  f.change = (_, result) => { result.policy.index++ }
  assert.equal((await s.refresh(token)).state, 'review')
  assert.equal(dispatches.length, 0)
  assert.equal(f.calls.includes('release'), false)
  f.change = null
  net.at(3000)
  await refreshAdmin()
  assert.equal((await s.lookup(token)).state, 'delivered')
  assert.equal(dispatches.length, 1)
  assert.equal((await orderRow(s, order)).policy_released, 1)
})

test('authorization requires the current challenge, session, admin key and unchanged rules', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net } = shop
  const f = policyFixture(t, shop, base)
  const installed = async () => !!await one(s.env.DB, "SELECT 1 FROM sqlite_master WHERE name='collection_policies'")
  assert.equal((await f.admin('local')).current, null)
  assert.equal(f.calls.length, 0)
  const initial = await f.admin('context')
  assert.equal(initial.current, null)
  assert.notEqual(initial.ruleHashImmediate, initial.ruleHashDeferred)
  await error(f.request('prepare', { ...f.form, key: 'no' }), 403, 'invalid_key')
  await error(f.request('prepare', { ...f.form, salts: [] }), 400, 'invalid_policy')
  await error(f.request('prepare', { ...f.form, deadline: initial.time + 1800 }), 409, 'policy_inactive')
  assert.equal(await installed(), false)
  const first = await f.prepare()
  assert.equal(await installed(), true)
  await s.login()
  await error(f.request('authorize', first), 409, 'policy_changed')
  const next = await f.prepare()
  net.at(300)
  await error(f.request('authorize', next), 409, 'policy_changed')
  const signed = await f.prepare({ allowDeferred: false })
  assert.equal(f.draft.typedData.message.ruleHash, initial.ruleHashImmediate)
  await error(f.request('authorize', { ...signed, signature: '0x00' }), 400, 'invalid_signature')
  f.document.version++
  await error(f.request('authorize', signed), 409, 'policy_changed')
  f.document.version--
  f.state.nonce = '1'
  await error(f.request('authorize', signed), 409, 'policy_changed')
  f.state.nonce = '0'
  assert.equal(f.calls.includes('authorize'), false)
  f.reject = 'invalid_signature'
  await error(f.request('authorize', signed), 400, 'invalid_signature')
  assert.equal((await f.admin('local')).current, null)
  f.reject = null
  const { current } = await f.admin('authorize', signed)
  assert.deepEqual((await f.admin('authorize', signed)).current, current)
  assert.equal(f.calls.filter((c) => c === 'authorize').length, 2)
  await error(f.request('prepare', f.form), 409, 'policy_changed')
  f.state.nonce = '1'
  await f.authorize()
  assert.notEqual((await f.admin('local')).current.digest, current.digest)
})

test('disabling explicitly accepts standard terms and keeps existing invoices bound to their grant', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net } = shop
  const f = policyFixture(t, shop, base)
  await f.authorize()
  const { order, token } = await shop.invoice(base)
  const toggle = { ...f.selected, key: s.key, digest: f.draft.digest }
  f.offline = true
  await error(f.request('context'), 503, 'policy_unavailable')
  await error(f.request('disable', toggle), 400, 'invalid_policy')
  assert.equal((await f.admin('local')).current.enabled, true)
  await f.admin('disable', { ...toggle, acknowledgeStandard: true })
  assert.equal((await f.admin('local')).current.enabled, false)
  const simple = await shop.invoice(base)
  assert.equal((await orderRow(s, simple.order)).collection_policy, null)
  assert.equal(f.legacy, 1)
  await error(f.request('enable', toggle), 503, 'policy_unavailable')
  f.offline = false
  Object.assign(f.state, { activeDigest: f.draft.digest, usedMask: '255', spentToken: '1' })
  await error(f.request('enable', toggle), 409, 'policy_inactive')
  f.state.usedMask = '1'
  const activated = await f.admin('enable', toggle)
  assert.equal(activated.current.enabled, true)
  await enable(s, [bscTether])
  await error(f.request('context'), 409, 'market_unavailable')
  await f.admin('disable', { ...toggle, acknowledgeStandard: true })
  await s.admin('shop', merchant({ paymentMode: 'direct' }))
  await error(f.request('local'), 409, 'market_unavailable')
  net.fund(base, order.address, 19, units(base))
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'delivered')
  assert.equal((await orderRow(s, order)).policy_released, 1)
})

test('v3 default BSC authorization does not upgrade the market schema or change a v3 invoice on v4', async (t) => {
  const net = network(t, 'hosted')
  const s = await store(t, {
    options: { payments: undefined, clock: net.now, payment: { fetch: net.fetch, now: net.now } },
  })
  await s.open(merchant({ paymentMode: 'hosted', firstProduct: local({ price: '0.1' }) }))
  const f = policyFixture(t, { s, net }, bscTether)
  await f.authorize()
  assert.equal((await one(s.env.DB, 'SELECT version FROM app_meta')).version, 3)
  const body = purchase((await s.dash()).products[0].id, { price: '0.1' })
  const token = proof()
  const order = await s.order(token, body)
  assert.equal(order.state, 'pending')
  assert.equal(order.market, undefined)
  await enable(s, [bscTether, base])
  assert.equal((await f.admin('local')).current.enabled, true)
  net.fund(bscTether, order.address, 19, units(bscTether))
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'delivered')
  assert.equal((await orderRow(s, order)).policy_released, 1)
  net.sweep(bscTether, order.address, 1201)
  net.at(2400)
  await s.tick()
  assert.equal((await s.details(order.id)).net, '0.099999999999999998')
})

test('rejected, forged or expired authorizations never fall back to a standard invoice', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net } = shop
  const f = policyFixture(t, shop, base)
  await f.authorize({ allowDeferred: false })
  const [item] = (await s.dash()).products
  const body = purchase(item.id, { ...f.selected, price: '0.1', expectedAmount: '0.1' })
  await error(s.request('/api/orders', { ...body, authorization: hash() }, proof()), 400, 'invalid_market')
  f.reject = 'budget_exhausted'
  const rejected = await s.order(proof(), body)
  assert.equal(rejected.state, 'expired')
  assert.equal((await s.details(rejected.id)).reason, 'policy_rejected')
  f.reject = null
  const deferred = await s.order(proof(), body)
  assert.equal(deferred.state, 'expired')
  assert.equal((await s.details(deferred.id)).reason, 'payment_conflict')
  net.at(41400)
  await error(s.request('/api/orders', body, proof()), 409, 'policy_inactive')
  assert.equal(f.legacy, 0)
})

test('each treasury keeps its own grant and switching back restores the original scope', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, net } = shop
  const f = policyFixture(t, shop, bscTether)
  await f.authorize()
  const original = (await f.admin('context')).current
  const { token, order } = await shop.invoice(bscTether)
  await enable(s, [bscTether])
  f.wallet = hash().slice(0, 42)
  await s.admin('treasury', { key: s.key, treasury: f.wallet })
  const other = await f.admin('context')
  assert.equal(other.current, null)
  assert.notEqual(other.scope.shopId, original.policy.shopId)
  await f.authorize()
  assert.equal((await f.admin('local')).current.policy.treasury, f.wallet)
  net.fund(bscTether, order.address, 19, units(bscTether))
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'delivered')
  assert.equal((await orderRow(s, order)).policy_released, 1)
  f.wallet = treasury
  await s.admin('treasury', { key: s.key, treasury })
  assert.deepEqual((await f.admin('context')).current, original)
})

test('permanent limit failures do not leave stock held for the full creation window', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s, dispatches } = shop
  const f = policyFixture(t, shop, base)
  await f.authorize({ minNet: '0.1' })
  const [item] = (await s.dash()).products
  const body = purchase(item.id, { ...f.selected, price: '0.1', expectedAmount: '0.1' })
  for (const code of ['insufficient_net', 'invoice_over_limit', 'policy_paused']) {
    f.reject = code
    const rejected = await s.order(proof(), body)
    assert.equal(rejected.state, 'expired')
    assert.equal((await orderRow(s, rejected)).due, null)
    assert.equal((await s.dash()).products[0].stock, item.stock)
    assert.equal((await s.details(rejected.id)).reason, code === 'policy_paused' ? 'policy_inactive' : 'policy_rejected')
  }
  assert.equal(f.legacy, 0)
  assert.equal(dispatches.length, 0)
})

for (const disable of [false, true]) {
  test('registration recovery survives a lost reply, restart and fresh session, disable = ' + disable, async (t) => {
    const shop = await supplierShop(t, 'hosted')
    const { s, net } = shop
    const f = policyFixture(t, shop, base)
    const signed = await f.prepare()
    f.uncertain = true
    await error(f.request('authorize', signed), 503, 'policy_unavailable')
    const local = await f.admin('local')
    assert.equal(local.current.pending, true)
    assert.equal(local.current.enabled, false)
    const saved = JSON.stringify(await one(s.env.DB, 'SELECT * FROM collection_policies'))
    assert.ok(!saved.includes(signed.signature) && !saved.includes(f.bearer))
    const [item] = (await s.dash()).products
    const body = purchase(item.id, { ...f.selected, price: '0.1', expectedAmount: '0.1' })
    await error(s.request('/api/orders', body, proof()), 409, 'policy_inactive')
    net.at(600)
    await s.login()
    const toggle = { ...f.selected, key: s.key, digest: f.draft.digest }
    await error(f.request('enable', toggle), 409, 'policy_changed')
    f.state.registeredNonce = '0'
    await error(f.request('context'), 503, 'policy_unavailable')
    f.state.registeredDigest = hash()
    await error(f.request('enable', toggle), 409, 'policy_changed')
    await error(f.request('prepare', f.form), 409, 'policy_changed')
    f.state.registeredDigest = f.draft.digest
    if (disable) {
      await f.admin('disable', { ...toggle, acknowledgeStandard: true })
      assert.equal((await f.admin('local')).current, null)
      const standard = await shop.invoice(base)
      assert.equal((await orderRow(s, standard.order)).collection_policy, null)
    }
    assert.equal((await f.admin('context')).current.digest, f.draft.digest)
    assert.equal((await f.admin('enable', toggle)).current.enabled, true)
    const invoice = await shop.invoice(base)
    assert.equal(JSON.parse((await orderRow(s, invoice.order)).collection_policy).digest, f.draft.digest)
    assert.equal(f.calls.filter((c) => c === 'authorize').length, 1)
    assert.equal(f.legacy, disable ? 1 : 0)
  })
}

test('an unsigned replacement keeps billing on hold until the next explicit decision', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { s } = shop
  const f = policyFixture(t, shop, base)
  const first = await f.prepare()
  f.uncertain = true
  await error(f.request('authorize', first), 503, 'policy_unavailable')
  const pending = (await f.admin('local')).current
  assert.equal(pending.pending, true)
  await f.prepare()
  const next = await f.prepare()
  assert.deepEqual((await f.admin('local')).current, pending)
  const [item] = (await s.dash()).products
  const body = purchase(item.id, { ...f.selected, price: '0.1', expectedAmount: '0.1' })
  await error(s.request('/api/orders', body, proof()), 409, 'policy_inactive')
  f.uncertain = false
  const approved = (await f.admin('authorize', next)).current
  assert.equal(approved.enabled, true)
  assert.notEqual(approved.digest, pending.digest)
  const { order } = await shop.invoice(base)
  assert.equal(JSON.parse((await orderRow(s, order)).collection_policy).digest, approved.digest)
  assert.equal(f.legacy, 0)
})

test('superseded transactions stop automatic retries and leave the wallet path for manual accounting', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { net, s, dispatches } = shop
  const f = policyFixture(t, shop, base)
  await f.authorize()
  const { order, token, refreshAdmin } = await shop.invoice(base)
  net.fund(base, order.address, 19, units(base))
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'delivered')
  const [record] = f.orders.values()
  record.policy.superseded = true
  net.at(1500)
  await s.tick()
  const held = await s.details(order.id)
  assert.equal(held.reason, 'policy_superseded')
  assert.equal(held.fee, null)
  assert.equal(held.canDeliver, false)
  assert.equal((await s.admin('sweep')).rows[0].path, record.path)
  const before = f.calls.length
  net.at(3000)
  await s.tick()
  assert.equal(f.calls.length, before)
  net.sweep(base, order.address, 3001)
  record.status = 'funded'
  delete record.executed
  net.at(4200)
  await refreshAdmin()
  const detail = await s.details(order.id)
  assert.equal(detail.swept, '0.1')
  assert.notEqual(detail.reason, 'policy_superseded')
  assert.equal(detail.fee, null)
  assert.equal(dispatches.length, 1)
  assert.equal(f.calls.filter((c) => c === 'release').length, 1)
})

test('a conflicting fee or receipt block keeps the net amount unknown until the real receipt agrees', async (t) => {
  const shop = await supplierShop(t, 'hosted')
  const { net, s, dispatches } = shop
  const f = policyFixture(t, shop, base)
  await f.authorize()
  const { order, token } = await shop.invoice(base)
  net.fund(base, order.address, 19, units(base))
  net.at(1200)
  assert.equal((await s.refresh(token)).state, 'delivered')
  const tx = net.sweep(base, order.address, 1201)
  for (const [time, mismatch] of [[2400, { sold: '3' }], [3000, { blockHash: hash() }]]) {
    f.change = (_, record) => Object.assign(record.executed, mismatch)
    net.at(time)
    await s.tick()
    const detail = await s.details(order.id)
    assert.equal(detail.swept, '0.1')
    assert.equal(detail.reason, 'receipt_pending')
    assert.equal(detail.net, null)
    assert.equal(detail.fee, null)
    assert.equal(detail.tx, null)
  }
  f.change = null
  net.at(3600)
  await s.tick()
  const detail = await s.details(order.id)
  assert.equal(detail.tx, tx)
  assert.equal(detail.fee, '0.000002')
  assert.equal(detail.net, '0.099998')
  assert.equal(dispatches.length, 1)
  assert.equal(f.calls.filter((c) => c === 'release').length, 1)
})

for (const [name, second, amount] of [
  ['late', 1800, units(base)], ['underpaid', 50, 1n], ['overpaid', 50, units(base) + 1n], ['unpaid', 0, 0n],
]) {
  test(name + ' policy invoice exposes a read-only order path without delivery or release', async (t) => {
    const shop = await supplierShop(t, 'hosted')
    const { net, s, dispatches } = shop
    const f = policyFixture(t, shop, base)
    await f.authorize()
    const { order, token } = await shop.invoice(base)
    if (amount) net.fund(base, order.address, second, amount)
    net.at(3000)
    const buyer = await s.refresh(token)
    assert.equal(buyer.state, amount ? 'review' : 'expired')
    assert.equal(buyer.collectionHold, undefined)
    const { collectionHold: hold } = await s.details(order.id)
    const [invoice] = f.orders.values()
    assert.deepEqual(hold, {
      channel: invoice.channel, path: invoice.path, treasury, expired: false, verified: false,
    })
    assert.equal(dispatches.length, 0)
    assert.equal(f.calls.includes('release'), false)
    assert.deepEqual((await s.admin('sweep')).rows, [])
  })
}
