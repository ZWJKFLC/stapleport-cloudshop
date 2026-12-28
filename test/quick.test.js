import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adminKey, id, one, run } from '../src/basic.js'
import { activate, activation, initialize, quickSettings } from '../src/quick.js'
import { handle } from '../src/index.js'
import { database } from './database.js'
import { client, error, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'
import { fakeTelegram } from './telegram-fixture.js'
import { browser, rendered } from './basket-browser-fixture.js'
import { catalog } from '../public/store/catalog.js'

function fixture(t, extra) {
  const db = database()
  t.after(() => db.close())
  const env = {
    DB: db,
    SHOP_KEY: 'shop_' + id() + id(),
    TELEGRAM_BOT_TOKEN: fakeTelegram().token,
    SHOP_TREASURY: treasury,
    ...extra,
  }
  return { env, db, quick: true }
}

test('new stores require a valid payout address, with an optional bot or two explicit demo markers', () => {
  const env = { TELEGRAM_BOT_TOKEN: fakeTelegram().token, SHOP_TREASURY: treasury }
  assert.deepEqual(quickSettings(env), { demo: false, treasury })
  assert.deepEqual(quickSettings({ SHOP_TREASURY: treasury }), { demo: false, treasury })
  assert.deepEqual(quickSettings({ SHOP_TREASURY: treasury, TELEGRAM_BOT_TOKEN: '' }), { demo: false, treasury })
  assert.deepEqual(quickSettings({ SHOP_TREASURY: 'eoa:' + treasury }), { demo: false, treasury, wallet: true })
  assert.throws(() => quickSettings({ SHOP_TREASURY: 'demo' }), { code: 'invalid_address' })
  assert.throws(() => quickSettings({ TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN }), { code: 'setup_required' })
  assert.deepEqual(quickSettings({ TELEGRAM_BOT_TOKEN: 'demo', SHOP_TREASURY: 'demo' }), { demo: true })
  for (const token of ['demo', 'wrong', '12:bad']) {
    assert.throws(() => quickSettings({ ...env, TELEGRAM_BOT_TOKEN: token }), { code: 'telegram_token' })
  }
  for (const value of ['demo', '0x' + '0'.repeat(40), '00', '0x' + '3'.repeat(64)]) {
    assert.throws(() => quickSettings({ ...env, SHOP_TREASURY: value }), { code: 'invalid_address' })
  }
  assert.throws(() => quickSettings({}), { code: 'setup_required' })
})

test('simultaneous setup seeds one closed shop awaiting an explicit payment choice and a one-time claim', async (t) => {
  const ctx = fixture(t)
  await Promise.all(Array.from({ length: 4 }, () => initialize(ctx)))
  const api = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
  assert.deepEqual(await api.admin('activation'), { stage: 'claim' })
  await error(api.request('/api/admin/dashboard'), 401, 'unauthorized')
  const { activation_code: code } = await one(ctx.db, 'SELECT * FROM shop_activation')
  assert.match(code, /^claim_[0-9a-f]{64}$/)
  const shop = await one(ctx.db, 'SELECT * FROM shop')
  assert.equal(shop.treasury, treasury)
  assert.equal(shop.payment_pending, 1)
  assert.equal(shop.open, 0)
  const publicShop = await api.data('/api/shop')
  assert.deepEqual(publicShop.products, [])
  assert.equal(publicShop.shop.open, false)
  assert.equal(publicShop.shop.paymentModeRequired, true)
  assert.equal('paymentMode' in publicShop.shop, false)
  await error(api.request('/api/orders', purchase(id('p_')), proof()), 409, 'shop_paused')
  await error(api.request('/api/admin/payment-mode', { paymentMode: 'hosted' }), 401, 'unauthorized')
  const exposed = JSON.stringify(publicShop)
  for (const value of [treasury, code, api.key, ctx.env.SHOP_KEY, ctx.env.TELEGRAM_BOT_TOKEN])
    assert(!exposed.includes(value))
  for (const bad of [treasury, api.key, ctx.env.SHOP_KEY, null, '', 'claim_' + id() + id()])
    await error(api.request('/api/admin/activate', { code: bad }), 403, 'invalid_activation')
  await error(
    api.request('/api/admin/activate', { code }, null, { origin: 'https://other.example' }),
    403,
    'forbidden',
  )
  await error(api.request('/api/admin/activate?leak=1', { code }), 400, 'bad_request')
  const races = await Promise.all([
    api.request('/api/admin/activate', { code }),
    api.request('/api/admin/activate', { code }),
  ])
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 403])
  const success = races.find((r) => r.ok)
  assert.equal(success.headers.has('set-cookie'), false)
  assert.match(success.headers.get('cache-control'), /no-store/)
  assert.deepEqual(await success.json(), { ok: true, key: api.key })
  await initialize(ctx)
  assert.equal((await one(ctx.db, 'SELECT * FROM shop_activation')).activation_code, null)
  await error(api.request('/api/admin/activate', { code }), 403, 'invalid_activation')
  assert.deepEqual(await api.admin('activation'), { stage: 'active' })
  await api.login()
  assert.equal((await api.dash()).shop.treasury, treasury)
  assert.equal((await api.dash()).shop.paymentMode, null)
  await api.admin('logout', {})
  await initialize(ctx)
  await api.login()
  assert.equal((await api.dash()).shop.paymentMode, null)
  for (const [path, data] of [['shop', merchant()], ['product', local()], ['telegram'], ['sweep']]) {
    await error(api.request('/api/admin/' + path, data, 'admin'), 409, 'payment_mode_required')
  }
  for (const data of [{}, { paymentMode: null }, { paymentMode: 'DIRECT' }, { paymentMode: 'direct', open: true }]) {
    await error(api.request('/api/admin/payment-mode', data, 'admin'), 400, 'bad_request')
  }
  await error(api.request('/api/admin/payment-mode', { paymentMode: 'delegated' }, 'admin'), 409, 'rpc_required')
  assert.equal((await api.dash()).shop.open, false)
  const choices = ['hosted', 'direct']
  const replies = await Promise.all(choices.map((paymentMode) =>
    api.request('/api/admin/payment-mode', { paymentMode }, 'admin')))
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409])
  const winner = choices[replies.findIndex((r) => r.ok)]
  assert.equal((await api.dash()).shop.paymentMode, winner)
  assert.equal((await api.dash()).shop.open, true)
  assert.equal('paymentModeRequired' in (await api.data('/api/shop')).shop, false)
  await api.admin('shop', merchant({ open: false, paymentMode: undefined }))
  await error(api.request('/api/admin/payment-mode', { paymentMode: 'hosted' }, 'admin'), 409, 'conflict')
  assert.equal((await api.dash()).shop.open, false)
  assert.equal((await api.dash()).shop.paymentMode, winner)
})

for (const paymentMode of ['direct', 'delegated', 'hosted']) {
  test('the first shop choice persists across reloads and login for ' + paymentMode, async (t) => {
    const ctx = fixture(t, { SHOP_RPC_URL: 'https://node.example.org/rpc' })
    await initialize(ctx)
    const api = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
    await api.login()
    await error(api.request('/api/admin/payment-mode', { paymentMode }, 'admin'), 409, 'conflict')
    const { activation_code: code } = await one(ctx.db, 'SELECT activation_code FROM shop_activation')
    await activate(ctx, { code })
    assert.deepEqual(await api.admin('payment-mode', { paymentMode }), { ok: true })
    await api.admin('logout', {})
    await initialize(ctx)
    await api.login()
    const { shop } = await api.dash()
    assert.equal(shop.paymentMode, paymentMode)
    assert.equal(shop.open, true)
    await error(api.request('/api/admin/payment-mode', { paymentMode }, 'admin'), 409, 'conflict')
  })
}

test('manual setup requires an explicit choice, existing settings and older quick shops keep their mode', async (t) => {
  const first = await store(t)
  await first.login()
  for (const setup of [true, false, undefined]) {
    for (const paymentMode of [undefined, null, '', 'other']) {
      await error(first.request('/api/admin/shop', merchant({ setup, paymentMode }), 'admin'), 400, 'bad_request')
      assert.equal((await first.dash()).shop, null)
    }
  }
  await first.admin('shop', merchant({ setup: true, paymentMode: 'direct' }))
  await error(first.request('/api/admin/shop', merchant({ setup: true, paymentMode: 'hosted' }), 'admin'), 409, 'conflict')
  await first.admin('shop', merchant({ name: '更名', open: false, paymentMode: undefined }))
  assert.equal((await first.dash()).shop.paymentMode, 'direct')
  assert.equal((await first.dash()).shop.name, '更名')
  assert.equal((await first.dash()).shop.open, false)
  const ctx = fixture(t)
  const old = await client((req) => handle(req, ctx.env), ctx.env)
  await old.open(merchant({ open: false }))
  assert.equal((await old.dash()).shop.paymentMode, 'hosted')
  await run(ctx.db, 'CREATE TABLE shop_activation (id INTEGER PRIMARY KEY, activation_code TEXT, demo INTEGER NOT NULL)')
  await run(ctx.db, 'INSERT INTO shop_activation VALUES (1,NULL,0)')
  await initialize(ctx)
  const api = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
  await api.login()
  assert.equal((await api.dash()).shop.paymentMode, 'hosted')
  assert.equal((await api.dash()).shop.open, false)
  await error(api.request('/api/admin/payment-mode', { paymentMode: 'direct' }, 'admin'), 409, 'conflict')
  assert.ok((await api.admin('product', local())).id)
})

test('only the quick admin page offers a retry before its modules load', async () => {
  const request = (path, quick) => handle(new Request('https://store.example' + path), {}, { quick })
  for (const path of ['/admin', '/admin/']) {
    const res = await request(path, true)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('cache-control'), /no-store/)
    const html = await res.text()
    const app = html.match(/<div id="app" data-quick="1">(.*?)<\/div>/s)?.[1] || ''
    assert.match(app, /首次发布.*刷新页面.*无需重复部署/)
    assert.match(app, /href="\/admin">重新打开后台<\/a>/)
    assert.match(html, /<script type="module" src="\/admin\/app\.js"><\/script>/)
    assert.doesNotMatch(html, /http-equiv="refresh"|onclick=|<script(?![^>]* src=)/i)
    assert.doesNotMatch(await (await request(path, false)).text(), /重新打开后台/)
  }
  assert.doesNotMatch(await (await request('/team', true)).text(), /重新打开后台/)
})

test('only a pending quick shop displays payment setup guidance on the public storefront', async (t) => {
  const ctx = fixture(t)
  await initialize(ctx)
  const api = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
  browser(t, api)
  const html = await (await api.request('/')).text()
  assert.match(html, /选择收款方案.*前往后台开店/)
  assert.doesNotMatch(html, /暂停接单|重新打开后台|claim_[a-f0-9]{64}|admin_[a-f0-9]{64}/)
  for (const secret of [treasury, api.key, ctx.env.SHOP_KEY, ctx.env.TELEGRAM_BOT_TOKEN]) assert.ok(!html.includes(secret))
  const data = await rendered(api, '/')
  assert.equal(data.shop.paymentModeRequired, true)
  const view = catalog({ ...data, quick: true })
  assert.match(view.textContent, /尚未开张.*选择收款方案.*前往后台开店/)
  assert.doesNotMatch(view.textContent, /暂停接单/)
  assert.ok(view.querySelectorAll('a').some((a) => a.attrs.href === '/admin'))
  const paused = catalog({ ...data, shop: { ...data.shop, paymentModeRequired: undefined }, quick: true })
  assert.match(paused.textContent, /暂停接单/)
  assert.doesNotMatch(paused.textContent, /选择收款方案/)
})

test('concurrent D1 setup cannot overwrite the winning shop or add a second first product', async (t) => {
  const api = await store(t)
  await api.login()
  const choices = ['direct', 'hosted']
  const results = await Promise.all(choices.map((paymentMode) => api.request('/api/admin/shop', merchant({
    setup: true, name: paymentMode, paymentMode, firstProduct: local({ name: paymentMode }),
  }), 'admin')))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const winner = choices[results.findIndex((r) => r.ok)]
  const { shop, products } = await api.dash()
  assert.equal(shop.paymentMode, winner)
  assert.equal(shop.name, winner)
  assert.deepEqual(products.map((product) => product.name), [winner])
})

test('a Stapleport RPC cannot enable delegated mode in a new quick shop or D1 shop', async (t) => {
  const env = { SHOP_RPC_URL: 'https://api.stapleport.com/api/rpc' }
  const ctx = fixture(t, env)
  await initialize(ctx)
  const quick = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
  const { activation_code: code } = await one(ctx.db, 'SELECT activation_code FROM shop_activation')
  await activate(ctx, { code })
  await quick.login()
  assert.equal((await quick.dash()).rpcConfigured, false)
  await error(quick.request('/api/admin/payment-mode', { paymentMode: 'delegated' }, 'admin'), 409, 'rpc_required')
  const d1 = await store(t, { env })
  await d1.login()
  const setup = merchant({ setup: true, paymentMode: 'delegated' })
  await error(d1.request('/api/admin/shop', setup, 'admin'), 409, 'rpc_required')
  assert.equal((await d1.dash()).shop, null)
})

test('metadata and pause edits preserve legacy delegated settings without reselecting an old proxy', async (t) => {
  const api = await store(t, { env: { SHOP_RPC_URL: 'https://node.example.org/rpc' } })
  await api.login()
  await api.admin('shop', merchant({ paymentMode: 'delegated' }))
  api.env.SHOP_RPC_URL = 'https://api.stapleport.com/api/rpc'
  await api.admin('shop', merchant({ name: '暂停接单', open: false, paymentMode: undefined }))
  const { shop, rpcConfigured } = await api.dash()
  assert.equal(rpcConfigured, false)
  assert.equal(shop.name, '暂停接单')
  assert.equal(shop.open, false)
  assert.equal(shop.paymentMode, 'delegated')
  const reselect = merchant({ paymentMode: 'delegated' })
  await error(api.request('/api/admin/shop', reselect, 'admin'), 409, 'rpc_required')
  assert.equal((await api.dash()).shop.open, false)
})

test('token rotation, redeploy or admin recovery never reset encrypted stock or payout', async (t) => {
  const ctx = fixture(t)
  await initialize(ctx)
  const api = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
  const { activation_code: code } = await one(ctx.db, 'SELECT * FROM shop_activation')
  const first = await activate(ctx, { code })
  await api.login()
  await api.admin('payment-mode', { paymentMode: 'direct' })
  const product = await api.admin('product', local())
  const updated = '0x' + 'b'.repeat(40)
  await api.admin('treasury', { treasury: updated, key: api.key })
  ctx.env.TELEGRAM_BOT_TOKEN = undefined
  ctx.env.SHOP_TREASURY = '0x' + 'c'.repeat(40)
  await initialize(ctx)
  assert.equal((await api.dash()).shop.treasury, updated)
  assert.equal((await api.admin('stock', { id: product.id, codes: local().codes })).added, 0)
  const renewed = await one(
    ctx.db,
    "UPDATE shop_activation SET activation_code='claim_'||lower(hex(randomblob(32))) WHERE id=1 RETURNING activation_code",
  )
  assert.notEqual(code, renewed.activation_code)
  assert.deepEqual(await activate(ctx, { code: renewed.activation_code }), first)
  assert.equal(first.key, await adminKey(ctx.env))
  ctx.env.SHOP_KEY = 'shop_' + id() + id()
  await assert.rejects(initialize({ db: ctx.db, env: ctx.env }), { code: 'key_mismatch' })
})

test('manual installation cannot be claimed and the demonstration cannot accept orders, credentials or stock', async (t) => {
  const ctx = fixture(t, { TELEGRAM_BOT_TOKEN: 'demo', SHOP_TREASURY: 'demo' })
  assert.deepEqual(await activation({ ...ctx, quick: false }), { stage: 'manual' })
  await assert.rejects(activate({ ...ctx, quick: false }, {}), { code: 'activation_unavailable' })
  assert.deepEqual(await initialize(ctx), { demo: true })
  const api = await client((req) => handle(req, ctx.env, { quick: true, demo: true }), ctx.env)
  await api.login()
  assert.equal((await api.dash()).shop.open, false)
  assert.equal((await api.dash()).shop.treasury, '')
  for (const path of ['orders', 'peer', 'telegram', 'admin/payment-mode', 'admin/product', 'admin/shop', 'admin/telegram/connect'])
    await error(api.request('/api/' + path, {}, 'admin'), 403, 'demo_only')
  await run(ctx.db, 'UPDATE shop SET open=1 WHERE id=1')
  ctx.env.TELEGRAM_BOT_TOKEN = fakeTelegram().token
  ctx.env.SHOP_TREASURY = treasury
  assert.deepEqual(await initialize(ctx), { demo: true })
  await api.admin('logout', {})
})
