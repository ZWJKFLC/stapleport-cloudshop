import assert from 'node:assert/strict'
import test from 'node:test'
import { all, DAY, one, run } from '../src/basic.js'
import { defaultMarket, marketCatalog } from '../src/markets.js'
import { HUB, pathFor } from '../src/payment/evm.js'
import { merchantExchange } from '../src/merchant/queue.js'
import { error, hash, local, merchant, proof, purchase, raw, store, treasury } from './shop-fixture.js'

const address = '0x' + 'b'.repeat(40)
const nextAddress = '0x' + 'c'.repeat(40)
const path = '/api/admin/merchant-sweep'
const changed = { ok: false, reason: 'merchant_changed' }
const marketId = defaultMarket.id
const tx = () => ({
  from: address, hash: hash(), nonce: '0', gas: '24000', gasPriceWei: '2', extraWei: '0', feeWei: '48000',
})

async function fixture(t, paymentMode = 'direct') {
  const s = await store(t, { env: { SHOP_RPC_URL: 'https://rpc.example.org/' } })
  const { id } = await s.open(merchant({ paymentMode, firstProduct: local({ codes: ['CODE_A','CODE_B','CODE_C'] }) }))
  const db = s.env.DB
  const exchange = (op = 'pull', fields = {}) =>
    merchantExchange(s.env, { op, address, treasury, ...fields }, s.options)
  const info = () => s.admin('merchant-sweep')
  const fields = (data) => ({
    key: s.key, marketId, mode: 'auto', version: 0, minimum: '1', delayMinutes: 0, intervalMinutes: 0,
    maxGasPriceWei: '9', maxFeeWei: '80000', dailyLimit: 1, signer: address, treasury, acknowledged: true, ...data,
  })
  const save = (data) => s.admin('merchant-sweep', fields(data))
  const fail = (data, code, status = 409) => error(s.request(path, fields(data), 'admin'), status, code)
  const deliver = async () => {
    const buyer = proof()
    const order = await s.order(buyer, purchase(id))
    const record = s.sim.fund(order.address)
    s.sim.step()
    assert.equal((await s.refresh(buyer)).state, 'delivered')
    return { buyer, order, record }
  }
  const start = async (data) => {
    assert.deepEqual(await exchange(), { state: 'idle' })
    assert.deepEqual(await save(data), { ok: true, version: 1 })
  }
  const commit = (task, record) => exchange('commit', { lease: task.lease, tx: record })
  const finish = (task, record, state, extra) => exchange('finish', {
    lease: task.lease, hash: record.hash, state, ...extra,
  })
  return { s, db, id, exchange, info, save, fail, start, deliver, commit, finish }
}

test('settings need an authenticated admin, the current key and a recent dedicated signer', async (t) => {
  const { s, info, exchange, fail, save } = await fixture(t)
  await error(s.request(path), 401, 'unauthorized')
  await error(s.request('/api/admin/merchant-queue', {}, 'admin'), 404, 'not_found')
  await fail({ key: 'invalid' }, 'invalid_key', 403)
  await fail({}, 'merchant_not_ready')
  assert.deepEqual(await exchange('pull', { address: treasury }), changed)
  assert.deepEqual(await merchantExchange(s.env, { op: 'pull', address, treasury }, { demo: true }), changed)
  assert.equal((await info()).signer, null)
  await exchange()
  assert.equal((await info()).signer.address, address)
  for (const values of [
    { mode: 'other' }, { limit: 1 }, { acknowledged: false }, { minimum: '0' }, { minimum: '0.0000001' },
    { minimum: '10000000.000001' }, { delayMinutes: -1 }, { intervalMinutes: 43201 }, { dailyLimit: 0 },
    { dailyLimit: 1441 }, { maxGasPriceWei: '1000000000001' }, { maxFeeWei: '100000000000000001' },
    { maxFeeWei: 100000 }, { maxGasPriceWei: '0' }, { maxFeeWei: '1e4' }, { marketId: 'unknown' },
  ]) await fail(values, 'merchant_rule', 400)
  await fail({ treasury: nextAddress }, 'merchant_changed')
  await fail({ selfHub: nextAddress }, 'merchant_changed')
  await fail({ signer: nextAddress }, 'merchant_signer')
  s.sim.step(600001)
  await fail({}, 'merchant_not_ready')
  await exchange()
  const writes = await Promise.allSettled([save(), save()])
  assert.equal(writes.filter((w) => w.status === 'fulfilled').length, 1)
  assert.equal((await info()).rules[0].version, 1)
  await fail({}, 'merchant_changed')
  assert.deepEqual(await exchange('pull', { address: nextAddress }), { state: 'waiting', reason: 'signer_changed' })
  assert.deepEqual(await exchange('pull', { treasury: nextAddress }), { state: 'waiting', reason: 'treasury_changed' })
})

test('auto batches mature deliveries of the same mode and keeps the signing task free of stock and buyer data', async (t) => {
  const { s, db, start, deliver, info, exchange, commit, finish } = await fixture(t)
  const first = await deliver()
  await start({ minimum: '10.5', delayMinutes: 2 })
  assert.equal((await exchange()).reason, 'delay')
  s.sim.step(120000)
  assert.equal((await exchange()).reason, 'minimum')
  const second = await deliver()
  assert.equal((await exchange()).reason, 'delay')
  assert.equal((await info()).rules[0].total, '10.5')
  s.sim.step(120000)
  const tasks = await Promise.all([exchange(), exchange()])
  const active = tasks.find((item) => item.state === 'prepare')
  assert.equal(tasks.filter((item) => item.state === 'prepare').length, 1)
  assert.deepEqual(active.rows.map((item) => item.id), [first.order.id, second.order.id])
  assert.ok((await s.admin('sweep')).rows.every((row) => row.merchantLocked))
  const record = tx()
  const results = await Promise.all([commit(active, record), commit(active, tx())])
  assert.equal(results.filter((r) => r.ok).length, 1)
  const jobs = await all(db, 'SELECT * FROM merchant_jobs')
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].size, 2)
  assert.equal(jobs[0].amount, 10500000)
  record.hash = jobs[0].hash
  const packet = JSON.stringify([jobs, active, await info()])
  for (const secret of [s.key, first.buyer, second.buyer, 'CODE_A', 'CODE_B', '工作手册', 'https://rpc.example.org/'])
    assert.equal(packet.includes(secret), false)
  assert.deepEqual(await finish(active, record, 'pending', { reason: 'submitted' }), { ok: true })
  for (const { record: row } of [first, second]) Object.assign(row, { state: 'collected', swept: row.received })
  s.sim.step(31000)
  const poll = await exchange()
  assert.equal(poll.state, 'receipt')
  assert.deepEqual(await finish(poll, record, 'confirmed', { actualFeeWei: '42000' }), { ok: true })
  await s.tick()
  for (const item of [first, second]) assert.equal((await s.details(item.order.id)).settlement, 'swept')
  assert.equal((await info()).jobs[0].actualFeeWei, '42000')
  assert.equal((await info()).rules[0].eligible, 0)
  assert.equal((await exchange()).state, 'idle')
})

test('observe, expired claims, pausing and treasury rotation prevent an old attempt from committing', async (t) => {
  const { s, start, deliver, info, exchange, commit, save } = await fixture(t, 'delegated')
  await deliver()
  await start({ mode: 'observe' })
  const observe = await exchange()
  assert.equal(observe.mode, 'observe')
  assert.equal((await s.admin('sweep')).rows[0].merchantLocked, false)
  assert.deepEqual(await commit(observe, tx()), changed)
  assert.deepEqual(await exchange('wait', { lease: observe.lease, reason: 'simulated' }), { ok: true })
  assert.equal((await info()).rules[0].reason, 'simulated')
  await save({ version: 1 })
  const first = await exchange()
  s.sim.step(180001)
  assert.deepEqual(await commit(first, tx()), changed)
  const second = await exchange()
  assert.notEqual(second.lease, first.lease)
  assert.deepEqual(await commit(first, tx()), changed)
  await save({ mode: 'manual', version: 2 })
  assert.deepEqual(await commit(second, tx()), changed)
  assert.equal((await s.admin('sweep')).rows[0].merchantLocked, false)
  await save({ version: 3 })
  const third = await exchange()
  assert.equal(third.state, 'prepare')
  for (const wallet of [nextAddress, treasury]) await s.admin('treasury', { treasury: wallet, key: s.key })
  assert.deepEqual(await commit(third, tx()), changed)
  assert.equal((await info()).rules[0].mode, 'manual')
  assert.equal((await info()).jobs.length, 0)
})

test('a lost broadcast response, process restart, pause or review cannot release a second transaction', async (t) => {
  const { s, start, deliver, info, exchange, commit, save, finish, fail } = await fixture(t)
  const { order, record } = await deliver()
  await start()
  const task = await exchange()
  const transfer = tx()
  assert.deepEqual(await commit(task, transfer), { ok: true })
  await fail({ version: 1 }, 'merchant_pending')
  await save({ mode: 'manual', version: 1 })
  assert.equal((await s.admin('sweep')).rows[0].merchantLocked, true)
  s.sim.step(90001)
  const retry = await exchange()
  assert.equal(retry.state, 'receipt')
  assert.equal(retry.hash, transfer.hash)
  assert.deepEqual(await finish(task, transfer, 'pending', { reason: 'submitted' }), changed)
  await finish(retry, transfer, 'pending', { reason: 'rpc' })
  assert.equal((await info()).jobs[0].reason, 'broadcast_unknown')
  s.sim.step(30001)
  const second = await exchange()
  assert.equal(second.hash, transfer.hash)
  assert.deepEqual(await finish(second, transfer, 'confirmed', { actualFeeWei: '48001' }), changed)
  assert.deepEqual(await finish(second, transfer, 'review'), { ok: true })
  s.sim.step(1799999)
  assert.equal((await exchange()).state, 'idle')
  await fail({ version: 2 }, 'merchant_pending')
  s.sim.step(2)
  const last = await exchange()
  assert.equal(last.hash, transfer.hash)
  Object.assign(record, { state: 'collected', swept: record.received })
  await finish(last, transfer, 'confirmed', { actualFeeWei: '47000' })
  assert.equal((await info()).jobs.length, 1)
  assert.equal((await s.details(order.id)).settlement, 'swept')
})

test('commit checks the stored limits, snapshot, delivery, exact payment and current signing identity again', async (t) => {
  const { db, start, deliver, exchange, commit, info } = await fixture(t)
  await deliver()
  await start()
  const task = await exchange()
  for (const bad of [
    { gas: '20999', feeWei: '41998' }, { feeWei: '47999' }, { gasPriceWei: '10', feeWei: '240000' },
    { extraWei: '33000', feeWei: '81000' }, { from: nextAddress }, { nonce: '-1' }, { raw: 'unused' },
  ]) assert.deepEqual(await commit(task, { ...tx(), ...bad }), changed)
  const before = await one(db, 'SELECT * FROM orders')
  await assert.rejects(run(db, "UPDATE orders SET state='paid'"), /terminal_order/)
  await assert.rejects(run(db, "UPDATE orders SET accepted='0'"), /sweep_conflict/)
  for (const patch of [
    { sweep_due: null }, { payment_mode: 'hosted' }, { block_hash: hash() },
    { address: nextAddress }, { treasury: nextAddress },
  ]) {
    const keys = Object.keys(patch)
    const update = (row) => run(db, 'UPDATE orders SET ' + keys.map((k) => k + '=?').join(','), ...keys.map((k) => row[k]))
    await update(patch)
    assert.deepEqual(await commit(task, tx()), changed, keys.join())
    await update(before)
  }
  const snapshot = JSON.stringify(task.rows)
  await run(db, "UPDATE merchant_rules SET snapshot=json_set(snapshot,'$[0].received','5')")
  assert.deepEqual(await commit(task, tx()), changed)
  await run(db, "UPDATE merchant_rules SET snapshot=?", snapshot)
  await exchange('pull', { address: nextAddress })
  assert.deepEqual(await commit(task, tx()), changed)
  await exchange()
  await run(db, "UPDATE orders SET received=?,sweep_issue='additional_payment'", raw('5.26'))
  assert.deepEqual(await commit(task, tx()), changed)
  assert.equal((await info()).rules[0].eligible, 0)
  assert.equal((await info()).jobs.length, 0)
})

test('a mined revert pauses the rule and the daily counter survives editing and re-enabling', async (t) => {
  const { s, start, deliver, info, exchange, commit, save, finish } = await fixture(t)
  await deliver()
  await start()
  const task = await exchange()
  const record = tx()
  await commit(task, record)
  assert.deepEqual(await finish(task, record, 'reverted', { actualFeeWei: '47000' }), { ok: true })
  const rule = (await info()).rules[0]
  assert.equal(rule.mode, 'manual')
  assert.equal(rule.usedToday, 1)
  assert.equal(rule.reason, 'manual_review')
  assert.equal((await s.admin('sweep')).rows[0].merchantLocked, false)
  await save({ version: rule.version })
  assert.equal((await exchange()).reason, 'daily_limit')
  await save({ version: rule.version + 1, dailyLimit: 2, intervalMinutes: 60 })
  assert.equal((await exchange()).reason, 'interval')
  s.sim.step(DAY)
  const retry = await exchange()
  assert.equal(retry.state, 'prepare')
  assert.deepEqual(await commit(retry, tx()), { ok: true })
})

test('switching payment modes separates independent batches and never admits hosted deliveries', async (t) => {
  const { s, start, deliver, info, exchange, commit, finish } = await fixture(t)
  const direct = await deliver()
  await s.admin('shop', merchant({ paymentMode: 'delegated' }))
  const delegated = await deliver()
  await s.admin('shop', merchant())
  await deliver()
  await start({ dailyLimit: 2 })
  assert.equal((await info()).rules[0].eligible, 2)
  const task = await exchange()
  assert.deepEqual(task.rows.map((row) => row.id), [direct.order.id])
  const record = tx()
  await commit(task, record)
  Object.assign(direct.record, { state: 'collected', swept: direct.record.received })
  await finish(task, record, 'confirmed', { actualFeeWei: '47000' })
  const next = await exchange()
  assert.deepEqual(next.rows.map((row) => row.id), [delegated.order.id])
  assert.equal(next.rows[0].paymentMode, 'delegated')
})

test('a stalled receipt on BSC yields to an unserved Base rule, then keeps polling the original hash', async (t) => {
  const { s, id, start, save, deliver, exchange, commit, finish } = await fixture(t)
  await deliver()
  await start()
  const task = await exchange()
  const transfer = tx()
  await commit(task, transfer)
  await finish(task, transfer, 'pending', { reason: 'submitted' })
  const base = marketCatalog.find((m) => m.chainId === 8453)
  await s.admin('payment-markets', {
    key: s.key, treasury, paymentMode: 'direct', version: 0, acknowledged: true, enabled: [marketId, base.id],
  })
  await save({ marketId: base.id })
  const issue = s.options.payments.issuePayment
  s.options.payments.issuePayment = async (input) => ({ ...await issue(input), market: input.market })
  const buyer = proof()
  const order = await s.order(buyer, purchase(id, { marketId: base.id, expectedAmount: '5.25' }))
  const { channel } = s.sim.record(order.address).input
  s.sim.fund(order.address, {
    received: '5250000',
    extra: { verifiedFor: { ...base, mode: 'direct', channel, path: pathFor(channel), hub: HUB, treasury } },
  })
  s.sim.step()
  assert.equal((await s.refresh(buyer)).state, 'delivered')
  s.sim.step(60000)
  const other = await exchange()
  assert.equal(other.chainId, 8453)
  assert.equal(other.state, 'prepare')
  await exchange('wait', { lease: other.lease, reason: 'fee_cap' })
  s.sim.step(60000)
  const poll = await exchange()
  assert.equal(poll.hash, transfer.hash)
  assert.equal(poll.state, 'receipt')
})

test('an existing delegated shop can still look up prior invoices but cannot issue via a Stapleport proxy', async (t) => {
  const { s, id, deliver, exchange, commit, start, info } = await fixture(t, 'delegated')
  const { buyer, order } = await deliver()
  await start()
  const task = await exchange()
  s.env.SHOP_RPC_URL = 'https://api.stapleport.com/api/rpc'
  assert.equal((await info()).rules[0].eligible, 0)
  assert.deepEqual(await commit(task, tx()), changed)
  assert.equal((await s.order(buyer, purchase(id))).id, order.id)
  await error(s.request('/api/orders', purchase(id), proof()), 409, 'market_unavailable')
  for (const field of ['selfHub','selfHubs']) {
    await error(s.request('/api/orders', purchase(id, { [field]: nextAddress }), proof()), 400, 'invalid_market')
  }
})

test('a removed historical Hub blocks only that row, with no fallback to the public contract', async (t) => {
  const { s, db, deliver, start, info, exchange } = await fixture(t)
  const old = await deliver()
  const current = await deliver()
  const prefix = 'own_' + nextAddress.slice(2) + '_'
  await run(db, 'UPDATE orders SET collect_id=?||channel WHERE id=?', prefix, old.order.id)
  for (let pass = 0; pass < 2; pass++) {
    const { rows } = await s.admin('sweep')
    assert.equal(rows.length, 2)
    const missing = rows.find((row) => row.id === old.order.id)
    assert.equal(missing.selfHub, null)
    assert.equal(missing.merchantLocked, true)
    const normal = rows.find((row) => row.id === current.order.id)
    assert.equal(normal.selfHub, undefined)
    assert.equal(normal.merchantLocked, pass === 1)
    if (!pass) await start()
  }
  assert.equal((await info()).rules[0].eligible, 1)
  assert.deepEqual((await exchange()).rows.map((row) => row.id), [current.order.id])
})
