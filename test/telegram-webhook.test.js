import test from 'node:test'
import assert from 'node:assert/strict'
import { WEEK } from '../src/basic.js'
import { error, local, merchant, store } from './shop-fixture.js'
import { fakeTelegram, linkBot } from './telegram-fixture.js'

async function fixture(t, bound = true) {
  const tg = fakeTelegram()
  const api = await store(t, {
    env: { TELEGRAM_BOT_TOKEN: tg.token },
    options: { telegramFetch: tg.fetch },
  })
  await api.login()
  if (bound) await linkBot(api, tg)
  const push = (update, hook, headers) => api.send(tg.post(update, hook, headers))
  const deliver = async (update, hook, headers) => {
    const response = await push(update, hook, headers)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow')
    return response.json()
  }
  return { tg, api, push, deliver }
}

test('the private webhook only accepts authenticated server POSTs for this bot and domain', async (t) => {
  const { api, tg, push, deliver } = await fixture(t)
  await error(api.request('/api/telegram'), 405, 'method_not_allowed')
  await error(api.request('/api/telegram', {}, 'admin'), 403, 'forbidden')
  const update = tg.message('/stock')
  for (const headers of [
    { origin: api.origin },
    { 'sec-fetch-site': 'same-origin' },
    { authorization: 'Bearer example' },
    { cookie: '__Host-shop-session=example' },
    { 'x-telegram-bot-api-secret-token': '' },
    { 'x-telegram-bot-api-secret-token': '0'.repeat(32) + '_' + '0'.repeat(64) },
  ]) {
    await error(push(update, tg.hook, headers), 403, 'forbidden')
  }
  await error(push(update, { ...tg.hook, url: 'https://alternate.example/api/telegram' }), 403, 'forbidden')
  await error(push(update, { ...tg.hook, url: tg.hook.url + '?s=x' }), 400, 'bad_request')
  const other = await fixture(t)
  await error(other.push(update, tg.hook), 403, 'forbidden')
  assert.deepEqual(await deliver('{'), { ok: true })
  assert.deepEqual(await deliver('x'.repeat(70000)), { ok: true })
  assert.deepEqual(await deliver(update, tg.hook, { 'content-type': 'text/plain' }), { ok: true })
  assert.equal(tg.messages.length, 1)
})

test('private pairing cannot be claimed by ordinary start, forwarded text, a group, or the old link', async (t) => {
  const { api, tg, push, deliver } = await fixture(t, false)
  const start = (await api.admin('telegram/connect', {})).telegram
  const old = tg.hook
  const newer = (await api.admin('telegram/connect', {})).telegram
  await error(push(tg.start(start.pairUrl), old), 403, 'forbidden')
  const group = tg.start(newer.pairUrl)
  group.message.chat.type = 'group'
  const forward = tg.start(newer.pairUrl)
  forward.message.forward_origin = { type: 'user' }
  for (const item of [
    tg.message('/start'),
    tg.message('/start openstore'),
    tg.callback('openstore'),
    tg.message('/openstore'),
    group,
    forward,
    tg.start(start.pairUrl),
  ])
    assert.deepEqual(await deliver(item), { ok: true })
  assert.equal(tg.messages.length, 0)
  const first = tg.start(newer.pairUrl)
  await Promise.all([deliver(first), deliver(first)])
  const candidate = tg.confirmation()
  await deliver(tg.start(newer.pairUrl, tg.actor + 1))
  await deliver(tg.message('/openstore'))
  assert.equal(tg.messages.length, 1)
  assert.equal((await api.admin('telegram')).telegram.candidateId, String(tg.actor))
  await api.admin('telegram/confirm', candidate)
  await deliver(tg.start(newer.pairUrl))
  assert.equal(tg.messages.length, 1)
  assert.equal((await api.dash()).shop, null)
})

test('a transient outage while sending the code or menu does not lose the retry', async (t) => {
  const { api, tg, push, deliver } = await fixture(t, false)
  const start = (await api.admin('telegram/connect', {})).telegram
  const update = tg.start(start.pairUrl)
  const offline = (method) => method === 'sendMessage' && Response.json({ ok: false }, { status: 503 })
  tg.override = offline
  await error(push(update), 502, 'telegram_unavailable')
  assert.equal((await api.admin('telegram')).telegram.stage, 'pending')
  tg.override = null
  await deliver(update)
  await api.admin('telegram/confirm', tg.confirmation())
  const next = tg.message('/start')
  tg.override = offline
  await error(push(next), 502, 'telegram_unavailable')
  tg.override = null
  await deliver(next)
  await deliver(next)
  assert.equal(tg.messages.length, 2)
  assert.match(tg.messages.at(-1).text, /快捷开店/)
})

test('only the linked person can request summaries, only in a private conversation with this bot', async (t) => {
  const { tg, deliver } = await fixture(t)
  const message = (overrides) => {
    const request = tg.message('/stock')
    Object.assign(request.message, overrides)
    return request
  }
  const inline = (overrides) => {
    const request = tg.callback('stock')
    Object.assign(request.callback_query.message, overrides)
    return request
  }
  for (const update of [
    {},
    { update_id: -1 },
    tg.message('/openstore', tg.actor + 1),
    tg.callback('stock', tg.actor + 1),
    tg.message('/orders@DifferentBot'),
    tg.message('/orders purchase'),
    tg.message('ordinary question'),
    tg.message('x'.repeat(130)),
    tg.callback('bad action'),
    tg.callback('https://foreign.example'),
    message({ via_bot: tg.bot }),
    message({ chat: { type: 'private', id: tg.actor + 1 } }),
    message({ chat: { type: 'group', id: tg.actor } }),
    message({ from: { id: tg.actor, is_bot: true } }),
    message({ business_connection_id: '123' }),
    message({ sender_chat: { id: tg.actor } }),
    message({ forward_date: 2000 }),
    message({ is_automatic_forward: true }),
    inline({ from: { ...tg.bot, id: 64 } }),
    inline({ chat: { type: 'supergroup', id: tg.actor } }),
    inline({ from: { id: tg.actor, is_bot: false } }),
  ])
    assert.deepEqual(await deliver(update), { ok: true })
  assert.equal(tg.messages.length, 1)
  await deliver(tg.message('/openstore@' + tg.bot.username.toLowerCase()))
  assert.equal(tg.messages.length, 2)
})

test('an unavailable message edit never blocks pairing or the /openstore fallback', async (t) => {
  const { api, tg, deliver } = await fixture(t, false)
  tg.override = (method) => method === 'editMessageText' && Response.json({ ok: false }, { status: 400 })
  const owner = await linkBot(api, tg)
  assert.equal(owner.menuReady, false)
  assert.equal((await api.admin('telegram')).telegram.stage, 'bound')
  await deliver(tg.message('/openstore'))
  assert.match(tg.messages.at(-1).text, /快捷开店/)
  assert.equal(tg.edits.length, 0)
})

test('retries, concurrent deliveries and randomly reset identifiers after inactivity', async (t) => {
  const { api, tg, deliver } = await fixture(t)
  const old = tg.message('/help')
  const newest = tg.callback('tickets')
  const answers = await Promise.all(Array.from({ length: 6 }, () => deliver(newest)))
  for (const answer of answers)
    assert.deepEqual(answer, { method: 'answerCallbackQuery', callback_query_id: newest.callback_query.id })
  await deliver(old)
  assert.equal(tg.messages.length, 2)
  api.sim.step(WEEK + 100)
  const reset = { ...tg.message('/help'), update_id: 6 }
  await deliver(reset)
  await deliver(reset)
  assert.equal(tg.messages.length, 3)
  assert.match(tg.messages.at(-1).text, /店主帮助/)
})

test('menu only offers the owner’s admin paths and aggregate data, without changing a shop', async (t) => {
  const { api, tg, deliver } = await fixture(t)
  await deliver(tg.message('/start openstore'))
  const welcome = tg.messages.at(-1)
  assert.deepEqual(
    welcome.reply_markup.inline_keyboard[0].map((b) => b.url),
    [api.origin + '/admin#setup?source=stock', api.origin + '/admin#setup?source=supplier'],
  )
  const goods = local()
  const shop = merchant({ firstProduct: goods })
  await api.admin('shop', shop)
  const before = await api.dash()
  for (const command of ['start', 'openstore', 'orders', 'tickets', 'stock', 'help']) {
    await deliver(tg.message('/' + command))
    const reply = tg.messages.at(-1)
    assert.equal(reply.chat_id, tg.actor)
    for (const button of reply.reply_markup.inline_keyboard.flat()) {
      if (button.url) assert(button.url.startsWith(api.origin + '/admin#'))
      else assert(['openstore', 'orders', 'stock', 'tickets', 'help'].includes(button.callback_data))
    }
    const raw = JSON.stringify(reply)
    for (const secret of [
      tg.token,
      tg.hook.secret_token,
      goods.name,
      goods.codes[0],
      shop.name,
      shop.treasury,
      shop.support,
      api.key,
      api.env.SHOP_KEY,
    ])
      assert(!raw.includes(secret))
    assert(!raw.includes('setup?source='))
    assert(!raw.includes('web_app'))
  }
  assert.equal(tg.messages.length, 8)
  assert.deepEqual(await api.dash(), before)
})
