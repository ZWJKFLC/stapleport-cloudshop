import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { id } from '../src/basic.js'
import { base, bscTether, marketId, network } from './multichain-fixture.js'
import { client, error, local, merchant, proof, purchase, treasury } from './shop-fixture.js'

const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')
const root = resolve(import.meta.dirname, '..')
const bscId = marketId(bscTether)
const baseId = marketId(base)
const enabled = [bscId, baseId]
const path = '/api/admin/payment-markets'
const codes = ['TEST-BSC-LEGACY', 'TEST-BASE-USDC', 'TEST-BSC-ONLY']

async function offline(request, net) {
  const url = new URL(request.url)
  const target = {
    'https://bsc-dataseed.bnbchain.org/': 'https://rpc-56.invalid/',
    'https://base-rpc.publicnode.com/': 'https://rpc-8453.invalid/',
  }[url.href] ?? (url.origin === 'https://api.stapleport.com' && url.pathname.startsWith('/v1/orders')
    ? 'https://collect.invalid' + url.pathname + url.search : null)
  assert.ok(target, 'Unexpected service ' + url.origin)
  return net.fetch(target, {
    method: request.method, body: await request.text(), credentials: 'omit', redirect: 'manual',
  })
}

async function runtime(t, quick) {
  const config = JSON.parse(readFileSync(resolve(root, quick ? 'wrangler.jsonc' : 'wrangler.d1.jsonc')))
  const source = buildSync({
    entryPoints: [resolve(root, config.main)], bundle: true, write: false, format: 'esm',
    target: 'es2022', external: ['cloudflare:workers'], define: { 'Date.now': 'fixtureNow' },
  }).outputFiles[0].text
  const net = network(t, 'hosted')
  const start = Math.max(0, Math.ceil((Date.now() - net.now()) / 1000)) + 600
  const bindings = quick ? { SHOP_TREASURY: treasury } : { SHOP_KEY: 'shop_' + id() + id() }
  const storage = quick ? {
    durableObjects: Object.fromEntries(config.durable_objects.bindings.map(({ name, class_name }) =>
      [name, { className: class_name, useSQLite: true }])),
  } : { d1Databases: { DB: 'd1-' + id() } }
  const unexpected = []
  let invoices = 0
  function options(seconds) {
    net.at(start + seconds)
    return convertV4MiniflareOptions({
      host: '127.0.0.1', port: 0, telemetry: { enabled: false }, unsafeInspectDurableObjects: quick,
      workers: [{
        name: config.name,
        modules: true,
        script: 'const fixtureNow = () => ' + net.now() + ';\n' + source,
        compatibilityDate: config.compatibility_date,
        compatibilityFlags: config.compatibility_flags,
        ...storage,
        bindings,
        async outboundService(request) {
          try {
            if (request.method === 'POST' && new URL(request.url).pathname === '/v1/orders') invoices++
            return await offline(request, net)
          } catch (err) {
            unexpected.push(err)
            return new Response(null, { status: 503 })
          }
        },
      }],
    })
  }
  const mf = new Miniflare(options(0))
  t.after(async () => {
    await mf.dispose()
    assert.deepEqual(unexpected, [])
  })
  const reload = (seconds) => mf.setOptions(options(seconds))
  const query = async (sql) => {
    if (quick) {
      const store = await mf.unsafeGetDurableObjectStorage(config.name, 'ShopStore', { name: 'store' })
      return store.exec(sql)
    }
    return (await (await mf.getD1Database('DB')).prepare(sql).all()).results
  }
  const send = async (req) => mf.dispatchFetch(req.url, {
    method: req.method, headers: Object.fromEntries(req.headers), redirect: 'manual',
    body: req.body ? await req.arrayBuffer() : undefined,
  })
  const api = await client(send, quick ? { SHOP_KEY: 'shop_' + id() + id() } : bindings)
  if (quick) {
    assert.deepEqual(await api.admin('activation'), { stage: 'claim' })
    const [{ activation_code: code }] = await query('SELECT activation_code FROM shop_activation WHERE id=1')
    api.key = (await api.admin('activate', { code })).key
  }
  const login = () => api.admin('login', { key: api.key })
  await login()
  if (quick) await api.admin('payment-mode', { paymentMode: 'hosted' })
  else {
    await error(api.request('/api/admin/shop', merchant({ paymentMode: undefined }), 'admin'), 400, 'bad_request')
    assert.equal((await api.dash()).shop, null)
  }
  await api.admin('shop', merchant())
  const product = await api.admin('product', local({ price: '0.1', codes }))
  await api.admin('english', {
    id: product.id, version: 0, productVersion: (await api.dash()).products[0].version, enabled: true,
    name: 'Handbook', description: 'Digital license', category: 'Books', variant: '', seoTitle: '', seoDescription: '',
  })
  const version = async () => (await query('SELECT version FROM app_meta WHERE id=1'))[0].version
  const fund = (asset, address, second, raw) => net.fund(asset, address, start + second, raw)
  const sweep = (asset, address, second) => net.sweep(asset, address, start + second)
  return { ...api, net, query, reload, login, fund, sweep, version, invoices: () => invoices, product: product.id }
}

async function saveOnce(s, version, markets) {
  const input = { enabled: markets, version, key: s.key, treasury, paymentMode: 'hosted', acknowledged: true }
  const submit = () => s.request(path, input, 'admin')
  const replies = await Promise.all([submit(), submit()])
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409])
  await error(replies.find((r) => r.status === 409), 409, 'market_changed')
  assert.deepEqual(await replies.find((r) => r.ok).json(), { ok: true, version: version + 1 })
  const { paymentMarkets } = await s.dash()
  assert.equal(paymentMarkets.version, version + 1)
  assert.deepEqual(paymentMarkets.enabled, markets)
  assert.equal(await s.version(), 4)
}

async function rollback(s, buyer, old) {
  await s.query('CREATE TABLE test_rollback (stop INTEGER NOT NULL)')
  await s.query('INSERT INTO test_rollback VALUES (1)')
  await s.query(`CREATE TRIGGER test_interrupt BEFORE UPDATE OF version ON app_meta
    WHEN NEW.version=4 AND (SELECT stop FROM test_rollback)=1
    BEGIN SELECT RAISE(ABORT,'test_interrupt'); END`)
  const schema = () => s.query('SELECT type,name,sql FROM sqlite_master ORDER BY type,name')
  const before = await schema()
  const previous = await s.dash()
  await error(s.request(path, {
    version: 0, enabled, key: s.key, paymentMode: 'hosted', treasury, acknowledged: true,
  }, 'admin'), 503, 'unavailable')
  assert.equal(await s.version(), 3)
  assert.deepEqual(await schema(), before)
  assert.deepEqual(await s.dash(), previous)
  assert.deepEqual(await s.lookup(buyer), old)
  await s.query('UPDATE test_rollback SET stop=0')
}

async function routes(s, markets) {
  const both = markets.length === 2
  for (const endpoint of ['/api/shop', '/api/shop?summary=1']) {
    const { shop } = await s.data(endpoint)
    assert.deepEqual(shop.markets.map((m) => m.id), markets)
    assert.ok(!('treasury' in shop || 'marketVersion' in shop))
  }
  for (const route of ['/', '/p/' + s.product, '/en/', '/en/p/' + s.product, '/llms.txt']) {
    const page = await s.request(route)
    assert.equal(page.status, 200, route)
    const html = await page.text()
    assert.equal(html.includes('Base USDC'), both, route)
    if (route !== '/llms.txt') {
      const { shop } = JSON.parse(html.match(/<script id="store-data"[^>]*>(.*?)<\/script>/s)[1])
      assert.deepEqual(shop.markets.map((m) => m.id), markets)
    }
    for (const secret of [treasury, s.key, ...codes]) assert.ok(!html.includes(secret), route)
  }
}

async function sweepAndRetry(s, old, current, bsc) {
  const { rows } = await s.admin('sweep')
  assert.deepEqual(rows.map((r) => [r.id, r.market?.id, r.balance]), [
    [current.id, baseId, '0.1'], [old.id, undefined, '0.1'],
  ])
  const buyer = proof()
  const next = await s.order(buyer, bsc)
  assert.equal(next.state, 'pending')
  assert.equal(next.market.id, bscId)
  s.fund(base, next.address, 1040, 100000n)
  const payouts = [
    [old, s.sweep(bscTether, old.address, 1050), '0.099999999999999998'],
    [current, s.sweep(base, current.address, 1050), '0.099998'],
  ]
  await s.reload(2050)
  const waiting = await s.refresh(buyer)
  assert.equal(waiting.state, 'pending')
  assert.equal(waiting.received, '0')
  assert.deepEqual(waiting.codes, [])
  for (const [order, tx, net] of payouts) {
    await s.admin('orders/' + order.id + '/refresh', {})
    const detail = await s.details(order.id)
    assert.equal(detail.state, 'delivered')
    assert.deepEqual(detail.market, order.market)
    assert.equal(detail.settlement, 'swept')
    assert.equal(detail.net, net)
    assert.equal(detail.tx, tx)
  }
  assert.deepEqual((await s.admin('sweep')).rows, [])
  const { stats } = await s.dash()
  assert.deepEqual([stats.sales, stats.unswept, stats.delivered], ['0.2', '0', 2])
  s.fund(bscTether, next.address, 2055, 10n ** 17n)
  await s.reload(2080)
  const paid = await s.refresh(buyer)
  assert.deepEqual(paid.codes, [codes[2]])
  assert.equal(paid.market.id, bscId)
  const { products: [{ stock, held, sold }] } = await s.dash()
  assert.deepEqual([stock, held, sold], [0, 0, 3])
  assert.equal(s.invoices(), 3)
  assert.deepEqual(await s.query('PRAGMA foreign_key_check'), [])
}

async function checkout(s) {
  assert.equal(await s.version(), 3)
  assert.equal((await s.dash()).retailMinimum, '0.1')
  const legacy = purchase(s.product, { price: '0.1' })
  const selected = { ...legacy, expectedAmount: '0.1', marketId: baseId }
  const bsc = { ...selected, marketId: bscId }
  await error(s.request('/api/quote', selected), 409, 'market_changed')
  const prior = proof()
  const old = await s.order(prior, legacy)
  assert.equal(old.state, 'pending')
  assert.ok(!('market' in old))
  await rollback(s, prior, old)
  await saveOnce(s, 0, enabled)
  await s.reload(30)
  await s.login()
  assert.equal(await s.version(), 4)
  assert.deepEqual(await s.lookup(prior), old)
  assert.deepEqual(await s.order(prior, legacy), old)
  assert.deepEqual(await s.query('SELECT market FROM orders'), [{ market: null }])
  await routes(s, enabled)

  await error(s.request('/api/quote', legacy), 400, 'market_required')
  const quote = await s.data('/api/quote', selected)
  assert.deepEqual(quote.market, { ...base, network: 'Base', id: baseId })
  assert.equal(quote.amount, '0.1')
  const buyer = proof()
  const [first, retry] = await Promise.all([s.order(buyer, selected), s.order(buyer, selected)])
  assert.equal(first.id, retry.id)
  const current = await s.lookup(buyer)
  assert.equal(current.state, 'pending')
  assert.deepEqual(current.market, quote.market)
  assert.notEqual(current.address, old.address)
  assert.equal(s.net.orders.size, 2)
  assert.equal(s.invoices(), 2)
  await error(s.request('/api/orders', bsc, buyer), 409, 'conflict')
  for (const route of ['/admin', '/basket', '/orders', '/order/' + current.id]) {
    const page = await s.request(route)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('x-robots-tag'), /noindex/)
    assert.match(page.headers.get('cache-control'), /no-store/)
    const html = await page.text()
    assert.ok(!html.includes(current.address) && !html.includes(buyer))
  }
  await saveOnce(s, 1, [bscId])
  await s.reload(60)
  await routes(s, [bscId])
  await error(s.request('/api/orders', selected, proof()), 409, 'market_changed')
  assert.deepEqual(await s.order(buyer, selected), current)
  assert.deepEqual(await s.lookup(prior), old)
  s.fund(bscTether, old.address, 40, 10n ** 17n)
  s.fund(base, current.address, 45, 100000n)
  const waiting = await s.refresh(buyer)
  assert.equal(waiting.state, 'confirming')
  assert.deepEqual(waiting.codes, [])
  const settled = await s.refresh(prior)
  assert.deepEqual(settled.codes, [codes[0]])
  assert.equal(settled.received, '0.1')
  assert.ok(!('market' in settled))

  await s.reload(1020)
  const offset = s.net.reads.length
  await Promise.all([s.refresh(buyer), s.refresh(buyer)])
  const completed = await s.lookup(buyer)
  assert.equal(completed.state, 'delivered')
  assert.equal(completed.received, '0.1')
  assert.deepEqual(completed.codes, [codes[1]])
  assert.deepEqual(completed.market, quote.market)
  assert.deepEqual([...new Set(s.net.reads.slice(offset).map((r) => r.chainId))], [8453])
  assert.deepEqual(await s.order(buyer, selected), completed)
  assert.deepEqual(await s.lookup(prior), settled)
  const rows = await s.query('SELECT market,amount,received,accepted FROM orders ORDER BY created')
  const amount = { amount: 100000, received: '100000000000000000', accepted: '100000000000000000' }
  assert.deepEqual(rows, [{ market: null, ...amount }, { market: baseId, ...amount }])
  const final = await s.dash()
  const [{ sold, held, stock }] = final.products
  assert.deepEqual([sold, held, stock, final.stats.delivered], [2, 0, 1, 2])
  assert.equal(final.paymentMarkets.version, 2)
  assert.deepEqual(final.paymentMarkets.enabled, [bscId])
  assert.equal(await s.version(), 4)
  await sweepAndRetry(s, old, current, bsc)
}

for (const quick of [false, true]) {
  const label = quick ? 'SQLite DO' : 'D1'
  test('workerd/' + label + ' · v3 to v4 rollback, reload, concurrent selection, BSC and 0.1 Base USDC', async (t) => {
    await checkout(await runtime(t, quick))
  })
}
