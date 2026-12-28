import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { id } from '../src/basic.js'
import { client, error, local, treasury } from './shop-fixture.js'
import { fakeTelegram, linkBot } from './telegram-fixture.js'

const root = resolve(import.meta.dirname, '..')
const config = JSON.parse(readFileSync(join(root, 'wrangler.jsonc')))
const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')
const out = mkdtempSync(join(tmpdir(), 'quick-store-'))
execFileSync(
  process.execPath,
  [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', out],
  {
    cwd: root,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)
const script = readFileSync(join(out, 'worker.js'), 'utf8')
assert.deepEqual(config.migrations, [
  { tag: 'v1', new_sqlite_classes: ['ShopVault', 'ShopStore'] },
  { tag: 'v2', new_sqlite_classes: ['SweepExecutor'] },
])
assert.deepEqual(config.durable_objects.bindings, [
  { name: 'SHOP_VAULT', class_name: 'ShopVault' },
  { name: 'SHOP_STORE', class_name: 'ShopStore' },
  { name: 'SWEEP_ENGINE', class_name: 'SweepExecutor' },
])
assert(!config.d1_databases && !config.triggers)
const objects = Object.fromEntries(
  config.durable_objects.bindings.map(({ name, class_name }) => [
    name,
    { className: class_name, useSQLite: true },
  ]),
)
const tg = fakeTelegram()
const real = { TELEGRAM_BOT_TOKEN: tg.token, SHOP_TREASURY: treasury }
const other = { TELEGRAM_BOT_TOKEN: 'demo', SHOP_TREASURY: 'demo' }
function options(bindings, outboundService) {
  return convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: 0,
    telemetry: { enabled: false },
    unsafeInspectDurableObjects: true,
    workers: [
      {
        name: config.name,
        script,
        modules: true,
        compatibilityDate: config.compatibility_date,
        compatibilityFlags: config.compatibility_flags,
        durableObjects: objects,
        bindings,
        outboundService,
      },
    ],
  })
}

async function testStore(fields, verify) {
  const requests = []
  const outbound = async (request) => {
    requests.push(new URL(request.url).hostname)
    if (fields === real && new URL(request.url).hostname === 'api.telegram.org') return tg.fetch(request)
    return new Response(null, { status: 503 })
  }
  const mf = new Miniflare(options(fields, outbound))
  try {
    await mf.ready
    const send = async (req) =>
      mf.dispatchFetch(req.url, {
        method: req.method,
        headers: Object.fromEntries(req.headers),
        body: req.body ? await req.arrayBuffer() : undefined,
      })
    const api = await client(send, { SHOP_KEY: 'shop_' + id() + id() })
    const db = () => mf.unsafeGetDurableObjectStorage(config.name, 'ShopStore', { name: 'store' })
    const read = async (sql) => (await db()).exec(sql)
    const change = async (bindings) => mf.setOptions(options(bindings, outbound))
    await verify({ ...api, requests, send, read, change })
  } finally {
    await mf.dispose()
  }
}

async function unlisted(api) {
  for (const path of ['/', '/sitemap.xml', '/llms.txt']) {
    const res = await api.request(path)
    assert.equal(res.status, path === '/llms.txt' ? 404 : 200)
    assert.match(res.headers.get('x-robots-tag'), /noindex/)
    assert.doesNotMatch(await res.text(), /<loc>|rel="canonical"|USDT 结账/)
  }
}

async function claim(api) {
  await unlisted(api)
  assert.deepEqual(await api.admin('activation'), { stage: 'claim' })
  const [{ activation_code: code }] = await api.read('SELECT activation_code FROM shop_activation WHERE id=1')
  assert.match(code, /^claim_[0-9a-f]{64}$/)
  const { key } = await api.admin('activate', { code })
  assert.match(key, /^admin_[0-9a-f]{64}$/)
  await error(api.request('/api/admin/activate', { code }), 403, 'invalid_activation')
  await api.admin('login', { key })
  return key
}

await testStore(real, async (api) => {
  const results = await Promise.all(Array.from({ length: 6 }, () => api.request('/api/shop')))
  for (const response of results) {
    assert.equal(response.status, 200)
    const summary = await response.json()
    assert.equal(summary.shop.name, 'CloudShop')
    assert.equal(summary.shop.open, false)
    assert(!('treasury' in summary.shop))
    assert.deepEqual(summary.products, [])
  }
  const html = await (await api.request('/admin')).text()
  assert.match(html, /data-quick="1"/)
  assert.doesNotMatch(html, /data-demo|claim_[a-f0-9]{64}|admin_[a-f0-9]{64}/)
  assert(!html.includes(tg.token))
  await error(api.request('/api/admin/dashboard'), 401, 'unauthorized')
  assert.equal((await api.request('/key')).status, 404)
  const key = await claim(api)
  assert.deepEqual(api.requests, [])
  assert.equal((await api.dash()).shop.paymentMode, null)
  await error(api.request('/api/admin/product', local(), 'admin'), 409, 'payment_mode_required')
  await api.admin('payment-mode', { paymentMode: 'hosted' })
  const { shop } = await api.dash()
  assert.equal(shop.open, true)
  assert.equal(shop.treasury, treasury)
  assert.equal(shop.paymentMode, 'hosted')
  if (process.env.CLOUD_SHOP_TEST_ALARM === '1') {
    const start = Date.now()
    let completed
    do {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      completed = (await api.read('SELECT completed FROM schedule_run WHERE id=1'))[0]?.completed
    } while (!completed && Date.now() - start < 85_000)
    assert(completed > 0, 'ShopStore did not run its first Alarm')
    console.log('PASS automatic Alarm in workerd with no browser polling')
  }
  assert.equal((await linkBot(api, tg)).menuReady, true)
  const product = await api.admin('product', local())
  assert.equal(product.added, 1)
  for (const item of ['/sitemap.xml', '/llms.txt', '/p/' + product.id]) {
    const page = await api.request(item)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('x-robots-tag'), null)
    const text = await page.text()
    assert(text.includes('/p/' + product.id))
    assert(!text.includes(local().codes[0]) && !text.includes(key))
  }
  await api.admin('logout', {})
  await api.change({
    ...real,
    TELEGRAM_BOT_TOKEN: fakeTelegram().token,
    SHOP_TREASURY: '0x' + 'd'.repeat(40),
  })
  assert.deepEqual(await api.admin('activation'), { stage: 'active' })
  await api.admin('login', { key })
  const dashboard = await api.dash()
  assert.equal(dashboard.shop.treasury, treasury)
  assert.equal(dashboard.products[0].stock, 1)
  assert.equal((await api.admin('stock', { id: product.id, codes: local().codes })).added, 0)
  const [reset] = await api.read(
    "UPDATE shop_activation SET activation_code='claim_'||lower(hex(randomblob(32))) WHERE id=1 RETURNING activation_code",
  )
  assert.equal((await api.admin('activate', { code: reset.activation_code })).key, key)
  assert(api.requests.every((h) => h === 'api.telegram.org'))
  console.log(
    'PASS public Wrangler bundle · two fields, concurrent setup, Data Studio claim, bot, inventory and redeploy',
  )
})

for (const fields of [{ SHOP_TREASURY: treasury }, { SHOP_TREASURY: treasury, TELEGRAM_BOT_TOKEN: 'skip' }]) {
  await testStore(fields, async (api) => {
    const page = await (await api.request('/')).text()
    assert.match(page, /data-quick="1"/)
    assert.doesNotMatch(page, /data-demo|admin_[0-9a-f]{64}|claim_[0-9a-f]{64}/)
    const key = await claim(api)
    assert.equal((await api.dash()).shop.treasury, treasury)
    await api.admin('payment-mode', { paymentMode: 'direct' })
    const first = await api.admin('product', local({ active: false }))
    assert.equal(first.added, 1)
    await error(api.request('/api/admin/telegram/connect', {}, 'admin'), 409, 'telegram_missing')
    assert.deepEqual(api.requests, [])
    await api.change(real)
    await api.admin('login', { key })
    const updated = await api.dash()
    assert.equal(updated.shop.treasury, treasury)
    assert.equal(updated.shop.paymentMode, 'direct')
    assert.equal(updated.products.find(({ id }) => id === first.id).stock, 1)
    assert.equal((await api.admin('telegram')).telegram.configured, true)
    assert.deepEqual(api.requests, [])
  })
}
console.log('PASS address-only store · optional bot, same keys after adding a token, no network')

await testStore({ SHOP_TREASURY: treasury }, async (api) => {
  const key = await claim(api)
  const choice = { paymentMode: 'delegated' }
  await error(api.request('/api/admin/payment-mode', choice, 'admin'), 409, 'rpc_required')
  await api.change({ SHOP_TREASURY: treasury, SHOP_RPC_URL: 'https://node.example.org/rpc' })
  await api.admin('login', { key })
  const dashboard = await api.dash()
  assert.equal(dashboard.shop.open, false)
  assert.equal(dashboard.shop.paymentMode, null)
  assert.equal(dashboard.rpcConfigured, true)
  const replies = await Promise.all(Array.from({ length: 3 }, () =>
    api.request('/api/admin/payment-mode', choice, 'admin')))
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409, 409])
  assert.equal((await api.dash()).shop.paymentMode, 'delegated')
  assert.equal((await api.data('/api/shop')).shop.open, true)
  assert.deepEqual(api.requests, [])
  console.log('PASS delegated choice · pending through RPC configuration and login, exactly one concurrent winner')
})

await testStore(other, async (api) => {
  assert.match(await (await api.request('/admin')).text(), /data-demo="1"/)
  assert.match(await (await api.request('/')).text(), /data-demo="1"/)
  await claim(api)
  assert.equal((await api.dash()).shop.open, false)
  await error(api.request('/api/admin/product', local(), 'admin'), 403, 'demo_only')
  await error(api.request('/api/orders', {}), 403, 'demo_only')
  assert.deepEqual(api.requests, [])
  console.log('PASS read-only preview · isolated store, no payments, no stock, no network')
})
await testStore({ ...real, SHOP_TREASURY: 'invalid' }, async (api) => {
  await error(api.request('/api/admin/activation'), 400, 'invalid_address')
  assert.match(await (await api.request('/admin')).text(), /data-quick="1"/)
  await api.change({ ...real, TELEGRAM_BOT_TOKEN: 'invalid' })
  await error(api.request('/api/admin/activation'), 422, 'telegram_token')
  await api.change(real)
  assert.deepEqual(await api.admin('activation'), { stage: 'claim' })
  assert.deepEqual(api.requests, [])
  console.log('PASS first-run settings validation and recovery')
})
