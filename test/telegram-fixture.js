import assert from 'node:assert/strict'
import { id } from '../src/basic.js'

export function fakeTelegram({ botId = 72845319, username = 'DemoInventoryBot', actor = 143456789123 } = {}) {
  const bot = { id: botId, is_bot: true, username }
  const token = String(bot.id) + ':' + id() + 'xyz'
  const base = 'https://api.telegram.org/bot' + token + '/'
  const calls = []
  const messages = []
  const edits = []
  let channel = null
  let sequence = 300
  const state = {
    bot,
    actor,
    calls,
    messages,
    edits,
    token,
    get hook() {
      return channel
    },
    set hook(value) {
      channel = value
    },
    async fetch(input, init) {
      const request = typeof input === 'string' ? new Request(input, init) : input
      assert.equal(request.method, 'POST')
      assert.equal(request.url.startsWith(base), true, 'only the configured bot may be contacted')
      const method = request.url.slice(base.length)
      const body = await request.json()
      assert.equal(JSON.stringify(body).includes(token), false)
      calls.push({ method, body })
      if (state.override) {
        const custom = await state.override(method, body)
        if (custom) return custom
      }
      const success = (result) => Response.json({ ok: true, result })
      switch (method) {
        case 'getMe':
          return success(bot)
        case 'getWebhookInfo':
          return success({ url: channel?.url || '' })
        case 'setWebhook':
          assert.deepEqual(body.allowed_updates, ['message', 'callback_query'])
          assert.equal(body.drop_pending_updates, false)
          assert.equal(body.max_connections, 1)
          assert.match(body.secret_token, /^[a-zA-Z0-9_-]{32,256}$/)
          channel = body
          return success(true)
        case 'deleteWebhook':
          assert.deepEqual(body, { drop_pending_updates: false })
          channel = null
          return success(true)
        case 'editMessageText':
          assert.equal(messages[body.message_id - 1]?.chat_id, body.chat_id)
          assert.equal(body.link_preview_options?.is_disabled, true)
          edits.push(body)
          return success({ message_id: body.message_id })
        case 'sendMessage':
          assert.equal(body.protect_content, true)
          assert.equal(body.link_preview_options?.is_disabled, true)
          messages.push(body)
          return success({ message_id: messages.length })
        default:
          throw new Error('unexpected bot operation')
      }
    },
    message(text, user = actor) {
      return {
        update_id: ++sequence,
        message: {
          message_id: sequence,
          from: { id: user, is_bot: false },
          chat: { id: user, type: 'private' },
          text,
        },
      }
    },
    callback(data, user = actor) {
      return {
        update_id: ++sequence,
        callback_query: {
          id: String(sequence) + '99902',
          data,
          from: { id: user, is_bot: false },
          message: { message_id: 45, chat: { type: 'private', id: user }, from: bot },
        },
      }
    },
    post(data, channelOverride = channel, extra = {}) {
      return new Request(channelOverride.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': channelOverride.secret_token,
          ...extra,
        },
        body: typeof data === 'string' ? data : JSON.stringify(data),
      })
    },
    start(pairUrl, user) {
      const url = new URL(pairUrl)
      assert.equal(url.origin, 'https://t.me')
      assert.equal(url.pathname, '/' + bot.username)
      assert.match(url.search, /^\?start=bind_[0-9a-f]{32}$/)
      return state.message('/start ' + url.searchParams.get('start'), user)
    },
    confirmation(user = actor) {
      const last = messages.at(-1)
      assert.equal(last?.chat_id, user)
      assert(last.text.includes('账号 ID ' + user))
      const code = last.text.match(/配对码 (\d{6})\n/)?.[1]
      assert(code)
      return { code, candidateId: String(user) }
    },
  }
  return state
}

export async function linkBot(api, tg) {
  const { telegram } = await api.admin('telegram/connect', {})
  assert.equal(telegram.stage, 'pending')
  assert.equal(tg.hook.url, api.origin + '/api/telegram')
  const result = await api.send(tg.post(tg.start(telegram.pairUrl)))
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { ok: true })
  const status = (await api.admin('telegram')).telegram
  assert.equal(status.stage, 'confirm')
  const confirmation = tg.confirmation()
  assert.equal(status.candidateId, confirmation.candidateId)
  const owner = (await api.admin('telegram/confirm', confirmation)).telegram
  assert.equal(owner.ownerId, String(tg.actor))
  assert.equal(owner.stage, 'bound')
  return owner
}
