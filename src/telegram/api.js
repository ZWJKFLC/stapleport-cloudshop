import { Problem, requireThat, same, tag } from '../basic.js'
import { supplierOrigin } from '../supply/transport.js'

export const endpoint = '/api/telegram'
export const configured = (ctx) =>
  typeof ctx.env.TELEGRAM_BOT_TOKEN === 'string' && !!ctx.env.TELEGRAM_BOT_TOKEN

export function token(ctx) {
  requireThat(configured(ctx), 409, 'telegram_missing')
  const raw = ctx.env.TELEGRAM_BOT_TOKEN
  requireThat(/^[1-9]\d{3,15}:[a-zA-Z0-9_-]{20,128}$/.test(raw), 422, 'telegram_token')
  return raw
}

export function checkOrigin(origin) {
  try {
    if (supplierOrigin(origin) === origin) return
  } catch {}
  throw new Problem(400, 'telegram_origin')
}

export const identity = (ctx) => tag(ctx, 'telegram:identity', ctx.env.TELEGRAM_BOT_TOKEN)
export async function hookSecret(ctx, generation) {
  const input = [ctx.origin, token(ctx), generation].join('\n')
  return generation + '_' + (await tag(ctx, 'telegram:webhook', input))
}

export async function verifyHook(ctx, request) {
  const secret = request.headers.get('x-telegram-bot-api-secret-token') || ''
  const valid =
    configured(ctx) &&
    !request.headers.has('origin') &&
    !request.headers.has('sec-fetch-site') &&
    !request.headers.has('authorization') &&
    !request.headers.has('cookie') &&
    /^[a-f0-9]{32}_[a-f0-9]{64}$/.test(secret)
  const generation = secret.slice(0, 32)
  requireThat(valid && same(await hookSecret(ctx, generation), secret), 403, 'forbidden')
  return generation
}

export async function callBot(ctx, method, data = {}) {
  const target = 'https://api.telegram.org/bot' + token(ctx) + '/' + method
  let response, body
  try {
    response = await (ctx.telegramFetch ?? fetch)(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(data),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    body = await response.json()
  } catch {
    throw new Problem(502, 'telegram_unavailable')
  }
  requireThat(![401, 404].includes(response.status), 422, 'telegram_token')
  if (response.status === 429 || body?.error_code === 429) {
    const error = new Problem(502, 'telegram_unavailable')
    const seconds = body?.parameters?.retry_after
    if (Number.isSafeInteger(seconds) && seconds > 0) error.retryAfter = Math.min(seconds, 604800)
    throw error
  }
  requireThat(response.ok && body?.ok === true && body.result != null, 502, 'telegram_unavailable')
  return body.result
}

export async function botProfile(ctx) {
  const profile = await callBot(ctx, 'getMe')
  requireThat(
    profile?.is_bot === true &&
      Number.isSafeInteger(profile.id) &&
      String(profile.id) === token(ctx).split(':')[0] &&
      typeof profile.username === 'string' &&
      /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(profile.username),
    422,
    'telegram_token',
  )
  return profile
}

export async function webhookUrl(ctx) {
  const info = await callBot(ctx, 'getWebhookInfo')
  requireThat(typeof info?.url === 'string', 502, 'telegram_unavailable')
  return info.url
}
