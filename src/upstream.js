import {
  amount, id, integer, json, jsonObject, nowOf, one, Problem, readText, requireThat, sql, tag, unseal,
} from './basic.js'
import { ready } from './auth.js'
import { deliveredCodes } from './catalog.js'
import { verifySignature } from './supply/transport.js'
import { upstreamCatalogue, upstreamOffer } from './upstream-catalogue.js'

const base = '/api/v1/upstream'

async function authenticate(ctx, req, path, ordering) {
  requireThat(!ctx.demo && !req.headers.has('origin') && !req.headers.has('sec-fetch-site'), 403, 'user_disabled')
  const key = req.headers.get('Dujiao-Next-Api-Key')
  const timestamp = req.headers.get('Dujiao-Next-Timestamp')
  const signature = req.headers.get('Dujiao-Next-Signature')
  requireThat(key && timestamp && signature, 401, 'missing_auth_headers')
  requireThat(/^dj_[0-9a-f]{32}$/.test(key), 401, 'invalid_api_key')
  requireThat(/^[1-9]\d{9}$/.test(timestamp), 401, 'invalid_timestamp')
  requireThat(Math.abs(Math.floor(nowOf(ctx) / 1000) - Number(timestamp)) <= 60, 401, 'timestamp_expired')
  if (ordering) requireThat(/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') ?? ''), 415)
  const body = await readText(req, ordering ? 4096 : 0)
  await ready(ctx, { upgrade: false })
  const dealer = await one(
    ctx.db,
    `SELECT d.id,d.active,d.balance,u.user_id,u.sealed FROM dujiao_dealers u
     JOIN dealers d ON u.dealer=d.id WHERE u.key_tag=? AND d.tag='dujiao'`,
    await tag(ctx, 'dujiao:key', key),
  )
  requireThat(dealer, 401, 'invalid_api_key')
  const secret = await unseal(ctx, 'dujiao:' + dealer.id, dealer.sealed)
  requireThat(await verifySignature(secret, req.method, path, timestamp, body, signature), 401, 'invalid_signature')
  requireThat(dealer.active, 403, 'user_disabled')
  return { dealer, data: ordering ? jsonObject(body) : null }
}

const purchaseQuery = `SELECT u.id,u.purchase,u.reference,u.name,u.item,u.qty,u.created,w.product,w.cost
  FROM dujiao_orders u JOIN wholesale_orders w ON w.id=u.purchase WHERE u.dealer=?`

function orderSummary(row) {
  return {
    ok: true, order_id: row.id, order_no: row.purchase, status: 'delivered',
    downstream_order_no: row.reference, amount: amount(row.cost), currency: 'USDT',
  }
}

async function create(ctx, dealer, data) {
  const { downstream_order_no: ref, sku_id: item, quantity: qty, manual_form_data: manual } = data
  requireThat(typeof ref === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(ref))
  integer(item, 1, Number.MAX_SAFE_INTEGER)
  integer(qty, 1, 10)
  requireThat(manual == null || (typeof manual === 'object' && !Array.isArray(manual) && !Object.keys(manual).length))
  const [, found] = await ctx.db.batch([
    sql(ctx.db,
      `INSERT INTO dujiao_orders(dealer,reference,item,name,qty,purchase,created)
       SELECT ?,?,m.id,p.name,?,?,? FROM dujiao_items m JOIN products p ON p.id=m.product
       WHERE m.id=? AND ${upstreamOffer}
       ON CONFLICT(dealer,reference) DO NOTHING`,
      dealer.id, ref, qty, id('b_'), nowOf(ctx), item),
    sql(ctx.db, purchaseQuery + ' AND u.reference=?', dealer.id, ref),
  ])
  const row = found.results[0]
  requireThat(row, 400, 'sku_unavailable')
  requireThat(row.item === item && row.qty === qty, 409, 'duplicate_order')
  return orderSummary(row)
}

async function detail(ctx, dealer, number, cancel) {
  const row = await one(ctx.db, purchaseQuery + ' AND u.id=?', dealer.id, integer(number, 1, Number.MAX_SAFE_INTEGER))
  requireThat(row, 404, 'order_not_found')
  requireThat(!cancel, 409, 'cancel_not_allowed')
  const codes = await deliveredCodes(ctx, row.purchase, row.product, row.qty)
  const delivered = new Date(row.created).toISOString()
  return {
    ...orderSummary(row), created_at: delivered, paid_at: delivered,
    items: [{
      product_id: row.item, sku_id: row.item, title: { 'zh-CN': row.name, en: row.name },
      quantity: row.qty, unit_price: amount(row.cost / row.qty), total_price: amount(row.cost), fulfillment_type: 'auto',
    }],
    fulfillment: {
      type: 'auto', status: 'delivered', payload: codes.join('\n'), delivery_data: null, delivered_at: delivered,
    },
  }
}

function failure(err) {
  let status = 500
  let code = 'internal_error'
  if (err instanceof Problem && err.status < 500) {
    status = err.status
    code = err.code
  } else if (/insufficient_balance/.test(err?.message)) {
    status = 402
    code = 'insufficient_balance'
  } else if (/out_of_stock/.test(err?.message)) {
    status = 409
    code = 'insufficient_stock'
  } else if (/stale_product/.test(err?.message)) {
    status = 400
    code = 'sku_unavailable'
  }
  return json({ ok: false, error_code: code, error_message: code.replaceAll('_', ' ') }, status)
}

export async function upstream(ctx, req, url) {
  try {
    const path = url.pathname.slice(base.length)
    const get = req.method === 'GET'
    const post = req.method === 'POST'
    const ordering = post && path === '/orders'
    const match = /^\/orders\/([1-9]\d{0,15})(\/cancel)?$/.exec(path)
    const list = get && path === '/products'
    requireThat(list ? url.search.length <= 1024 : !url.search)
    const catalogue = (post && path === '/ping') || (get && /^\/(categories|products(?:\/[1-9]\d{0,15})?)$/.test(path))
    requireThat(catalogue || ordering || (match && (match[2] ? post : get)), 404)
    const { dealer, data } = await authenticate(ctx, req, url.pathname, ordering)
    if (catalogue) return json(await upstreamCatalogue(ctx, dealer, req.method, url))
    if (ordering) return json(await create(ctx, dealer, data))
    return json(await detail(ctx, dealer, Number(match[1]), post))
  } catch (err) {
    return failure(err)
  }
}
