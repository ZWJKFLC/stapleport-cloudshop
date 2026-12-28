import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { sweepConfiguration } from '../scripts/setup-sweep.mjs'
import { id } from '../src/basic.js'
import { defaultMarket } from '../src/markets.js'
import { chain, randomAddress } from './merchant-worker-fixture.mjs'
import { price } from './merchant-tx-fixture.js'
import { client, error, local, merchant, proof, purchase } from './shop-fixture.js'

const root = resolve(import.meta.dirname, '..')
const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')
const path = '/api/admin/merchant-sweep'
const marketId = defaultMarket.id

function bundle(main, net, trigger = false) {
  const entry = trigger ? {
    stdin: {
      resolveDir: import.meta.dirname, contents: `
        import { ShopStore as Store } from '../src/worker.js'
        export { default, ShopVault, MerchantQueue, SweepExecutor } from '../src/worker.js'
        export class ShopStore extends Store {
          triggerAlarm() { return this.alarm() }
        }`,
    },
  } : { entryPoints: [resolve(root, main)] }
  return buildSync({
    ...entry, bundle: true, write: false, format: 'esm',
    target: 'es2022', external: ['cloudflare:workers'],
    define: net ? { 'Date.now': 'fixtureNow' } : {},
  }).outputFiles[0].text
}

function objects(config) {
  const sqlite = new Set(config.migrations.flatMap((migration) => migration.new_sqlite_classes))
  return Object.fromEntries(config.durable_objects.bindings.map(({ name, class_name }) =>
    [name, { className: class_name, useSQLite: sqlite.has(class_name) }]))
}

async function runtime(t, quick, funded = false, embedded = false) {
  const config = JSON.parse(readFileSync(resolve(root, quick ? 'wrangler.jsonc' : 'wrangler.d1.jsonc')))
  const treasury = randomAddress()
  const signing = sweepConfiguration(['--shop', config.name, '--treasury', treasury])
  const secret = generatePrivateKey()
  const address = privateKeyToAccount(secret).address.toLowerCase()
  const shopKey = id('shop_') + id()
  const storage = quick ? {
    bindings: { SHOP_TREASURY: embedded && funded ? 'eoa:' + treasury : treasury },
    durableObjects: objects(config),
  } : { bindings: { SHOP_KEY: shopKey }, d1Databases: { DB: id('d1-') } }
  const hasSecret = (value) => JSON.stringify(value).toLowerCase().includes(secret.slice(2))
  const sensitive = (value) => hasSecret(value) || /0xf9[\da-f]{600,}/i.test(JSON.stringify(value))
  let leaked = false
  const net = funded ? chain(address, treasury) : null
  const sources = new Map((embedded ? [config] : [config, signing]).map((w) => [w, bundle(w.main, net, embedded)]))
  const engineWorker = embedded ? config.name : signing.name
  const engineClass = embedded ? 'SweepExecutor' : 'MerchantSigner'
  const unexpected = []
  let orderId
  async function beforeSend(hash) {
    const rows = await query(`SELECT j.hash,j.state,j.reason,i.order_id FROM merchant_jobs j
      JOIN merchant_items i ON i.hash=j.hash`)
    assert.deepEqual(rows, [{ hash, state: 'pending', reason: 'broadcast_unknown', order_id: orderId }])
  }
  const worker = (settings) => ({
    name: settings.name,
    modules: true,
    script: net ? net.source(sources.get(settings), settings === signing) : sources.get(settings),
    compatibilityDate: settings.compatibility_date,
    compatibilityFlags: settings.compatibility_flags,
    async outboundService(request) {
      try {
        assert.ok(net, 'empty queue should not use RPC')
        assert.ok(!hasSecret([request.url, [...request.headers], await request.clone().text()]))
        return await net.rpc(request, settings === signing || (embedded && request.url === net.sweepUrl), beforeSend)
      } catch (err) {
        unexpected.push(err instanceof assert.AssertionError ? err : err.name)
        return new Response(null, { status: 503 })
      }
    },
  })
  const options = () => convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, cf: false, telemetry: { enabled: false }, unsafeInspectDurableObjects: true,
    handleStructuredLogs(entry) { leaked ||= sensitive(entry) },
    workers: [
      { ...worker(config), ...storage },
      ...embedded ? [] : [{
        ...worker(signing),
        durableObjects: objects(signing),
        bindings: { ...signing.vars, ['SWEEP_PRIVATE_KEY']: secret },
        serviceBindings: Object.fromEntries(signing.services.map(({ binding, service, entrypoint }) =>
          [binding, { name: service, entrypoint }])),
      }],
    ],
  })
  const mf = new Miniflare(options())
  async function advance(seconds) {
    net.advance(seconds)
    await mf.setOptions(options())
  }
  t.after(async () => {
    await mf.dispose()
    assert.deepEqual(unexpected, [])
    assert.equal(leaked, false, 'signing material in workerd logs')
  })
  await mf.ready
  const query = async (sql) => {
    const rows = quick
      ? await (await mf.unsafeGetDurableObjectStorage(config.name, 'ShopStore', { name: 'store' })).exec(sql)
      : (await (await mf.getD1Database('DB', config.name)).prepare(sql).all()).results
    assert.ok(!sensitive(rows), 'signing material in shop storage')
    return rows
  }
  const send = async (request) => {
    const response = await mf.dispatchFetch(request.url, {
      method: request.method, headers: Object.fromEntries(request.headers), redirect: 'manual',
      body: request.body ? await request.arrayBuffer() : undefined,
    })
    const body = await response.clone().text()
    assert.ok(!sensitive([[...response.headers], body]), 'signing material in HTTP response')
    return response
  }
  const signer = embedded ? null : await mf.getWorker(signing.name)
  async function tick() {
    if (embedded) {
      const stores = await mf.getDurableObjectNamespace('SHOP_STORE', config.name)
      return stores.getByName('store').triggerAlarm()
    }
    const worker = await mf.getWorker(signing.name)
    const result = await worker.scheduled({ scheduledTime: Date.now(), cron: signing.triggers.crons[0] })
    assert.equal(result.outcome, 'ok')
  }
  const api = await client(send, { SHOP_KEY: shopKey })
  if (quick) {
    assert.deepEqual(await api.admin('activation'), { stage: 'claim', ...(embedded && funded && { wallet: true }) })
    const [{ activation_code: code }] = await query('SELECT activation_code FROM shop_activation WHERE id=1')
    api.key = (await api.admin('activate', { code })).key
    await api.admin('login', { key: api.key })
    await tick()
    await error(api.request(path, undefined, 'admin'), 409, 'payment_mode_required')
    await api.admin('payment-mode', { paymentMode: 'direct' })
    if (embedded) {
      await tick()
      assert.deepEqual(await query("SELECT 1 FROM sqlite_master WHERE name='merchant_signer'"), [])
      const status = async () => (await api.admin('merchant-sweep')).executor
      assert.deepEqual(await status(), { embedded: true, configured: false, issue: null, kind: null })
      if (!funded) {
        storage.bindings['SWEEP_PRIVATE_KEY'] = 'invalid'
        await mf.setOptions(options())
        await tick()
        assert.equal((await status()).issue, 'gas_key')
        assert.equal((await api.dash()).shop.paymentMode, 'direct')
        assert.deepEqual(await query('SELECT 1 FROM merchant_signer'), [])
      }
      storage.bindings['SWEEP_PRIVATE_KEY'] = secret
      if (funded) storage.bindings.SWEEP_RPC_URL_56 = net.sweepUrl
      await mf.setOptions(options())
    }
  } else {
    await api.open(merchant({ setup: true, treasury, paymentMode: 'direct' }))
    await tick()
    assert.deepEqual(await query('SELECT address,treasury FROM merchant_signer'), [{ address, treasury }])
  }
  assert.equal((await api.dash()).shop.paymentMode, 'direct')
  async function checkEngine() {
    const engine = (await mf.getDurableObjectNamespace('SWEEP_ENGINE', engineWorker)).getByName('signer')
    await assert.rejects(async () => engine.fetch(api.origin + '/tick', { method: 'POST' }),
      /does not export a fetch\(\) function/)
    const results = await Promise.all(Array.from({ length: 5 }, () => engine.tick()))
    const states = results.map((result) => result.state === 'waiting' ? result.reason : result.state)
    assert.ok(states.includes('idle') && states.includes('busy'))
    assert.ok(states.every((state) => ['idle', 'busy'].includes(state)))
    await checkStorage()
  }
  async function checkStorage() {
    const db = await mf.unsafeGetDurableObjectStorage(engineWorker, engineClass, { name: 'signer' })
    const tables = await db.exec("SELECT name FROM sqlite_master WHERE name <> '__miniflare_do_name'")
    assert.deepEqual(tables, [])
  }
  return {
    api, query, tick, signer, treasury, address, quick, embedded, checkEngine, net, advance, checkStorage,
    expectOrder(id) { orderId = id },
  }
}

async function checkHttp({ api, signer, address, treasury, quick, embedded }) {
  const pull = { op: 'pull', address: randomAddress(), treasury }
  if (signer) await assert.rejects(async () => signer.fetch(api.origin + '/exchange', {
    method: 'POST', body: JSON.stringify(pull),
  }), /does not export a fetch\(\) function/)
  await error(api.request(path), 401, 'unauthorized')
  await error(api.request(path, pull), 401, 'unauthorized')
  for (const route of ['/api/merchant-sweep', '/api/merchant/exchange', path + '/exchange', '/api/embeddedExchange']) {
    await error(api.request(route, pull, 'admin'), 404, 'not_found')
  }
  await error(api.request(path, { ...pull, key: api.key }, 'admin'), 400, 'merchant_rule')
  const initial = await api.admin('merchant-sweep')
  assert.deepEqual(initial.executor,
    { embedded: quick, configured: embedded, issue: null, kind: quick ? null : 'standalone' })
  assert.equal(initial.signer?.address ?? null, quick ? null : address)
  assert.deepEqual(initial.rules.map((r) => [r.marketId, r.mode, r.version]), [[marketId, 'manual', 0]])
}

async function checkRules({ api, tick, query, treasury, address, quick, embedded }) {
  const base = { key: api.key, treasury, marketId }
  const limits = {
    signer: address, minimum: '1', delayMinutes: 0, intervalMinutes: 0, dailyLimit: 3,
    maxGasPriceWei: '100000000', maxFeeWei: '1000000000000000',
  }
  const observe = { ...base, ...limits, acknowledged: true, mode: 'observe', version: 0 }
  if (quick) await error(api.request(path, observe, 'admin'), 409, 'merchant_not_ready')
  await tick()
  const connected = await api.admin('merchant-sweep')
  assert.deepEqual(connected.executor,
    { embedded: quick, configured: embedded, issue: null, kind: embedded ? 'embedded' : 'standalone' })
  assert.equal(connected.signer.address, address)
  assert.equal(connected.signer.treasury, treasury)
  assert.ok(connected.signer.lastSeen > 0 && connected.signer.lastSeen <= connected.now)
  assert.deepEqual(connected.jobs, [])
  await error(api.request(path, { ...observe, signer: treasury }, 'admin'), 409, 'merchant_signer')
  await error(api.request(path, { ...observe, acknowledged: false }, 'admin'), 400, 'merchant_rule')
  await error(api.request(path, { ...observe, key: '' }, 'admin'), 403, 'invalid_key')
  for (const [version, mode] of ['observe', 'auto'].entries()) {
    const rule = { ...observe, mode, version }
    assert.deepEqual(await api.admin('merchant-sweep', rule), { ok: true, version: version + 1 })
    await error(api.request(path, rule, 'admin'), 409, 'merchant_changed')
    await Promise.all([tick(), tick()])
    const { rules: [current], jobs } = await api.admin('merchant-sweep')
    assert.equal(current.marketId, marketId)
    assert.equal(current.mode, mode)
    assert.equal(current.version, version + 1)
    for (const [key, value] of Object.entries(limits)) assert.equal(current[key], value, key)
    assert.equal(current.reason, 'idle')
    assert.ok(current.lastCheck > 0)
    assert.deepEqual([current.eligible, current.total, current.usedToday, jobs], [0, '0', 0, []])
  }
  const pause = { ...base, version: 2, mode: 'manual' }
  assert.deepEqual(await api.admin('merchant-sweep', pause), { ok: true, version: 3 })
  const [paused] = (await api.admin('merchant-sweep')).rules
  assert.equal(paused.mode, 'manual')
  assert.equal(paused.version, 3)
  await tick()
  assert.deepEqual((await api.admin('merchant-sweep')).rules, [paused])
  assert.ok(!JSON.stringify(await api.data('/api/shop')).includes(address))
  assert.equal((await query('SELECT * FROM merchant_signer')).length, 1)
  assert.equal((await query('SELECT * FROM merchant_rules')).length, 1)
  assert.deepEqual(await query('SELECT * FROM merchant_jobs'), [])
  assert.deepEqual(await query('SELECT * FROM merchant_items'), [])
}

async function checkFunded({ api, query, tick, treasury, address, net, expectOrder, advance, checkStorage }) {
  const codes = [id(), id()]
  const product = await api.admin('product', local({ price: '1', codes }))
  async function deliver(index) {
    const buyer = proof()
    const order = await api.order(buyer, purchase(product.id, { price: '1' }))
    assert.equal(order.state, 'pending')
    net.fund(order.address)
    await advance(30)
    const paid = await api.refresh(buyer)
    assert.equal(paid.state, 'delivered')
    assert.equal(paid.received, '1')
    assert.deepEqual(paid.codes, [codes[index]])
    return paid
  }
  await tick()
  const status = () => api.admin('merchant-sweep')
  const rule = {
    key: api.key, treasury, marketId: net.marketId, signer: address,
    acknowledged: true, minimum: '1', delayMinutes: 0, intervalMinutes: 0, dailyLimit: 1,
    maxGasPriceWei: '100000000', maxFeeWei: '1000000000000000',
  }
  await api.admin('merchant-sweep', { ...rule, mode: 'observe', version: 0 })
  const first = await deliver(0)
  expectOrder(first.id)
  await tick()
  const observed = await status()
  assert.deepEqual([observed.rules[0].reason, observed.rules[0].eligible, observed.jobs], ['simulated', 1, []])
  assert.deepEqual(net.counts(), { broadcasts: 0, polls: 0 })
  await api.admin('merchant-sweep', { ...rule, mode: 'auto', version: 1 })
  await Promise.all([tick(), tick()])
  const pending = await status()
  assert.equal(pending.jobs.length, 1, pending.rules[0].reason)
  const hash = net.hash()
  assert.match(hash, /^0x[0-9a-f]{64}$/)
  assert.equal(pending.jobs[0].hash, hash)
  assert.equal(pending.jobs[0].state, 'pending')
  assert.equal(pending.jobs[0].reason, 'submitted')
  assert.equal(pending.rules[0].usedToday, 1)
  assert.deepEqual(await query('SELECT order_id,hash FROM merchant_items'), [{ order_id: first.id, hash }])
  const [reservation] = await query('SELECT * FROM merchant_jobs')
  assert.equal(reservation.amount, 1000000)
  assert.deepEqual(Object.keys(JSON.parse(reservation.tx)).sort(),
    ['extraWei', 'feeWei', 'from', 'gas', 'gasPriceWei', 'hash', 'nonce'])
  for (const value of [api.key, ...codes]) assert.ok(!JSON.stringify([pending, reservation]).includes(value))
  await checkStorage()
  await tick()
  assert.deepEqual(net.counts(), { broadcasts: 1, polls: 0 })
  await advance(60)
  await tick()
  assert.deepEqual(net.counts(), { broadcasts: 1, polls: 1 })
  assert.equal((await status()).jobs[0].state, 'pending')
  net.mine()
  await advance(60)
  await tick()
  const confirmed = await status()
  assert.equal(confirmed.jobs[0].state, 'confirmed')
  assert.equal(confirmed.jobs[0].actualFeeWei, String(200000n * price))
  assert.equal((await api.details(first.id)).settlement, 'swept')
  const second = await deliver(1)
  assert.notEqual(second.id, first.id)
  await tick()
  const { rules: [limited], jobs } = await status()
  assert.deepEqual([limited.reason, limited.usedToday, limited.eligible], ['daily_limit', 1, 1])
  assert.equal(jobs.length, 1)
  assert.deepEqual(net.counts(), { broadcasts: 1, polls: 2 })
  await checkStorage()
  assert.deepEqual(await query('SELECT hash,state FROM merchant_jobs'), [{ hash, state: 'confirmed' }])
  assert.deepEqual(await query('SELECT order_id,hash FROM merchant_items'), [{ order_id: first.id, hash }])
}

for (const [quick, embedded] of [[true, true], [true, false], [false, false]]) {
  const label = embedded ? 'embedded' : quick ? 'SQLite DO' : 'D1'
  test('workerd/' + label + ' · automatic sweep executor, private RPC, observe, auto and pause', async (t) => {
    const shop = await runtime(t, quick, false, embedded)
    await checkHttp(shop)
    await checkRules(shop)
    await shop.checkEngine()
  })
  test('workerd/' + label + ' · delivery, hash before broadcast, receipt and daily limit', async (t) => {
    await checkFunded(await runtime(t, quick, true, embedded))
  })
}

if (process.env.CLOUD_SHOP_TEST_ALARM === '1') test('embedded · first scheduled heartbeat without HTTP polling', async (t) => {
  const { api, query, address } = await runtime(t, true, false, true)
  const start = Date.now()
  do {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const [row] = await query('SELECT address,kind FROM merchant_signer')
    if (!row) continue
    assert.deepEqual(row, { address, kind: 'embedded' })
    assert.equal((await api.admin('merchant-sweep')).rules[0].mode, 'manual')
    return
  } while (Date.now() - start < 85000)
  assert.fail('no scheduled connection')
})
