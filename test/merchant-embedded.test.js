import assert from 'node:assert/strict'
import test from 'node:test'
import { one, run } from '../src/basic.js'
import { defaultMarket } from '../src/markets.js'
import { merchantExchange } from '../src/merchant/queue.js'
import { error, hash, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'

const address = '0x' + 'b'.repeat(40)
const other = '0x' + 'c'.repeat(40)
const marketId = defaultMarket.id
const path = '/api/admin/merchant-sweep'
const standalone = 'standalone'
const embedded = 'embedded'
const conflict = { state: 'waiting', reason: 'executor_conflict' }
const idle = { state: 'idle' }
const declined = { ok: false, reason: 'merchant_changed' }

async function fixture(t) {
  const executor = { embedded: true, configured: false, inspect: () => ({ address, treasury }) }
  const s = await store(t, { options: { executor } })
  const { id } = await s.open(merchant({ paymentMode: 'direct', firstProduct: local({ codes: ['ONE'] }) }))
  const db = s.env.DB
  const exchange = (executorKind, op = 'pull', fields) =>
    merchantExchange(s.env, { op, address, treasury, ...fields }, { ...s.options, executorKind })
  const info = () => s.admin('merchant-sweep')
  const rule = {
    key: s.key, marketId, mode: 'auto', version: 0, minimum: '1', delayMinutes: 0, intervalMinutes: 0,
    maxGasPriceWei: '9', maxFeeWei: '80000', dailyLimit: 1, signer: address, treasury, acknowledged: true,
  }
  const save = (data) => s.admin('merchant-sweep', { ...rule, ...data })
  const reject = () => error(s.request(path, rule, 'admin'), 409, 'merchant_not_ready')
  const deliver = async () => {
    const buyer = proof()
    const order = await s.order(buyer, purchase(id))
    s.sim.fund(order.address)
    s.sim.step()
    assert.equal((await s.refresh(buyer)).state, 'delivered')
  }
  return { s, db, executor, info, exchange, save, reject, deliver }
}

test('no opt-in means no embedded queue, connection or automatic rule', async (t) => {
  const { executor, info, exchange, reject } = await fixture(t)
  assert.deepEqual(await exchange(embedded), conflict)
  const result = await info()
  assert.deepEqual(result.executor, { embedded: true, configured: false, kind: null, issue: null })
  assert.equal(result.signer, null)
  assert.equal(result.rules[0].mode, 'manual')
  executor.configured = true
  assert.deepEqual(await exchange(standalone, 'pull', { kind: embedded, executorKind: embedded }), conflict)
  await reject()
  assert.deepEqual(await exchange(embedded), idle)
  const connected = await info()
  assert.equal(connected.rules[0].mode, 'manual')
  assert.deepEqual(connected.executor, { embedded: true, configured: true, kind: embedded, issue: null })
  assert.deepEqual(Object.keys(connected.signer).sort(), ['address', 'lastSeen', 'treasury'])
  executor.configured = false
  await reject()
  assert.deepEqual(await exchange(standalone), conflict)
})

test('configuration changes invalidate fresh connections without exposing diagnostic details', async (t) => {
  const { executor, info, exchange, reject, save } = await fixture(t)
  executor.configured = true
  assert.deepEqual(await exchange(embedded), idle)
  for (const [inspect, issue] of [
    [() => ({ issue: 'gas_key' }), 'gas_key'],
    [() => ({ issue: 'gas_wallet' }), 'gas_wallet'],
    [() => ({ issue: 'invalid_treasury' }), 'invalid_treasury'],
    [() => ({ address, treasury: other }), 'treasury_changed'],
    [() => ({ address: other, treasury }), 'executor_conflict'],
    [() => { throw new Error('internal detail') }, 'executor_conflict'],
  ]) {
    executor.inspect = inspect
    const result = await info()
    assert.deepEqual(result.executor, { embedded: true, configured: true, kind: embedded, issue })
    assert.ok(!JSON.stringify(result).includes('internal detail'))
    await reject()
  }
  executor.inspect = () => ({ address, treasury })
  await save()
  executor.configured = false
  assert.deepEqual(await save({ version: 1, mode: 'manual' }), { ok: true, version: 2 })
})

test('a legacy connection survives migration and changing deployment requires both pause and expiry', async (t) => {
  const { s, db, executor, info, exchange, save } = await fixture(t)
  await info()
  await run(db, 'ALTER TABLE merchant_signer DROP COLUMN kind')
  await run(db, 'INSERT INTO merchant_signer VALUES (1,?,?,?)', address, treasury, s.sim.clock())
  const before = await Promise.all([info(), info()])
  for (const state of before) {
    assert.deepEqual(state.executor, { embedded: true, configured: false, kind: standalone, issue: null })
    assert.equal(state.signer.address, address)
  }
  await save({ mode: 'observe' })
  executor.configured = true
  assert.equal((await info()).executor.issue, 'executor_conflict')
  s.sim.step(600001)
  assert.deepEqual(await exchange(embedded), conflict)
  executor.configured = false
  assert.deepEqual(await exchange(standalone), idle)
  await save({ version: 1, mode: 'manual' })
  executor.configured = true
  s.sim.step(600000)
  assert.deepEqual(await exchange(embedded), conflict)
  s.sim.step(1)
  assert.deepEqual(await exchange(embedded), idle)
  assert.equal((await info()).executor.kind, embedded)
  executor.configured = false
  s.sim.step(600001)
  assert.deepEqual(await exchange(standalone), idle)
  assert.equal((await info()).executor.kind, standalone)
})

test('changing deployment cannot take over a lease, broadcast twice or bypass pending receipts', async (t) => {
  const { s, db, executor, exchange, save, deliver } = await fixture(t)
  executor.configured = true
  await exchange(embedded)
  await save()
  await deliver()
  const { lease } = await exchange(embedded)
  const tx = { from: address, hash: hash(), nonce: '0', gas: '24000', gasPriceWei: '2', extraWei: '0', feeWei: '48000' }
  executor.configured = false
  assert.deepEqual(await exchange(standalone, 'commit', { lease, tx }), declined)
  assert.deepEqual(await exchange(embedded, 'commit', { lease, tx }), declined)
  executor.configured = true
  assert.deepEqual(await exchange(embedded, 'commit', { lease, tx }), { ok: true })
  assert.deepEqual(await exchange(embedded, 'commit', { lease, tx }), declined)
  await save({ version: 1, mode: 'manual' })
  executor.configured = false
  s.sim.step(600001)
  assert.deepEqual(await exchange(standalone), conflict)
  assert.deepEqual(await exchange(standalone, 'finish', { hash: tx.hash, state: 'confirmed', lease, actualFeeWei: '1' }), declined)
  assert.deepEqual({ ...await one(db, 'SELECT state,hash FROM merchant_jobs') }, { state: 'pending', hash: tx.hash })
  executor.configured = true
  assert.equal((await exchange(embedded)).state, 'receipt')
})
