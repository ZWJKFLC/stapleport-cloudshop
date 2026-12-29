import {
  amount, bodyOf, hex, id, nowOf, one, Problem, requireThat, run, same, seal, sql, tag, text, unseal, WEEK,
} from './basic.js'
import { structuredAnswers } from './manual-fields.js'
import { defaultMarket, marketInfo } from './markets.js'
import { validateRpcUrl } from './payment/transport.js'

const encoder = new TextEncoder()
const delays = [60_000, 300_000, 900_000, 3_600_000]
const leaseTime = 60_000
const timeout = 10_000

function configuration(ctx) {
  const { SHOP_FULFILLMENT_URL: input, SHOP_FULFILLMENT_SECRET: secret, SHOP_KEY: key } = ctx.env ?? {}
  if (ctx.demo || typeof input !== 'string' || input !== input.trim() || /[\x00-\x1f\x7f]/.test(input)) return
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(secret) || new Set(secret).size < 8 ||
      /^(?:shop|admin|wc|dj)_/i.test(secret) || secret === key?.slice?.(5) || input.includes(secret)) return
  try {
    return { url: validateRpcUrl(input), secret }
  } catch {
    return
  }
}

export const apiReady = (ctx) => !!configuration(ctx)
const target = (ctx, config) => tag(ctx, 'fulfillment:target:v1', config.url + '\0' + config.secret)

export async function apiTarget(ctx) {
  const config = configuration(ctx)
  requireThat(config, 409, 'api_unavailable')
  return target(ctx, config)
}

export async function apiStatus(ctx, orderId) {
  const job = await one(ctx.db, `SELECT status,attempts,due,issue FROM digital_api_jobs WHERE order_id=?`, orderId)
  if (!job) return {}
  return { apiStatus: job.status, apiAttempts: job.attempts, apiNext: job.due, apiIssue: job.issue }
}

async function payload(ctx, row) {
  const market = marketInfo(row).market ?? defaultMarket
  const data = {
    orderId: row.id, sku: row.api_sku, quantity: row.qty,
    amount: amount(row.amount), currency: market.symbol, chainId: market.chainId,
  }
  if (row.prompt || row.fields) {
    const answer = await unseal(ctx, 'answer:' + row.id, row.answer)
    if (row.fields) data.answers = structuredAnswers(row.fields, answer)
    else data.answer = text(answer, 240, 1)
  }
  return JSON.stringify(data)
}

async function signedHeaders(config, orderId, timestamp, body) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(config.secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signed = encoder.encode(timestamp + '.' + orderId + '.' + body)
  return {
    accept: 'application/json',
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'Idempotency-Key': orderId,
    'X-CloudShop-Timestamp': timestamp,
    'X-CloudShop-Signature': 'v1=' + hex(await crypto.subtle.sign('HMAC', key, signed)),
  }
}

async function exchange(ctx, url, orderId, headers, body, signal) {
  const send = ctx.fulfillmentFetch ?? globalThis.fetch
  const response = await send(url, {
    method: 'POST', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal, headers, body,
  })
  const { status } = response
  const redirected = response.redirected || (response.url && response.url !== url)
  if (redirected || status !== 200) {
    response.body?.cancel().catch(() => {})
    if (redirected) return { issue: 'invalid_response' }
    return { issue: status === 408 || status === 429 || status >= 500 ? 'unavailable' : 'rejected' }
  }
  try {
    const result = await bodyOf(response, 16_384)
    requireThat(result.orderId === orderId && Object.keys(result).length === 2)
    return { content: text(result.content, 2000, 1) }
  } catch {
    return { issue: 'invalid_response' }
  }
}

async function dispatch(ctx, config, orderId, headers, body) {
  const controller = new AbortController()
  let timer
  try {
    return await Promise.race([
      exchange(ctx, config.url, orderId, headers, body, controller.signal),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ issue: 'unavailable' }), timeout)
      }),
    ])
  } catch {
    return { issue: 'unavailable' }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

const eligible = `SELECT 1 FROM orders o JOIN digital_orders d ON d.order_id=o.id
  WHERE o.id=? AND o.origin='local' AND o.state='paid' AND o.qty=1 AND o.verified IS NOT NULL
    AND o.verified=? AND o.amount=? AND d.kind='api' AND d.api_sku=? AND d.api_target=?
    AND o.created>? AND o.lock_until<=?`
const snapshot = (row, now) => [row.id, row.verified, row.amount, row.api_sku, row.api_target, now - WEEK, now]

async function complete(ctx, row, lease, content) {
  const encrypted = await seal(ctx, 'delivery:' + row.id, content)
  const now = nowOf(ctx)
  const updates = await ctx.db.batch([
    sql(ctx.db, `UPDATE manual_orders SET content=? WHERE order_id=? AND content IS NULL AND answer IS ?
      AND EXISTS (SELECT 1 FROM digital_api_jobs WHERE order_id=? AND lease=? AND due>?)
      AND EXISTS (${eligible})`,
      encrypted, row.id, row.answer, row.id, lease, now, ...snapshot(row, now)),
    sql(ctx.db, `UPDATE digital_api_jobs SET status='delivered',lease=NULL,due=NULL,issue=NULL,completed=?
      WHERE order_id=? AND lease=? AND EXISTS (SELECT 1 FROM manual_orders WHERE order_id=? AND content=?)`,
      now, row.id, lease, row.id, encrypted),
  ])
  return updates.every((update) => update.meta.changes > 0)
}

async function attempt(ctx, orderId, manual) {
  if (ctx.demo) return false
  const now = nowOf(ctx)
  const lease = id()
  const task = await one(ctx.db, `UPDATE digital_api_jobs SET status='retrying',due=?,lease=?,issue=NULL,
    manual_retry=max(manual_retry,?)
    WHERE order_id=${orderId == null ? '(SELECT order_id FROM digital_api_jobs WHERE due<=? ORDER BY due,order_id LIMIT 1)' : '?'}
    AND ${manual ? "status='attention'" : 'due<=?'} RETURNING order_id,attempts,manual_retry`,
    now + leaseTime, lease, +manual, orderId ?? now, ...(manual ? [] : [now]))
  if (!task) return false
  const release = async (issue, due = null) => {
    await run(ctx.db, `UPDATE digital_api_jobs SET status=?,issue=?,due=?,lease=NULL WHERE order_id=? AND lease=?`,
      due == null ? 'attention' : 'retrying', issue, due, task.order_id, lease)
    return true
  }
  const blocked = async (issue, code = 'conflict') => {
    await release(issue)
    if (manual) throw new Problem(409, code)
    return true
  }
  const row = await one(ctx.db, `SELECT o.*,d.api_target,d.api_sku,m.prompt,m.fields,m.answer
    FROM orders o JOIN digital_orders d ON d.order_id=o.id JOIN manual_orders m ON m.order_id=o.id
    WHERE o.id=? AND o.origin='local' AND o.state='paid' AND o.verified IS NOT NULL AND o.qty=1
      AND d.kind='api' AND m.content IS NULL`, task.order_id)
  if (!row || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(row.api_sku ?? '')) return blocked('invalid_order')
  if (row.created + WEEK <= now) return blocked('expired', 'delivery_expired')
  if (!manual && task.manual_retry) return blocked('unavailable')
  if (!manual && task.attempts > delays.length) return blocked('retry_limit')
  const config = configuration(ctx)
  if (!config || !same(await target(ctx, config), row.api_target)) return blocked('configuration', 'api_unavailable')
  let body, headers
  try {
    body = await payload(ctx, row)
    headers = await signedHeaders(config, row.id, String(Math.floor(nowOf(ctx) / 1000)), body)
  } catch {
    return blocked('invalid_order')
  }
  const start = nowOf(ctx)
  if (row.created + WEEK <= start) return blocked('expired', 'delivery_expired')
  const sent = await run(ctx.db, `UPDATE digital_api_jobs SET attempts=attempts+1
    WHERE order_id=? AND lease=? AND due>? AND EXISTS (${eligible})
      AND EXISTS (SELECT 1 FROM manual_orders WHERE order_id=? AND answer IS ? AND content IS NULL)`,
    row.id, lease, start, ...snapshot(row, start), row.id, row.answer)
  if (!sent.meta.changes) return blocked('invalid_order')
  let { content, issue } = await dispatch(ctx, config, row.id, headers, body)
  if (content) {
    try {
      if (await complete(ctx, row, lease, content)) return true
      issue = 'invalid_order'
    } catch {
      issue = 'unavailable'
    }
  }
  const end = nowOf(ctx)
  if (end >= row.created + WEEK) return release('expired')
  if (manual || issue !== 'unavailable') return release(issue)
  const delay = delays[task.attempts]
  return delay ? release(issue, Math.min(row.created + WEEK, end + delay)) : release('retry_limit')
}

export const runApi = async (ctx, orderId) => !!orderId && attempt(ctx, orderId, false)
export const nextApi = (ctx) => attempt(ctx, null, false)

export async function retryApi(ctx, orderId) {
  requireThat(await attempt(ctx, orderId, true), 409, 'conflict')
  return apiStatus(ctx, orderId)
}
