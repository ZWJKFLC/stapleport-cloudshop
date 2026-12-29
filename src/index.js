import { collectionEstimate } from './collection-estimate.js'
import { collectionPolicy } from './collection-policy.js'
import { saveMarkets } from './markets.js'
import { merchantSettings } from './merchant/settings.js'
import { shopChanges } from './changes.js'
import { categories } from './categories.js'
import { costs } from './costs.js'
import { english } from './english.js'
import { upstream } from './upstream.js'
import { saveSale } from './sale.js'
import { bulkRedirects, redirects } from './redirects.js'
import { referralOrders, referrals } from './referrals.js'
import { discovery } from './discovery.js'
import { bulkProducts } from './bulk.js'
import { claimLoyalty, loyaltySettings } from './loyalty.js'
import { adminTeam, teamApi } from './team.js'
import { bodyOf, json, nowOf, Problem, requireThat } from './basic.js'
import { authorize, buyerHash, confirm, enableMicroRetail, login, logout, missingDatabase, ready, webOnly } from './auth.js'
import { nextApi, retryApi } from './digital-api.js'
import { beginFile, finishFile, grantDownload, listFiles, readDownload, removeFile, uploadPart } from './digital-files.js'
import {
  appearance,
  changeTreasury,
  coupon,
  getShop,
  migrateStock,
  product,
  replenish,
  saveShop,
  storefront,
} from './catalog.js'
import { createDealer, dealerDeposit, dealerStatus, peer } from './peer.js'
import { dealerLedger } from './ledger.js'
import { catalogue, connect, loadItem, nextStock, syncStock, topup } from './vendors.js'
import { advance, manualDelivery, nextDue } from './process.js'
import { createOrder, deposit, orderQuote } from './orders.js'
import { readInventory, writeInventory } from './inventory.js'
import { salesReport, ordersCsv } from './reports.js'
import { saveTiers } from './promotions.js'
import { nextAlert } from './telegram/alerts.js'
import { buyerOrder, buyerView, byId, dashboard, detail, orders, productInstructions, reply } from './views.js'
import { checkSweep, listSweep, nextSweep } from './settlement.js'
import { readArticles, saveArticle } from './articles.js'
import { readArticleEnglish, saveArticleEnglish } from './article-english.js'
import { readMedia, writeMedia, serveMedia } from './media.js'
import { page } from './pages.js'
import { checks, noteRun } from './checks.js'
import { endpoint as telegramEndpoint } from './telegram/api.js'
import { telegramSettings } from './telegram/settings.js'
import { telegramWebhook } from './telegram/webhook.js'
import { activate, activation } from './quick.js'
import { choosePaymentMode, paymentModePending } from './onboarding.js'

function context(env, options) {
  return {
    env,
    db: env.DB,
    quick: !!options.quick,
    executor: options.executor,
    walletClaim: options.walletClaim,
    demo: !!options.demo,
    clock: options.clock ?? options.payment?.now,
    payment: { ...options.payment, rpcUrl: env.SHOP_RPC_URL },
    payments: options.payments,
    vendorFetch: options.vendorFetch,
    fulfillmentFetch: options.fulfillmentFetch,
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
  if (path === '/inventory') return readInventory(ctx, params)
  if (path === '/media') return readMedia(ctx, params)
  if (path === '/articles') return readArticles(ctx)
  if (path.startsWith('/articles/')) return readArticles(ctx, path.slice('/articles/'.length))
  if (path === '/dashboard') return dashboard(ctx)
  if (path === '/orders') return orders(ctx, params)
  if (path === '/sweep') return listSweep(ctx, params.get('cursor'))
  let match = /^\/dealers\/(d_[a-f0-9]{32})\/ledger$/.exec(path)
  if (match) return dealerLedger(ctx, match[1], params)
  match = /^\/products\/(p_[a-f0-9]{32})\/instructions$/.exec(path)
  if (match) {
    requireThat(!params.size)
    return productInstructions(ctx, match[1])
  }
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
  const policy = /^\/collection\/policy\/(local|context|prepare|authorize|disable|enable)$/.exec(path)
  if (policy) return collectionPolicy(ctx, shop, policy[1], data)
  if (['/inventory/lookup', '/inventory/disable', '/inventory/restore'].includes(path))
    return writeInventory(ctx, path, data)
  switch (path) {
    case '/collection/estimate':
      return collectionEstimate(ctx, shop, data)
    case '/payment-markets':
      return saveMarkets(ctx, shop, data)
    case '/retail/minimum':
      return enableMicroRetail(ctx, data)
    case '/media':
      return writeMedia(ctx, data)
    case '/articles':
      return saveArticle(ctx, data)
    case '/sale':
      return saveSale(ctx, data)
    case '/tiers':
      return saveTiers(ctx, data)
    case '/checks':
      return checks(ctx, shop, data)
    case '/treasury':
      return changeTreasury(ctx, data)
    case '/products/bulk':
      return bulkProducts(ctx, data)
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
  match = /^\/dealers\/(d_[a-f0-9]{32})\/deposit$/.exec(path)
  if (match) return dealerDeposit(ctx, match[1], data, deposit)
  match = /^\/dealers\/([a-z0-9_]{1,64})\/status$/.exec(path)
  if (match) return dealerStatus(ctx, match[1], data)
  match = /^\/suppliers\/([a-z0-9_]{1,64})\/(import|topup)$/.exec(path)
  if (match)
    return match[2] === 'import' ? loadItem(ctx, match[1], data) : topup(ctx, match[1], data.reference, data)
  match = /^\/orders\/(o_[a-f0-9]{32})\/retry-api$/.exec(path)
  if (match) {
    await confirm(ctx, data.key)
    return { ok: true, ...await retryApi(ctx, match[1]) }
  }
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
  if (path.startsWith('/api/v1/upstream/')) return upstream(ctx, request, url)
  if (!post && path === '/api/shop' && url.search === '?summary=1')
    return json({ shop: await getShop(ctx), products: [] })
  if (post || (!path.startsWith('/api/admin/') && path !== '/api/team/tickets')) requireThat(!url.search)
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
  if (path === '/api/download') {
    requireThat(post, 405, 'method_not_allowed')
    webOnly(request)
    await ready(ctx, { payments: false })
    return readDownload(ctx, await bodyOf(request, 1024))
  }
  if (path.startsWith('/api/team/')) {
    requireThat(!ctx.demo, 403, 'demo_only')
    await ready(ctx)
    return teamApi(ctx, request, url)
  }
  if (path.startsWith('/api/admin/')) {
    if (!post && path === '/api/admin/activation' && !url.search) return json(await activation(ctx))
    if (post && path === '/api/admin/activate') return json(await activate(ctx, await bodyOf(request, 1024)))
    if (post && (path === '/api/admin/wallet/challenge' || path === '/api/admin/wallet/claim')) {
      requireThat(ctx.quick && ctx.walletClaim, 409, 'activation_unavailable')
      webOnly(request)
      return ctx.walletClaim(ctx, request, path.endsWith('/claim'), await bodyOf(request, 1024))
    }
    if (post && path === '/api/admin/login') return login(ctx, await bodyOf(request, 1024))
    await authorize(ctx, request, { payments: !path.startsWith('/api/admin/files') })
    const suffix = path.slice('/api/admin'.length)
    if (post && suffix === '/payment-mode')
      return json(await choosePaymentMode(ctx, await bodyOf(request, 1024)))
    if (!(suffix === '/dashboard' && !post) && !(suffix === '/logout' && post))
      requireThat(!(await paymentModePending(ctx)), 409, 'payment_mode_required')
    if (suffix === '/merchant-sweep') {
      requireThat(!ctx.demo, 403, 'demo_only')
      requireThat(!url.search)
      return json(await merchantSettings(ctx, post ? await bodyOf(request, 2048) : undefined))
    }
    if (suffix === '/files' || suffix.startsWith('/files/')) {
      requireThat(!ctx.demo, 403, 'demo_only')
      requireThat(!url.search)
      if (suffix === '/files')
        return json(post ? await beginFile(ctx, await bodyOf(request, 1024)) : await listFiles(ctx))
      requireThat(post, 405, 'method_not_allowed')
      const file = /^\/files\/(f_[a-f0-9]{32})\/(0|[1-9]\d{0,3}|finish|remove)$/.exec(suffix)
      if (!file) notFound()
      const [, id, action] = file
      if (action === 'finish' || action === 'remove') {
        requireThat(!Object.keys(await bodyOf(request, 1024)).length)
        return json(action === 'finish' ? await finishFile(ctx, id) : await removeFile(ctx, id))
      }
      return json(await uploadPart(ctx, id, Number(action), request))
    }
    if (suffix === '/changes') {
      requireThat(!post, 405, 'method_not_allowed')
      return json(await shopChanges(ctx, url.searchParams))
    }
    if (suffix === '/redirects/bulk') {
      requireThat(post, 405, 'method_not_allowed')
      return json(await bulkRedirects(ctx, await bodyOf(request, 256 * 1024)))
    }
    if (suffix === '/redirects') {
      requireThat(!url.search)
      return json(await redirects(ctx, post ? await bodyOf(request, 2048) : undefined))
    }
    if (suffix === '/referrals') {
      requireThat(!url.search)
      return json(await referrals(ctx, post ? await bodyOf(request, 1024) : undefined))
    }
    const report = /^\/referrals\/(r_[a-f0-9]{32})\/orders\.csv$/.exec(suffix)
    if (!post && report) return referralOrders(ctx, report[1], url.searchParams)
    if (suffix === '/categories') {
      requireThat(!url.search)
      return json(await categories(ctx, post ? await bodyOf(request, 12288) : undefined))
    }
    if (suffix === '/costs') {
      requireThat(!url.search)
      return json(await costs(ctx, post ? await bodyOf(request, 16384) : undefined))
    }
    if (suffix === '/article-english') {
      requireThat(post, 405, 'method_not_allowed')
      return json(await saveArticleEnglish(ctx, await bodyOf(request)))
    }
    if (suffix.startsWith('/article-english/')) {
      requireThat(!post, 405, 'method_not_allowed')
      requireThat(!url.search)
      return json(await readArticleEnglish(ctx, suffix.slice('/article-english/'.length)))
    }
    if (suffix === '/english') {
      requireThat(!url.search)
      return json(await english(ctx, post ? await bodyOf(request, 8192) : undefined))
    }
    if (suffix === '/discovery') {
      requireThat(!post, 405, 'method_not_allowed')
      requireThat(!url.search)
      return json(await discovery(ctx, url.origin))
    }
    if (suffix === '/appearance') {
      requireThat(!url.search)
      return json(await appearance(ctx, post ? await bodyOf(request, 512) : undefined))
    }
    if (suffix === '/loyalty') {
      requireThat(!ctx.demo, 403, 'demo_only')
      requireThat(!url.search)
      return json(await loyaltySettings(ctx, post ? await bodyOf(request, 4096) : undefined))
    }
    if (suffix === '/team' || suffix.startsWith('/team/')) {
      requireThat(!ctx.demo, 403, 'demo_only')
      return json(await adminTeam(ctx, suffix, url.searchParams, post ? await bodyOf(request, 4096) : undefined))
    }
    if (suffix === '/telegram' || suffix.startsWith('/telegram/')) {
      requireThat(!url.search)
      return json(await telegramSettings(ctx, suffix, post ? await bodyOf(request, 1024) : undefined))
    }
    if (!post && suffix.startsWith('/media/')) return serveMedia(ctx, request, url)
    if (!post && (suffix === '/reports' || suffix === '/reports/orders.csv')) {
      const coupon = request.headers.get('X-Report-Coupon')
      if (suffix === '/reports') return json(await salesReport(ctx, url.searchParams, coupon))
      return ordersCsv(ctx, url.searchParams, coupon)
    }
    if (!post) return json(await readAdmin(ctx, suffix, url.searchParams))
    const limit = suffix === '/product' || suffix === '/shop' ? 150 * 1024 : suffix === '/media' ? 90112 : undefined
    const data = await bodyOf(request, limit)
    if (suffix === '/logout') return logout(ctx)
    return json(await writeAdmin(ctx, suffix, data))
  }
  if (!post && path === '/api/shop') return json(await storefront(ctx))
  if (post && path === '/api/quote') {
    webOnly(request)
    await ready(ctx)
    return json(await orderQuote(ctx, await bodyOf(request, 4096)))
  }
  if (!['/api/orders', '/api/order', '/api/order/ticket', '/api/order/refresh', '/api/order/loyalty', '/api/order/download'].includes(path)) notFound()
  if ((path === '/api/order') === post) throw new Problem(405, 'method_not_allowed')
  const hash = await buyerHash(request)
  await ready(ctx)
  const data = post ? await bodyOf(request, 4096) : {}
  if (path === '/api/orders') {
    webOnly(request)
    return json(await buyerView(ctx, await createOrder(ctx, request, hash, data)))
  }
  let row = await buyerOrder(ctx, hash)
  if (path === '/api/order/download') {
    webOnly(request)
    requireThat(!Object.keys(data).length)
    return json(await grantDownload(ctx, row))
  }
  if (path === '/api/order/loyalty') {
    webOnly(request)
    requireThat(!Object.keys(data).length)
    return json(await claimLoyalty(ctx, row))
  }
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
    [/market_changed/, 'market_changed', 409],
    [/policy_inactive/, 'policy_inactive', 409],
    [/market_change_treasury/, 'market_change_treasury', 409],
    [/stale_shop/, 'shop_paused', 409],
    [/stale_product/, 'price_changed', 409],
    [/basket_unavailable/, 'basket_unavailable', 409],
    [/invalid_manual/, 'invalid_manual', 409],
    [/invalid_digital/, 'invalid_digital', 409],
    [/file_unavailable/, 'file_unavailable', 409],
    [/quantity_limit/, 'quantity_limit', 409],
    [/UNIQUE constraint failed: product_options.group_name/, 'variant_conflict', 409],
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
    if (url.pathname.startsWith('/media/')) {
      requireThat(!options.setupError, 503, 'setup_required')
      return await serveMedia(ctx, request, url)
    }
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
  const slot = Math.floor(nowOf(ctx) / 60000) % 5
  const handled =
    (slot === 0 && (await nextSweep(ctx, 600000))) ||
    (slot === 2 && (await nextApi(ctx))) ||
    (await nextDue(ctx)) ||
    (slot !== 2 && (await nextApi(ctx))) ||
    (await nextSweep(ctx)) ||
    (await nextStock(ctx))
  await noteRun(ctx)
  return handled || (await nextAlert(ctx))
}

export default {
  fetch(request, env) {
    return handle(request, env)
  },
  scheduled(_event, env, execution) {
    execution.waitUntil(tick(env))
  },
}
