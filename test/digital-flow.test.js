import assert from 'node:assert/strict'
import test from 'node:test'
import { digitalSchema } from '../migrations/digital.js'
import { createSchema as v2 } from '../migrations/upgrade.js'
import { createSchema as v3 } from '../migrations/retail-v3.js'
import { enableMarkets } from '../migrations/payment-markets.js'
import { defaultMarket, marketCatalog } from '../src/markets.js'
import { base, network } from './multichain-fixture.js'
import { all, id, one, sql, tag, WEEK } from '../src/basic.js'
import { error, local, merchant, proof, purchase, raw, store, treasury } from './shop-fixture.js'

const item = (fulfillment, fields = {}) => local({ name: '作品集', codes: [], fulfillment, ...fields })
const apiConfig = () => ({
  SHOP_FULFILLMENT_URL: 'https://licenses.example.com/orders',
  SHOP_FULFILLMENT_SECRET: id() + id(),
})
const addApi = (fields = {}) => item('api', { apiSku: 'Pro:1', ...fields })
const next = (s, key) => {
  s.sim.step()
  return s.refresh(key)
}
async function paid(s, key, order) {
  s.sim.fund(order.address)
  return next(s, key)
}
const grant = (s, key) => s.data('/api/order/download', {}, key)
const flight = (s, ticket, part = 0) => s.request('/api/download', { ticket, part })
const contents = async (s, ticket) => new Uint8Array(await (await flight(s, ticket)).arrayBuffer())

async function upload(s, bytes, name = '作品.zip') {
  const f = await s.admin('files', { size: bytes.length, name })
  for (let i = 0; i < f.parts; i++) {
    const res = await s.send(new Request(s.origin + '/api/admin/files/' + f.id + '/' + i, {
      method: 'POST', headers: { cookie: s.cookie(), origin: s.origin, 'content-type': 'application/octet-stream' },
      body: bytes.slice(i * f.partSize, (i + 1) * f.partSize),
    }))
    assert.equal(res.status, 200)
  }
  await s.admin('files/' + f.id + '/finish', {})
  return f.id
}

test('one upload can be sold repeatedly and each payment unlocks only its original version', async (t) => {
  const s = await store(t)
  await s.login()
  const first = Uint8Array.of(0, 254, 2, 28, 240)
  const latest = Uint8Array.of(255, 1, 45, 7, 93)
  const fileId = await upload(s, first)
  const original = item('file', { fileId, instructions: 'private user guide' })
  const { id } = await s.admin('shop', merchant({ firstProduct: original }))
  const readItem = async () => (await s.dash()).products.find((p) => p.id === id)
  const v1 = await readItem()
  const a = proof()
  const b = proof()
  const o1 = await s.order(a, purchase(id))
  const o2 = await s.order(b, purchase(id))
  assert.equal(o1.fulfillment, 'file')
  assert.ok(!o1.file && !o1.delivery && !o1.instructions)
  assert.equal(o1.address === o2.address, false)
  await error(s.request('/api/order/download', {}, b), 404, 'not_found')
  await error(s.request('/api/order/download', {}, proof()), 404, 'not_found')
  await error(s.request('/api/admin/files'), 401, 'unauthorized')
  const replacement = await upload(s, latest, '新版.zip')
  await s.admin('product', { ...original, id, fileId: replacement, version: v1.version, instructions: 'v2' })
  await error(s.request('/api/admin/files/' + fileId + '/remove', {}, 'admin'), 409, 'file_in_use')
  await error(s.request('/api/admin/product', { ...original, id, version: v1.version }, 'admin'), 409, 'conflict')
  s.sim.fund(o1.address, { state: 'partial', received: raw('0.25') })
  assert.equal((await next(s, a)).state, 'partial')
  await error(s.request('/api/order/download', {}, a), 404, 'not_found')
  s.sim.fund(o1.address, { state: 'confirming' })
  assert.equal((await next(s, a)).state, 'confirming')
  await error(s.request('/api/order/download', {}, a), 404, 'not_found')
  s.sim.step(60_000)
  const delivered = await paid(s, a, o1)
  assert.equal(delivered.state, 'delivered')
  assert.equal(delivered.instructions, original.instructions)
  assert.deepEqual(delivered.file, { name: '作品.zip', size: first.length })
  const pass = await grant(s, a)
  assert.equal(pass.expiresAt, s.sim.clock() + 600_000)
  assert.deepEqual(await contents(s, pass.ticket), first)
  await error(s.request('/api/order/download', {}, b), 404, 'not_found')
  await paid(s, b, o2)
  assert.deepEqual(await contents(s, (await grant(s, b)).ticket), first)
  const c = proof()
  const o3 = await s.order(c, purchase(id))
  const newer = await paid(s, c, o3)
  assert.equal(newer.instructions, 'v2')
  assert.deepEqual(await contents(s, (await grant(s, c)).ticket), latest)
  assert.equal((await readItem()).sold, 3)
  assert.equal((await readItem()).stock, null)
  assert.equal((await s.dash()).stats.delivered, 3)
  assert.equal((await s.admin('reports')).totals.manualPending, 0)
  const csv = await (await s.request('/api/admin/reports/orders.csv', undefined, 'admin')).text()
  assert.equal(csv.split('文件下载').length - 1, 3)
  assert.doesNotMatch(csv, /作品\.zip|private user guide|f_[a-f0-9]{32}/)
  s.sim.step(600_000)
  await error(flight(s, pass.ticket), 410, 'download_expired')
  s.sim.step(o1.accessUntil - s.sim.clock() - 7)
  const last = await grant(s, a)
  assert.equal(last.expiresAt, o1.accessUntil)
  s.sim.step(7)
  await error(flight(s, last.ticket), 410, 'download_expired')
  await error(s.request('/api/order/download', {}, a), 404, 'not_found')
  await s.login()
  await s.admin('files/' + fileId + '/remove', {})
  await error(s.request('/api/admin/files/' + replacement + '/remove', {}, 'admin'), 409, 'file_in_use')
  assert.deepEqual(await all(s.env.DB, 'PRAGMA foreign_key_check'), [])
})

test('paid reading handles full-length multilingual text, separates private data and pins revisions', async (t) => {
  const s = await store(t)
  const content = '中'.repeat(19983) + '\nPrivate material'
  assert.equal(content.length, 20000)
  const post = item('content', { content, instructions: 'Read after purchase' })
  const { id } = await s.open(merchant({ firstProduct: post }))
  assert.equal((await s.admin('products/' + id + '/instructions')).content, content)
  const clean = (payload) => assert.doesNotMatch(JSON.stringify(payload), /Private material|Read after purchase|txt_[a-f0-9]{32}/)
  clean(await s.data('/api/shop'))
  clean(await s.dash())
  clean(await (await s.request('/p/' + id)).text())
  const k = proof()
  const pending = await s.order(k, purchase(id))
  clean(pending)
  await s.admin('product', { ...post, id, content: 'Second edition' })
  const delivered = await paid(s, k, pending)
  assert.equal(delivered.delivery, content)
  clean(await s.details(pending.id))
  clean(await s.admin('reports'))
  clean(await all(s.env.DB, 'SELECT sealed FROM digital_texts'))
  await error(s.request('/api/order/download', {}, k), 404, 'not_found')
  const v2 = proof()
  const nextOrder = await s.order(v2, purchase(id))
  assert.equal((await paid(s, v2, nextOrder)).delivery, 'Second edition')
  await s.admin('product', { ...post, id, active: false, content: 'Third edition' })
  assert.equal((await s.lookup(k)).delivery, content)
  assert.equal((await s.lookup(v2)).delivery, 'Second edition')
  s.sim.step(WEEK)
  await error(s.request('/api/order', undefined, k), 404, 'not_found')
})

test('invalid combinations cannot open a digital listing or attach wholesale stock', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const save = (p) => s.request('/api/admin/product', p, 'admin')
  for (const p of [
    item('file'), item('file', { fileId: 'wrong' }), item('api', { capacity: 1 }),
    item('content', { content: 'x', codes: ['code'] }), item('content', { content: 'x', wholesale: '1' }),
    item('content', { content: 'x', maxQuantity: 2 }), item('content', { content: 'x', prompt: 'User ID' }),
    item('content', { content: 'x', apiSku: 'x' }), item('auto', { fileId: 'wrong' }),
    item('manual', { content: 'x' }), item('api', { content: 'x' }),
  ]) await error(save(p), 400, 'invalid_digital')
  for (const content of ['', ' ', undefined, '中'.repeat(20001)])
    await error(save(item('content', { content })), 400, 'invalid_content')
  await error(save(item('file', { fileId: id('f_') })), 409, 'file_unavailable')
  await error(save(addApi()), 409, 'api_not_configured')
  await error(save(addApi({ apiSku: '../access' })), 400, 'invalid_api_sku')
  assert.equal((await s.dash()).products.length, 0)
  const { id: pid } = await s.admin('product', item('content', { content: 'Hello' }))
  await error(save({ ...addApi(), id: pid }), 400, 'bad_request')
  await error(s.request('/api/quote', purchase(pid, { quantity: 2 })), 409, 'quantity_limit')
  await error(s.request('/api/admin/stock', { id: pid, codes: ['anything'] }, 'admin'), 400, 'bad_request')
  await error(s.request('/api/admin/tiers', { productId: pid, tiers: [{ quantity: 2, price: '1' }] }, 'admin'),
    404, 'not_found')
})

test('an ambiguous callback is retried with the same order and captured answers, separately from manual service', async (t) => {
  const calls = []
  const entitlement = new Map()
  const s = await store(t, {
    env: apiConfig(),
    options: { fulfillmentFetch: async (_, { body, headers }) => {
      const order = JSON.parse(body)
      const { orderId } = order
      calls.push([new Headers(headers).get('idempotency-key'), order])
      if (!entitlement.has(orderId)) {
        entitlement.set(orderId, 'Your one subscription')
        throw new Error('response lost')
      }
      return Response.json({ orderId, content: entitlement.get(orderId) })
    } },
  })
  const fields = [{ type: 'text', label: 'Workspace', required: true }]
  const { id } = await s.open(merchant({ firstProduct: addApi({ fields }) }))
  const [product] = (await s.dash()).products
  const k = proof()
  const pending = await s.order(k, purchase(id, { answers: ['Design-team'], version: product.version }))
  await s.admin('product', addApi({ id, apiSku: 'New', fields: [{ ...fields[0], label: 'New name' }] }))
  assert.equal(calls.length, 0)
  const result = await paid(s, k, pending)
  assert.equal(result.state, 'paid')
  assert.equal(result.apiStatus, 'retrying')
  assert.equal(result.delivery, undefined)
  assert.equal(result.apiIssue, undefined)
  assert.equal(result.apiSku, undefined)
  const info = await s.details(pending.id)
  assert.equal(info.apiSku, 'Pro:1')
  assert.equal(info.apiAttempts, 1)
  assert.equal(info.canDeliver, false)
  assert.deepEqual(calls[0], [pending.id, {
    orderId: pending.id, sku: 'Pro:1', quantity: 1, amount: '5.25', currency: 'USDT',
    chainId: 56, answers: [{ label: 'Workspace', value: 'Design-team' }],
  }])
  const path = '/api/admin/orders/' + pending.id
  await error(s.request(path + '/deliver', { key: s.key, content: 'replacement' }, 'admin'), 409, 'conflict')
  await error(s.request(path + '/retry-api', { key: s.key }, 'admin'), 409, 'conflict')
  assert.deepEqual((await s.admin('orders?filter=manual')).orders, [])
  assert.equal((await s.admin('orders?filter=api')).orders[0].apiStatus, 'retrying')
  const { stats } = await s.dash()
  assert.deepEqual([stats.manual, stats.api, stats.delivered, stats.sales], [0, 1, 0, '5.25'])
  const report = await s.admin('reports?status=api')
  assert.equal(report.totals.manualPending, 0)
  assert.equal(report.totals.apiPending, 1)
  assert.equal(report.orders[0].fulfillment, 'api')
  const csv = await (await s.request('/api/admin/reports/orders.csv', undefined, 'admin')).text()
  assert.match(csv, /接口交付.*接口待处理/)
  assert.doesNotMatch(csv, /Design-team|Workspace|Your one subscription|Pro:1/)
  await Promise.all([s.refresh(k), s.refresh(k), s.tick()])
  assert.equal(calls.length, 1)
  s.sim.step(60_001)
  await Promise.all([s.tick(), s.tick()])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], calls[1])
  assert.equal(entitlement.size, 1)
  assert.equal((await s.lookup(k)).delivery, 'Your one subscription')
  const after = (await s.dash()).stats
  assert.deepEqual([after.manual, after.api, after.delivered, after.sales], [0, 0, 1, '5.25'])
})

test('changing a fulfillment endpoint pauses sales without redirecting old orders to the replacement', async (t) => {
  const env = apiConfig()
  const seen = []
  const s = await store(t, { env, options: {
    fulfillmentFetch: async (url, { body }) => {
      const { orderId } = JSON.parse(body)
      seen.push([url, orderId])
      return Response.json({ orderId, content: 'Issued' })
    },
  } })
  const { id } = await s.open(merchant({ firstProduct: addApi() }))
  const k = proof()
  const order = await s.order(k, purchase(id))
  s.env.SHOP_FULFILLMENT_URL = 'https://store.example.com/new-service'
  assert.equal((await s.data('/api/shop')).products[0].stock, 0)
  await error(s.request('/api/orders', purchase(id), proof()), 409, 'api_unavailable')
  await error(s.request('/api/quote', purchase(id)), 409, 'api_unavailable')
  assert.equal((await paid(s, k, order)).apiStatus, 'attention')
  assert.equal((await s.details(order.id)).apiIssue, 'configuration')
  const route = 'orders/' + order.id + '/retry-api'
  await error(s.request('/api/admin/' + route, { key: 'wrong' }, 'admin'), 403, 'invalid_key')
  await error(s.request('/api/admin/' + route, { key: s.key }, 'admin'), 409, 'api_unavailable')
  await s.admin('product', addApi({ id, active: false }))
  const [product] = (await s.dash()).products
  assert.equal(product.apiAvailable, false)
  const items = [{ id, version: product.version }]
  await error(s.request('/api/admin/products/bulk', { action: 'publish', items }, 'admin'), 409, 'conflict')
  await s.admin('product', addApi({ id, active: true }))
  assert.equal((await s.dash()).products[0].apiAvailable, true)
  assert.equal(seen.length, 0)
  const customer = proof()
  const fresh = await s.order(customer, purchase(id))
  assert.equal((await paid(s, customer, fresh)).delivery, 'Issued')
  assert.deepEqual(seen, [[s.env.SHOP_FULFILLMENT_URL, fresh.id]])
  s.env.SHOP_FULFILLMENT_URL = env.SHOP_FULFILLMENT_URL
  const response = await s.admin(route, { key: s.key })
  assert.equal(response.ok, true)
  assert.equal(response.apiStatus, 'delivered')
  assert.equal((await s.lookup(k)).delivery, 'Issued')
  assert.deepEqual(seen[1], [env.SHOP_FULFILLMENT_URL, order.id])
  await error(s.request('/api/admin/' + route, { key: s.key }, 'admin'), 409, 'conflict')
  assert.equal(seen.length, 2)
})

for (const version of [2, 3, 4]) {
  test('existing v' + version + ' shop installs the delivery extension in place and keeps the payment schema', async (t) => {
    const net = version === 4 ? network(t, 'hosted') : null
    const s = await store(t, net ? {
      options: { payments: undefined, clock: net.now, payment: { fetch: net.fetch, now: net.now } },
    } : {})
    const db = s.env.DB
    const fingerprint = await tag({ env: s.env }, 'schema', 'v1')
    const schema = (version === 2 ? v2 : v3).filter((q) => !digitalSchema.includes(q))
    const now = net ? net.now() : s.sim.clock()
    await db.batch([
      ...schema.map((q) => sql(db, q)),
      sql(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,?,?)', Math.min(version, 3), fingerprint),
      sql(db, "INSERT INTO shop(id,name,headline,notice,support,open,payment_mode,treasury,created,updated) VALUES(1,'Bookshop','','','',1,'hosted',?,?,?)", treasury, now, now),
    ])
    const enabled = [defaultMarket.id, marketCatalog.find((m) => m.chainId === 8453).id]
    if (version === 4) await enableMarkets(db, fingerprint, merchant({ paymentMode: 'hosted' }), JSON.stringify(enabled))
    assert.equal(await one(db, "SELECT 1 FROM sqlite_master WHERE name='digital_schema'"), null)
    const publicShop = await s.data('/api/shop')
    assert.equal(publicShop.shop.name, 'Bookshop')
    if (version === 4) assert.deepEqual(publicShop.shop.markets.map((item) => item.id), enabled)
    await s.login()
    assert.equal((await one(db, 'SELECT version FROM app_meta')).version, version)
    assert.equal((await one(db, 'SELECT version FROM digital_schema')).version, 1)
    assert.equal((await s.dash()).retailMinimum, version === 2 ? '1' : '0.1')
    const { id } = await s.admin('product', item('content', { content: 'First chapter' }))
    const key = proof()
    const order = await s.order(key, purchase(id, net ? { marketId: enabled[1], expectedAmount: '5.25' } : {}))
    assert.equal(order.state, 'pending')
    if (version === 2) await s.admin('retail/minimum', { minimum: '0.1', key: s.key })
    if (net) {
      net.fund(base, order.address, 20, 5250000n)
      net.at(1200)
      const row = await s.refresh(key)
      assert.equal(row.market.symbol, 'USDC')
      assert.equal(row.delivery, 'First chapter')
    } else assert.equal((await paid(s, key, order)).delivery, 'First chapter')
    assert.deepEqual(await all(db, 'PRAGMA foreign_key_check'), [])
  })
}
