import { bodyOf, json, nowOf, Problem, requireThat } from './basic.js'
import { authorize, buyerHash, login, logout, missingDatabase, ready, webOnly } from './auth.js'
import {
  changeTreasury,
  coupon,
  getShop,
  migrateStock,
  product,
  replenish,
  saveShop,
  storefront,
} from './catalog.js'
import { createDealer, dealerStatus, peer } from './peer.js'
import { dealerLedger } from './ledger.js'
import { catalogue, connect, loadItem, nextStock, syncStock, topup } from './vendors.js'
import { advance, manualDelivery, nextDue } from './process.js'
import { createOrder, deposit } from './orders.js'
import { buyerOrder, buyerView, byId, dashboard, detail, orders, reply } from './views.js'
import { checkSweep, listSweep, nextSweep } from './settlement.js'
import { page } from './pages.js'
import { checks, noteRun } from './checks.js'
import { endpoint as telegramEndpoint } from './telegram/api.js'
import { telegramSettings } from './telegram/settings.js'
import { telegramWebhook } from './telegram/webhook.js'
import { activate, activation } from './quick.js'

function context(env, options) {
  return {
    env,
    db: env.DB,
    quick: !!options.quick,
    demo: !!options.demo,
    clock: options.clock ?? options.payment?.now,
    payment: { ...options.payment, rpcUrl: env.SHOP_RPC_URL },
    payments: options.payments,
    vendorFetch: options.vendorFetch,
    telegramFetch: options.telegramFetch,
  }
}
function originCheck(request, origin) {
  const site = request.headers.get('sec-fetch-site')
  const supplied = request.headers.get('origin')
  requireThat(!site || site === 'same-origin', 403, 'forbidden')
  requireThat(supplied === origin || (supplied === 'null' && site === 'same-origin'), 403, 'forbidden')
}
function notFound() {
  throw new Problem(404, 'not_found')
}

async function readAdmin(ctx, path, params) {
  if (path === '/dashboard') return dashboard(ctx)
  if (path === '/orders') return orders(ctx, params)
  if (path === '/sweep') return listSweep(ctx, params.get('cursor'))
  let match = /^\/dealers\/(d_[a-f0-9]{32})\/ledger$/.exec(path)
  if (match) return dealerLedger(ctx, match[1], params)
  match = /^\/orders\/([a-z0-9_]{1,64})$/.exec(path)
  if (match) return detail(ctx, await byId(ctx, match[1]))
  match = /^\/suppliers\/([a-z0-9_]{1,64})\/catalogue$/.exec(path)
  if (match) return catalogue(ctx, match[1], Number(params.get('page') || 1))
  match = /^\/suppliers\/([a-z0-9_]{1,64})\/topup\/([a-f0-9]{32})$/.exec(path)
  if (match) return topup(ctx, match[1], match[2])
  notFound()
}

async function writeAdmin(ctx, path, data) {
  if (path === '/shop') return saveShop(ctx, data)
  const shop = await getShop(ctx, true)
  requireThat(shop, 409, 'shop_required')
  switch (path) {
    case '/checks':
      return checks(ctx, shop)
    case '/treasury':
      return changeTreasury(ctx, data)
    case '/product':
      return product(ctx, data)
    case '/stock':
      return replenish(ctx, data)
    case '/migration':
      return migrateStock(ctx, data)
    case '/coupon':
      return coupon(ctx, data)
    case '/dealer':
      return createDealer(ctx, data)
    case '/supplier':
      return connect(ctx, data)
  }
  let match = /^\/products\/(p_[a-f0-9]{32})\/sync$/.exec(path)
  if (match) return syncStock(ctx, match[1])
  match = /^\/dealers\/([a-z0-9_]{1,64})\/status$/.exec(path)
  if (match) return dealerStatus(ctx, match[1], data)
  match = /^\/suppliers\/([a-z0-9_]{1,64})\/(import|topup)$/.exec(path)
  if (match)
    return match[2] === 'import' ? loadItem(ctx, match[1], data) : topup(ctx, match[1], data.reference, data)
  match = /^\/orders\/([a-z0-9_]{1,64})\/(refresh|ticket|deliver)$/.exec(path)
  if (!match) notFound()
  const row = await byId(ctx, match[1])
  if (match[2] === 'ticket') await reply(ctx, row, data, true)
  if (match[2] === 'deliver') await manualDelivery(ctx, row, data)
  if (match[2] === 'refresh') {
    if (row.verified != null) await checkSweep(ctx, row)
    await advance(ctx, row, true)
  }
  return { ok: true }
}

async function api(ctx, request, url) {
  const path = url.pathname
  const post = request.method === 'POST'
  requireThat(post || request.method === 'GET', 405, 'method_not_allowed')
  if (!post && path === '/api/shop' && url.search === '?summary=1')
    return json({ shop: await getShop(ctx), products: [] })
  if (post || !path.startsWith('/api/admin/')) requireThat(!url.search)
  if (post && ctx.demo)
    requireThat(
      ['/api/admin/activate', '/api/admin/login', '/api/admin/logout'].includes(path),
      403,
      'demo_only',
    )
  if (path === telegramEndpoint) {
    requireThat(post, 405, 'method_not_allowed')
    return json(await telegramWebhook(ctx, request))
  }
  if (path === '/api/peer' && post) {
    requireThat(!request.headers.get('origin') && !request.headers.get('sec-fetch-site'), 403, 'forbidden')
    await ready(ctx)
    return json(await peer(ctx, request, await bodyOf(request, 3000), deposit))
  }
  if (post) originCheck(request, url.origin)
  if (path.startsWith('/api/admin/')) {
    if (!post && path === '/api/admin/activation' && !url.search) return json(await activation(ctx))
    if (post && path === '/api/admin/activate') return json(await activate(ctx, await bodyOf(request, 1024)))
    if (post && path === '/api/admin/login') return login(ctx, await bodyOf(request, 1024))
    await authorize(ctx, request)
    const suffix = path.slice('/api/admin'.length)
    if (suffix === '/telegram' || suffix.startsWith('/telegram/')) {
      requireThat(!url.search)
      return json(await telegramSettings(ctx, suffix, post ? await bodyOf(request, 1024) : undefined))
    }
    if (!post) return json(await readAdmin(ctx, suffix, url.searchParams))
    const data = await bodyOf(request)
    if (suffix === '/logout') return logout(ctx)
    return json(await writeAdmin(ctx, suffix, data))
  }
  if (!post && path === '/api/shop') return json(await storefront(ctx))
  if (!['/api/orders', '/api/order', '/api/order/ticket', '/api/order/refresh'].includes(path)) notFound()
  if ((path === '/api/order') === post) throw new Problem(405, 'method_not_allowed')
  const hash = await buyerHash(request)
  await ready(ctx)
  const data = post ? await bodyOf(request, 4096) : {}
  if (path === '/api/orders') {
    webOnly(request)
    return json(await buyerView(ctx, await createOrder(ctx, request, hash, data)))
  }
  let row = await buyerOrder(ctx, hash)
  if (path === '/api/order/refresh') {
    webOnly(request)
    row = await advance(ctx, row)
  }
  if (path === '/api/order/ticket') {
    await reply(ctx, row, data)
    row = await buyerOrder(ctx, hash)
  }
  return json(await buyerView(ctx, row))
}

function errorResponse(error) {
  if (error instanceof Problem) return json({ error: error.code }, error.status)
  if (missingDatabase(error)) return json({ error: 'setup_required' }, 503)
  const message = String(error?.message)
  for (const [pattern, code, status] of [
    [/\bquota\b|thread_limit/, 'rate_limited', 429],
    [/shop_limit/, 'shop_limit', 409],
    [/stale_shop/, 'shop_paused', 409],
    [/stale_product/, 'price_changed', 409],
    [/out_of_stock/, 'out_of_stock', 409],
    [/invalid_coupon/, 'invalid_coupon', 409],
    [/insufficient_balance/, 'insufficient_balance', 409],
    [/stale_quote|UNIQUE constraint failed|inactive_dealer/, 'conflict', 409],
  ])
    if (pattern.test(message)) return json({ error: code }, status)
  return json({ error: 'unavailable' }, 503)
}

export async function handle(request, env, options = {}) {
  try {
    const url = new URL(request.url)
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Problem(400, 'https_required')
    }
    const ctx = { ...context(env, options), origin: url.origin }
    if (url.pathname.startsWith('/api/')) {
      if (options.setupError) {
        if (url.pathname === '/api/admin/dashboard') throw new Problem(401, 'unauthorized')
        if (url.pathname === '/api/admin/activation') throw options.setupError
        throw new Problem(503, 'setup_required')
      }
      return await api(ctx, request, url)
    }
    requireThat(request.method === 'GET' || request.method === 'HEAD', 405, 'method_not_allowed')
    const response = await page(ctx, url.pathname)
    return request.method === 'HEAD'
      ? new Response(null, { status: response.status, headers: response.headers })
      : response
  } catch (error) {
    options.onError?.(error)
    return errorResponse(error)
  }
}

export async function tick(env, options = {}) {
  const ctx = context(env, options)
  try {
    await ready(ctx)
  } catch (error) {
    if (missingDatabase(error) || error?.code === 'setup_required') return false
    throw error
  }
  const priority = Math.floor(nowOf(ctx) / 60000) % 5 === 0
  const handled =
    (priority && (await nextSweep(ctx, 600000))) ||
    (await nextDue(ctx)) ||
    (await nextSweep(ctx)) ||
    (await nextStock(ctx))
  await noteRun(ctx)
  return handled
}

export default {
  fetch(request, env) {
    return handle(request, env)
  },
  scheduled(_event, env, execution) {
    execution.waitUntil(tick(env))
  },
}
