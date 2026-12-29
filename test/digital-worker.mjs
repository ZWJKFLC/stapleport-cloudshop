import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { id } from '../src/basic.js'
import { bscTether, network } from './multichain-fixture.js'
import { client, error, merchant, proof, purchase, raw, treasury } from './shop-fixture.js'

const root = resolve(import.meta.dirname, '..')
const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')
const endpoint = 'https://fulfill.example.com/v1/issue'
const apiResult = '已开通 · 兑换凭证 📚'
const content = '付费章节第一版\n只对完成付款的读者开放。'
const name = '课程附件 01.zip'
const sku = 'book:worker'
const answer = '中文读者'

async function runtime(t, quick) {
  const config = JSON.parse(readFileSync(resolve(root, quick ? 'wrangler.jsonc' : 'wrangler.d1.jsonc')))
  const source = buildSync({
    entryPoints: [resolve(root, config.main)], bundle: true, write: false, format: 'esm',
    target: 'es2022', external: ['cloudflare:workers'], define: { 'Date.now': 'fixtureNow' },
  }).outputFiles[0].text
  const net = network(t, 'hosted')
  const start = Math.max(0, Math.ceil((Date.now() - net.now()) / 1000)) + 600
  const shopKey = { SHOP_KEY: 'shop_' + id() + id() }
  const bindings = {
    ...(quick ? { SHOP_TREASURY: treasury } : shopKey),
    SHOP_FULFILLMENT_URL: endpoint, SHOP_FULFILLMENT_SECRET: id() + id(),
  }
  const storage = quick ? {
    durableObjects: Object.fromEntries(config.durable_objects.bindings.map(({ name, class_name }) =>
      [name, { className: class_name, useSQLite: true }])),
  } : { d1Databases: { DB: 'd1-' + id() } }
  const calls = []
  const unexpected = []
  let rejectOnce
  async function outboundService(request) {
    try {
      const url = new URL(request.url)
      const body = await request.text()
      if (url.href === endpoint) {
        const { headers } = request
        const orderId = headers.get('idempotency-key')
        const stamp = headers.get('x-cloudshop-timestamp')
        const signature = createHmac('sha256', bindings.SHOP_FULFILLMENT_SECRET)
          .update(stamp + '.' + orderId + '.' + body).digest('hex')
        assert.equal(request.method, 'POST')
        assert.equal(stamp, String(Math.floor(net.now() / 1000)))
        assert.equal(headers.get('x-cloudshop-signature'), 'v1=' + signature)
        assert.equal(headers.has('cookie') || headers.has('authorization'), false)
        const payload = JSON.parse(body)
        assert.equal(payload.orderId, orderId)
        calls.push(payload)
        if (orderId === rejectOnce) {
          rejectOnce = null
          return new Response(null, { status: 422 })
        }
        return Response.json({ orderId, content: apiResult })
      }
      const destination = url.href === 'https://bsc-dataseed.bnbchain.org/' ? 'https://rpc-56.invalid/'
        : url.origin === 'https://api.stapleport.com' && url.pathname.startsWith('/v1/orders')
          ? 'https://collect.invalid' + url.pathname + url.search : null
      assert.ok(destination, 'unexpected service ' + url.origin)
      return await net.fetch(destination, { method: request.method, body, credentials: 'omit', redirect: 'manual' })
    } catch (err) {
      unexpected.push(err)
      return new Response(null, { status: 503 })
    }
  }
  function options(seconds) {
    net.at(start + seconds)
    return convertV4MiniflareOptions({
      host: '127.0.0.1', port: 0, telemetry: { enabled: false }, unsafeInspectDurableObjects: quick,
      workers: [{
        name: config.name, modules: true, script: 'const fixtureNow = () => ' + net.now() + ';\n' + source,
        compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
        ...storage, bindings, outboundService,
      }],
    })
  }
  const mf = new Miniflare(options(0))
  t.after(async () => {
    await mf.dispose()
    assert.deepEqual(unexpected, [])
  })
  const query = async (sql) => {
    if (!quick) return (await (await mf.getD1Database('DB')).prepare(sql).all()).results
    const store = await mf.unsafeGetDurableObjectStorage(config.name, 'ShopStore', { name: 'store' })
    return store.exec(sql)
  }
  const send = async (req) => mf.dispatchFetch(req.url, {
    method: req.method, headers: Object.fromEntries(req.headers), redirect: 'manual',
    body: req.body ? await req.arrayBuffer() : undefined,
  })
  const shop = await client(send, shopKey)
  await error(shop.request('/api/admin/files'), 401, 'unauthorized')
  if (quick) {
    assert.deepEqual(await shop.admin('activation'), { stage: 'claim' })
    const [{ activation_code: code }] = await query('SELECT activation_code FROM shop_activation WHERE id=1')
    shop.key = (await shop.admin('activate', { code })).key
  }
  await shop.admin('login', { key: shop.key })
  if (quick && (await shop.dash()).shop?.paymentMode === null)
    await shop.admin('payment-mode', { paymentMode: 'hosted' })
  await shop.admin('shop', merchant())
  assert.equal((await shop.dash()).deliveryApiReady, true)
  return {
    ...shop, query, send, calls, now: net.now,
    rejectNextCallback(orderId) { rejectOnce = orderId },
    reload: (seconds) => mf.setOptions(options(seconds)),
    pay: (order, seconds, amount = order.amount) => net.fund(bscTether, order.address, start + seconds, BigInt(raw(amount))),
  }
}

async function upload(shop) {
  const { partSize, files } = await shop.admin('files')
  assert.deepEqual(files, [])
  const bytes = randomBytes(partSize * 2 + 17)
  const file = await shop.admin('files', { name, size: bytes.length })
  assert.equal(file.parts, 3)
  assert.equal(file.partSize, partSize)
  const path = '/api/admin/files/' + file.id + '/'
  async function put(part) {
    const result = await shop.send(new Request(shop.origin + path + part, {
      method: 'POST',
      headers: { origin: shop.origin, cookie: shop.cookie(), 'content-type': 'application/octet-stream' },
      body: bytes.subarray(part * partSize, (part + 1) * partSize),
    }))
    assert.equal(result.status, 200, 'upload part ' + part)
    assert.deepEqual(await result.json(), { ok: true })
  }
  await put(2)
  await error(shop.request(path + 'finish', {}, 'admin'), 409, 'file_incomplete')
  await put(0)
  await put(0)
  await put(1)
  const ready = await shop.data(path + 'finish', {}, 'admin')
  assert.deepEqual(ready, { ok: true, id: file.id, name, size: bytes.length, ready: true })
  assert.equal((await shop.admin('files')).usedBytes, bytes.length)
  return { ...file, bytes }
}

async function download(shop, buyer, file) {
  const grant = await shop.data('/api/order/download', {}, buyer)
  const { ticket } = grant
  assert.deepEqual(grant, {
    ticket, name, size: file.bytes.length, partSize: file.partSize, parts: file.parts, expiresAt: shop.now() + 600_000,
  })
  assert.deepEqual(await shop.data('/api/download', { ticket }), grant)
  const chunks = []
  for (let part = 0; part < grant.parts; part++) {
    const result = await shop.request('/api/download', { ticket, part })
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('content-type'), 'application/octet-stream')
    assert.equal(result.headers.get('cache-control'), 'private, no-store')
    const data = Buffer.from(await result.arrayBuffer())
    assert.equal(Number(result.headers.get('content-length')), data.length)
    chunks.push(data)
  }
  assert.ok(Buffer.concat(chunks).equals(file.bytes), 'all downloaded bytes must match the original')
  return ticket
}

async function invoice(shop, product, extra) {
  const { id } = await shop.admin('product', product)
  const buyer = proof()
  const body = purchase(id, extra)
  const order = await shop.order(buyer, body)
  assert.equal(order.fulfillment, product.fulfillment)
  assert.equal(order.state, 'pending')
  assert.equal(order.delivery, undefined)
  assert.equal(order.file, undefined)
  await error(shop.request('/api/order/download', {}, buyer), 404, 'not_found')
  return { buyer, body, order }
}

async function retryDelivery(shop, buyer, order) {
  shop.rejectNextCallback(order.id)
  const paid = await shop.refresh(buyer)
  assert.equal(paid.state, 'paid')
  assert.equal(paid.apiStatus, 'attention')
  assert.equal(paid.delivery, undefined)
  const path = 'orders/' + order.id + '/retry-api'
  const result = await shop.admin(path, { key: shop.key })
  assert.equal(result.apiStatus, 'delivered')
  assert.equal(result.apiAttempts, 2)
  await error(shop.request('/api/admin/' + path, { key: shop.key }, 'admin'), 409, 'conflict')
  const delivered = await shop.lookup(buyer)
  assert.equal(delivered.state, 'delivered')
  assert.equal(delivered.delivery, apiResult)
  assert.equal(shop.calls.length, 3)
  assert.equal(shop.calls[1].orderId, order.id)
  assert.deepEqual(shop.calls[1], shop.calls[2])
  const { stats } = await shop.dash()
  assert.deepEqual([stats.pending, stats.delivered, stats.sales], [0, 4, '21'])
}

async function checkout(shop) {
  const file = await upload(shop)
  const fileId = file.id
  const paidText = { name: '付费阅读', price: '5.25', fulfillment: 'content', content, fileId }
  const attachment = await invoice(shop, { name: '下载资料', price: '5.25', fulfillment: 'file', fileId })
  const article = await invoice(shop, paidText)
  const api = await invoice(shop, {
    name: '开通服务', price: '5.25', fulfillment: 'api', apiSku: sku, prompt: '用户名',
  }, { answer })
  const catalog = await shop.data('/api/shop')
  assert.deepEqual(catalog.products.map((p) => p.fulfillment).sort(), ['api', 'content', 'file'])
  const pages = [JSON.stringify(catalog)]
  for (const product of catalog.products) {
    const page = await shop.request('/p/' + product.id)
    assert.equal(page.status, 200)
    pages.push(await page.text())
  }
  for (const value of [file.id, name, content.split('\n')[0], sku, endpoint, answer])
    assert.ok(pages.every((page) => !page.includes(value)), 'private delivery data must stay off the storefront')
  await shop.admin('product', { ...paidText, id: article.body.productId, content: '第二版', fileId: null })
  await error(shop.request('/api/admin/files/' + fileId + '/remove', {}, 'admin'), 409, 'file_in_use')
  assert.deepEqual(shop.calls, [])

  shop.pay(attachment.order, 5, '1')
  await shop.reload(30)
  const partial = await shop.refresh(attachment.buyer)
  assert.equal(partial.state, 'partial')
  assert.equal(partial.file, undefined)
  await error(shop.request('/api/order/download', {}, attachment.buyer), 404, 'not_found')
  shop.pay(attachment.order, 35, '4.25')
  shop.pay(article.order, 35)
  shop.pay(api.order, 35)
  await shop.reload(60)
  const delivered = await shop.refresh(attachment.buyer)
  assert.equal(delivered.state, 'delivered')
  assert.deepEqual(delivered.file, { name, size: file.bytes.length })
  const ticket = await download(shop, attachment.buyer, file)
  const reading = await shop.refresh(article.buyer)
  assert.equal(reading.state, 'delivered')
  assert.equal(reading.delivery, content)
  assert.deepEqual(reading.file, delivered.file)
  assert.notEqual(await download(shop, article.buyer, file), ticket)
  assert.deepEqual(shop.calls, [])

  const service = await shop.refresh(api.buyer)
  assert.equal(service.state, 'delivered')
  assert.equal(service.delivery, apiResult)
  assert.equal(service.apiStatus, 'delivered')
  assert.deepEqual(await shop.order(api.buyer, api.body), service)
  await error(shop.request('/api/order/download', {}, api.buyer), 404, 'not_found')
  const detail = await shop.details(api.order.id)
  assert.equal(detail.apiAttempts, 1)
  assert.equal(detail.canDeliver, false)
  assert.equal(detail.delivery, undefined)
  const { stats } = await shop.dash()
  assert.deepEqual([stats.pending, stats.delivered, stats.sales], [0, 3, '15.75'])
  const secondBuyer = proof()
  const second = await shop.order(secondBuyer, api.body)
  shop.pay(second, 65)
  await shop.reload(660)
  await error(shop.request('/api/download', { ticket, part: 0 }), 410, 'download_expired')
  assert.notEqual(await download(shop, attachment.buyer, file), ticket)
  assert.equal((await shop.lookup(article.buyer)).delivery, content)
  assert.deepEqual(await shop.refresh(api.buyer), service)
  assert.deepEqual(shop.calls, [{
    orderId: api.order.id, sku, quantity: 1, amount: '5.25', currency: 'USDT', chainId: 56, answer,
  }])
  await retryDelivery(shop, secondBuyer, second)
  assert.deepEqual(await shop.query('PRAGMA foreign_key_check'), [])
}

for (const quick of [false, true]) {
  const label = quick ? 'SQLite DO' : 'D1'
  test('workerd/' + label + ' · multipart downloads, paid text snapshots, signed API delivery and retry', async (t) => {
    await checkout(await runtime(t, quick))
  })
}
