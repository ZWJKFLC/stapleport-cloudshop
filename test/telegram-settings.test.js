import test from 'node:test'
import assert from 'node:assert/strict'
import { id, one } from '../src/basic.js'
import { client, error, local, merchant, store } from './shop-fixture.js'
import { fakeTelegram, linkBot } from './telegram-fixture.js'

async function fixture(t, origin) {
  const tg = fakeTelegram()
  const faults = []
  const api = await store(t, {
    env: { TELEGRAM_BOT_TOKEN: tg.token },
    origin,
    options: {
      telegramFetch: tg.fetch,
      onError: (err) => faults.push(err.message),
    },
  })
  await api.login()
  const fail = (path, data, status, code) =>
    error(api.request('/api/admin/telegram/' + path, data, 'admin'), status, code)
  const state = async () => (await api.admin('telegram')).telegram
  const connect = async () => (await api.admin('telegram/connect', {})).telegram
  return { tg, api, state, fail, connect, faults }
}

test('a shop with no Telegram secret can sell and has no bot state, requests or dependency', async (t) => {
  const { api, state, fail, tg } = await fixture(t)
  delete api.env.TELEGRAM_BOT_TOKEN
  assert.deepEqual(await state(), { configured: false, stage: 'missing' })
  await fail('connect', {}, 409, 'telegram_missing')
  await api.admin('shop', merchant({ firstProduct: local() }))
  await api.tick()
  assert.equal((await api.dash()).products[0].stock, 1)
  const table = await one(api.env.DB, "SELECT name FROM sqlite_master WHERE name='telegram_bot'")
  assert.equal(table, null)
  assert.deepEqual(tg.calls, [])
})

test('admin session and same-origin POST required for optional setup, no secret in URLs', async (t) => {
  const { api, tg } = await fixture(t)
  await error(api.request('/api/admin/telegram'), 401, 'unauthorized')
  for (const action of ['connect', 'confirm', 'disconnect']) {
    const path = '/api/admin/telegram/' + action
    await error(api.request(path, {}), 401, 'unauthorized')
    await error(api.request(path, {}, 'admin', { origin: 'https://different.example' }), 403, 'forbidden')
    await error(api.request(path, undefined, 'admin'), 404, 'not_found')
  }
  await error(api.request('/api/admin/telegram?key=test', undefined, 'admin'), 400, 'bad_request')
  await error(api.request('/api/admin/telegram', {}, 'admin'), 404, 'not_found')
  await error(
    api.request('/api/admin/telegram/connect', { test: 'x'.repeat(1024) }, 'admin'),
    413,
    'bad_request',
  )
  assert.deepEqual(tg.calls, [])
})

test('bot setup requires a public HTTPS origin, a configured bot token and the matching bot identity', async (t) => {
  for (const host of ['http://localhost', 'https://127.0.0.1', 'https://shop.example:8443']) {
    const { fail, tg } = await fixture(t, host)
    await fail('connect', {}, 400, 'telegram_origin')
    assert.deepEqual(tg.calls, [])
  }
  const { api, fail, tg } = await fixture(t)
  api.env.TELEGRAM_BOT_TOKEN = tg.token + '/invalid'
  await fail('connect', {}, 422, 'telegram_token')
  assert.deepEqual(tg.calls, [])
  api.env.TELEGRAM_BOT_TOKEN = tg.token
  tg.bot.id++
  await fail('connect', {}, 422, 'telegram_token')
  tg.bot.id--
  tg.bot.username = 'InvalidName/other'
  await fail('connect', {}, 422, 'telegram_token')
  assert.deepEqual(
    tg.calls.map((c) => c.method),
    ['getMe', 'getMe'],
  )
})

test('existing integrations are preserved, service failures stay generic and a retry can finish', async (t) => {
  const { api, fail, state, tg, connect, faults } = await fixture(t)
  tg.hook = { url: 'https://another.example/bot' }
  await fail('connect', {}, 409, 'telegram_in_use')
  assert.equal(tg.hook.url, 'https://another.example/bot')
  assert.deepEqual(
    tg.calls.map((c) => c.method),
    ['getMe', 'getWebhookInfo'],
  )
  tg.hook = null
  tg.override = () => Response.json({ ok: false, description: tg.token }, { status: 401 })
  await fail('connect', {}, 422, 'telegram_token')
  tg.override = () => {
    throw new Error('service unavailable ' + tg.token)
  }
  await fail('connect', {}, 502, 'telegram_unavailable')
  tg.override = () => Response.redirect('https://unrelated.example')
  await fail('connect', {}, 502, 'telegram_unavailable')
  tg.override = (method) => method === 'setWebhook' && Response.json({ ok: true, result: true })
  await fail('connect', {}, 502, 'telegram_unavailable')
  assert.equal((await state()).stage, 'pending')
  assert(!(await state()).pairUrl)
  assert(!JSON.stringify(faults).includes(tg.token))
  tg.override = null
  const linked = await connect()
  assert.equal(linked.stage, 'pending')
  assert.equal(linked.expiresAt, Math.floor(api.sim.clock() / 1000) + 600)
  assert.equal((await state()).pairUrl, undefined)
  const raw = JSON.stringify(await one(api.env.DB, 'SELECT * FROM telegram_bot'))
  const notification = JSON.stringify(linked)
  for (const secret of [tg.token, tg.hook.secret_token, api.key, api.env.SHOP_KEY]) {
    assert(!raw.includes(secret))
    assert(!notification.includes(secret))
  }
  assert(!raw.includes(new URL(linked.pairUrl).searchParams.get('start')))
  assert.equal(tg.hook.url, api.origin + '/api/telegram')
  assert.deepEqual((await api.dash()).shop, null)
})

test('repeated clicks cannot register competing hooks and confirmation never replaces a bound owner', async (t) => {
  const { api, tg, fail, connect } = await fixture(t)
  const { promise: start, resolve: entered } = Promise.withResolvers()
  const { promise: wait, resolve: release } = Promise.withResolvers()
  tg.override = async (method) => {
    if (method === 'setWebhook') {
      entered()
      await wait
    }
  }
  const active = connect()
  await start
  try {
    await fail('connect', {}, 409, 'telegram_busy')
    await fail('disconnect', { key: api.key }, 409, 'telegram_busy')
  } finally {
    release()
  }
  const linked = await active
  assert.equal(tg.calls.filter((c) => c.method === 'setWebhook').length, 1)
  await api.send(tg.post(tg.start(linked.pairUrl)))
  const data = tg.confirmation()
  const outcomes = await Promise.all(
    [0, 1].map(() => api.request('/api/admin/telegram/confirm', data, 'admin')),
  )
  assert.equal(outcomes.filter((r) => r.status === 200).length, 1)
  assert.equal(outcomes.filter((r) => r.status === 409).length, 1)
  await fail('confirm', data, 409, 'telegram_expired')
  await fail('connect', {}, 409, 'telegram_busy')
  await fail('disconnect', { key: 'invalid' }, 403, 'invalid_key')
  assert.equal((await api.admin('telegram')).telegram.ownerId, String(tg.actor))
})

test('pairing needs both a private chat and the right candidate, with timeout and a five guess limit', async (t) => {
  const { api, tg, state, connect, fail } = await fixture(t)
  const linked = await connect()
  const action = tg.start(linked.pairUrl)
  await fail('confirm', { code: '000001' }, 409, 'telegram_wait')
  await api.send(tg.post(action))
  const data = tg.confirmation()
  await fail('confirm', { ...data, candidateId: String(tg.actor + 1) }, 409, 'telegram_expired')
  const wrong = { ...data, code: data.code === '000000' ? '111111' : '000000' }
  for (let n = 1; n <= 4; n++) await fail('confirm', wrong, 403, 'telegram_code')
  await fail('confirm', wrong, 409, 'telegram_expired')
  await fail('confirm', data, 409, 'telegram_expired')
  assert(!(await state()).candidateId)
  const second = await connect()
  await api.send(tg.post(tg.start(second.pairUrl)))
  const secondConfirmation = tg.confirmation()
  api.sim.step(600000)
  await fail('confirm', secondConfirmation, 409, 'telegram_expired')
  const third = await connect()
  api.sim.step(600000)
  await api.send(tg.post(tg.start(third.pairUrl)))
  assert.equal(tg.messages.length, 2)
  assert(!(await state()).candidateId)
  await linkBot(api, tg)
})

test('token or domain change suspends the link and never removes a different bot or webhook', async (t) => {
  const { api, state, fail, tg } = await fixture(t)
  await linkBot(api, tg)
  const newSite = await client(api.send, api.env, 'https://alternate.example')
  await newSite.login()
  assert.equal((await newSite.admin('telegram')).telegram.stage, 'mismatch')
  const active = tg.hook
  api.env.TELEGRAM_BOT_TOKEN = '62431998:' + id()
  assert.equal((await state()).stage, 'mismatch')
  await fail('connect', {}, 409, 'telegram_mismatch')
  await error(api.send(tg.post(tg.message('/stock'))), 403, 'forbidden')
  delete api.env.TELEGRAM_BOT_TOKEN
  assert.equal((await state()).stage, 'mismatch')
  const disconnected = (await api.admin('telegram/disconnect', { key: api.key })).telegram
  assert.deepEqual(disconnected, { configured: false, stage: 'missing', webhookRemoved: false })
  assert.equal(tg.hook, active)
  api.env.TELEGRAM_BOT_TOKEN = tg.token
  await linkBot(api, tg)
  tg.hook = { url: 'https://different.example/telegram' }
  const result = (await api.admin('telegram/disconnect', { key: api.key })).telegram
  assert.equal(result.webhookRemoved, false)
  assert.equal(tg.hook.url, 'https://different.example/telegram')
  assert.equal((await state()).stage, 'idle')
  assert(!tg.calls.some(({ method }) => method === 'deleteWebhook'))
})

test('local disconnect takes effect even if Telegram does not respond', async (t) => {
  const { api, tg, state } = await fixture(t)
  await linkBot(api, tg)
  tg.override = (method) => method === 'deleteWebhook' && Response.json({ ok: false }, { status: 503 })
  const previous = tg.hook
  const outcome = await api.admin('telegram/disconnect', { key: api.key })
  assert.equal(outcome.telegram.webhookRemoved, false)
  await error(api.send(tg.post(tg.message('/orders'), previous)), 403, 'forbidden')
  assert.deepEqual(await state(), { configured: true, stage: 'idle' })
  tg.override = null
  await linkBot(api, tg)
  assert.notEqual(tg.hook.secret_token, previous.secret_token)
  const first = await api.admin('telegram/disconnect', { key: api.key })
  assert.equal(first.telegram.webhookRemoved, true)
  assert.equal(tg.hook, null)
})
