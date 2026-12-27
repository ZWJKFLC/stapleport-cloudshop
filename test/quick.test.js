import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adminKey, id, one, run } from '../src/basic.js'
import { activate, activation, initialize, quickSettings } from '../src/quick.js'
import { handle } from '../src/index.js'
import { database } from './database.js'
import { client, error, local, treasury } from './shop-fixture.js'
import { fakeTelegram } from './telegram-fixture.js'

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

test('simultaneous setup seeds exactly one empty hosted shop and an independent one-time claim', async (t) => {
  const ctx = fixture(t)
  await Promise.all(Array.from({ length: 4 }, () => initialize(ctx)))
  const api = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
  assert.deepEqual(await api.admin('activation'), { stage: 'claim' })
  await error(api.request('/api/admin/dashboard'), 401, 'unauthorized')
  const { activation_code: code } = await one(ctx.db, 'SELECT * FROM shop_activation')
  assert.match(code, /^claim_[0-9a-f]{64}$/)
  const shop = await one(ctx.db, 'SELECT * FROM shop')
  assert.equal(shop.treasury, treasury)
  assert.equal(shop.payment_mode, 'hosted')
  assert.equal(shop.open, 1)
  const publicShop = await api.data('/api/shop')
  assert.deepEqual(publicShop.products, [])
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
})

test('token rotation, redeploy or admin recovery never reset encrypted stock or payout', async (t) => {
  const ctx = fixture(t)
  await initialize(ctx)
  const api = await client((req) => handle(req, ctx.env, { quick: true }), ctx.env)
  const { activation_code: code } = await one(ctx.db, 'SELECT * FROM shop_activation')
  const first = await activate(ctx, { code })
  await api.login()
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
  for (const path of ['orders', 'peer', 'telegram', 'admin/product', 'admin/shop', 'admin/telegram/connect'])
    await error(api.request('/api/' + path, {}, 'admin'), 403, 'demo_only')
  await run(ctx.db, 'UPDATE shop SET open=1 WHERE id=1')
  ctx.env.TELEGRAM_BOT_TOKEN = fakeTelegram().token
  ctx.env.SHOP_TREASURY = treasury
  assert.deepEqual(await initialize(ctx), { demo: true })
  await api.admin('logout', {})
})
