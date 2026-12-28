import {
  BASKET,
  STATES,
  sameGroup,
  validBasketItems,
  validBasketId,
  validBasketOrder,
  validId,
  validManualFields,
  validMedia,
  validOrderAnswers,
  validPaymentAmounts,
  validPricing,
  validProof,
  validQuote,
} from './model.js'
import { legacyMarket, orderMarket, sameMarket, validMarketId, validMarkets } from './markets.js'
import { referralId } from './referral.js'
import { catalogRoute } from './ui.js'

export const failure = (code) => Object.assign(new Error(code), { code })
let serverClock

export function now() {
  if (!serverClock) return Date.now()
  return serverClock.time + Math.max(Date.now() - serverClock.at, performance.now() - serverClock.tick)
}

async function request(path, proof, data, signal) {
  if (signal?.aborted) throw failure('cancelled')
  const headers = { Accept: 'application/json' }
  if (proof !== undefined) {
    if (!validProof(proof)) throw failure('missing')
    headers.Authorization = 'Bearer ' + proof
  }
  if (data !== undefined) headers['Content-Type'] = 'application/json'
  const controller = new AbortController()
  const abort = () => controller.abort()
  const cancel = setTimeout(abort, 20_000)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const started = performance.now()
    const response = await fetch(path, {
      method: data === undefined ? 'GET' : 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
      headers,
      body: JSON.stringify(data),
    })
    const stamp = Date.parse(response.headers.get('Date'))
    if (Number.isFinite(stamp)) {
      const tick = performance.now()
      serverClock = { time: stamp + 1000 + tick - started, at: Date.now(), tick }
    }
    const json = await response.json()
    if (controller.signal.aborted) throw failure('cancelled')
    if (!response.ok) {
      if (json?.error === 'open_in_browser') throw failure('telegram_blocked')
      throw failure(typeof json?.error === 'string' ? json.error : 'network')
    }
    return json
  } finally {
    clearTimeout(cancel)
    signal?.removeEventListener('abort', abort)
  }
}

export async function requestLoyalty(receipt, signal) {
  if (!validProof(receipt?.proof)) throw failure('missing')
  const data = await request('/api/order/loyalty', receipt.proof, {}, signal)
  const { code, name, percent } = data || {}
  if (
    typeof code !== 'string' ||
    !/^VIP-[A-F0-9]{20}$/.test(code) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 32 ||
    /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(name) ||
    typeof percent !== 'string' ||
    !/^(?:0|[1-9]\d?)(?:\.\d{1,2})?$/.test(percent) ||
    Number(percent) <= 0
  )
    throw failure('mismatch')
  return { code, name, percent }
}

function readData(doc, id, type) {
  const node = doc.getElementById(id)
  if (node?.tagName !== 'SCRIPT' || node.type !== type) throw failure('network')
  return JSON.parse(node.textContent)
}

function validStock(product) {
  if (!product) return false
  const { stock, stockDisplay = 'exact', stockBand } = product
  if (!['exact', 'status', 'range', 'hidden'].includes(stockDisplay)) return false
  if (stock !== null && (!Number.isSafeInteger(stock) || stock < 0)) return false
  if (stockDisplay !== 'exact' && stock !== null && stock !== 0) return false
  if (stockBand === undefined) return true
  return stockDisplay === 'range' && stock === null && ['low', 'medium', 'high'].includes(stockBand)
}

function listing(stockInfo, item) {
  const { id, stock, maxQuantity, emptyDescription } = stockInfo
  const { sku, name, category = '', description, offers } = item
  const { fulfillment, rank, version, tiers, sale } = stockInfo
  const labels = ['group', 'variant', 'seoTitle', 'seoDescription', 'prompt']
  if (
    item['@type'] !== 'Product' ||
    !validId(id) ||
    sku !== id ||
    typeof name !== 'string' ||
    !name ||
    typeof category !== 'string' ||
    typeof description !== 'string' ||
    typeof emptyDescription !== 'boolean' ||
    offers?.priceCurrency !== 'USDT' ||
    !validPricing({ price: offers.price, tiers, sale }) ||
    !validStock(stockInfo) ||
    (fulfillment !== undefined && !['manual', 'auto'].includes(fulfillment)) ||
    (rank !== undefined && (!Number.isInteger(rank) || rank < 0 || rank > 9999)) ||
    (version !== undefined && (!Number.isSafeInteger(version) || version < 0)) ||
    !validManualFields(stockInfo) ||
    labels.some((key) => Object.hasOwn(stockInfo, key) && typeof stockInfo[key] !== 'string') ||
    !Number.isSafeInteger(maxQuantity) ||
    maxQuantity < 1 ||
    maxQuantity > 10
  )
    throw failure('network')
  const product = {
    id,
    name,
    category,
    description: emptyDescription ? '' : description,
    price: offers.price,
    stock,
    maxQuantity,
  }
  for (const key of [...labels, 'rank', 'version', 'fulfillment', 'stockDisplay', 'stockBand', 'fields']) {
    if (Object.hasOwn(stockInfo, key)) product[key] = stockInfo[key]
  }
  if (validMedia(stockInfo.image, id)) {
    product.image = stockInfo.image
    if (typeof stockInfo.imageAlt === 'string') product.imageAlt = stockInfo.imageAlt
  }
  if (stockInfo.basket === true) product.basket = true
  if (sale) product.sale = { regularPrice: sale.regularPrice, endsAt: sale.endsAt }
  if (tiers) product.tiers = tiers.map(({ quantity, price }) => ({ quantity, price }))
  return product
}

function listingUrl(value, path) {
  const url = new URL(value)
  return url.href === (globalThis.location?.origin ?? url.origin) + path
}

function pageShop(path, doc, { english, id }) {
  const data = readData(doc, 'store-data', 'application/json')
  const { time, shop, products } = data
  if (data.path !== path || !Number.isSafeInteger(time) || !Array.isArray(products)) throw failure('network')
  const detail = !!id
  if (english && (!products.length || new Set(products.map((p) => p.id)).size !== products.length))
    throw failure('network')
  let items = []
  if (shop !== null) {
    if (!validMarkets(shop?.markets)) throw failure('market_unavailable')
    if (
      typeof shop.open !== 'boolean' ||
      !['name', 'headline', 'notice', 'support'].every((k) => typeof shop[k] === 'string')
    ) {
      throw failure('network')
    }
    if (products.length) {
      const schema = readData(doc, 'store-schema', 'application/ld+json')
      if (schema['@type'] !== (detail ? 'Product' : 'ItemList')) throw failure('network')
      if (detail && products[0].id !== id) throw failure('network')
      if (english && !listingUrl(schema.url, path)) throw failure('network')
      items = detail
        ? [schema, ...(schema.isVariantOf?.hasVariant ?? [])]
        : schema.itemListElement.map((entry) => entry.item)
    }
  }
  if (products.length !== items.length) throw failure('network')
  const result = products.map((info, i) => listing(info, items[i]))
  if (english && result.some((p, i) =>
    !validBasketId(p.id) || !Number.isSafeInteger(p.version) || p.fulfillment === 'manual' ||
    p.prompt || !listingUrl(items[i].url, '/en/p/' + p.id)
  )) throw failure('network')
  if (detail && result.length > 1 && result.some((p) => !sameGroup(result[0], p)))
    throw failure('network')
  serverClock = { time, at: Date.now(), tick: performance.now() }
  return { shop, products: result }
}

export async function getShop(path = globalThis.location?.pathname ?? '/', doc = globalThis.document) {
  const route = catalogRoute(path)
  if (doc && route) {
    try {
      return pageShop(path, doc, route)
    } catch (error) {
      if (error?.code === 'market_unavailable') throw error
    }
  }
  if (route?.english) throw failure('translation')
  const order = /^\/order\/[a-z0-9_]{1,64}$/.test(path)
  if (!route && !order && path !== '/orders' && path !== '/basket') throw failure('not_found')
  const result = await request(order ? '/api/shop?summary=1' : '/api/shop')
  if (!Array.isArray(result?.products) || !('shop' in result)) throw failure('network')
  if (!validMarkets(result.shop?.markets)) throw failure('market_unavailable')
  if (result.products.some((p) =>
    !validStock(p) || !validManualFields(p) || (p.sale !== undefined && !validPricing(p))
  ))
    throw failure('network')
  return result
}

export async function requestQuote({ productId, price, quantity, coupon, items, marketId }, version) {
  const input = { productId }
  if (marketId !== undefined) {
    if (!validMarketId(marketId)) throw failure('invalid_market')
    input.marketId = marketId
  }
  if (productId === BASKET) {
    if (!validBasketItems(items)) throw failure('basket_unavailable')
    input.items = items.map(({ productId, quantity, price, version }) => ({
      productId, quantity, price, version,
    }))
  } else {
    input.price = price
    input.quantity = quantity
    if (Number.isSafeInteger(version)) input.version = version
  }
  if (coupon) input.coupon = coupon
  const result = await request('/api/quote', undefined, input)
  if (orderMarket(result)?.id !== (marketId ?? legacyMarket.id)) throw failure('market_changed')
  if (!validQuote(input, result)) throw failure('invalid_quote')
  return result
}

function matchesReceiptMarket(receipt, market, action) {
  const matches = (value) => typeof value === 'string' ? value === market.id : sameMarket(market, value)
  const selected = receipt.market ?? receipt.marketId
  if (receipt.id !== null) return selected === undefined || matches(selected)
  if (matches(selected ?? legacyMarket)) return true
  return action === 'read' && Array.isArray(receipt.priorMarkets) && receipt.priorMarkets.some(matches)
}

export async function requestOrder(receipt, action = 'read', body) {
  if (!validProof(receipt?.proof)) throw failure('missing')
  const routes = {
    read: ['/api/order'],
    create: ['/api/orders', body],
    check: ['/api/order/refresh', {}],
    ticket: ['/api/order/ticket', { body }],
  }
  const [path, input] = routes[action]
  const data = action === 'create' ? { ...input, referral: referralId() } : input
  const { order } = await request(path, receipt.proof, data)
  const market = orderMarket(order)
  if (
    !validId(order?.id) ||
    !market ||
    (order.market !== undefined && !validPaymentAmounts(order, market)) ||
    !matchesReceiptMarket(receipt, market, action) ||
    (action === 'create' && market.id !== (input.marketId ?? legacyMarket.id)) ||
    (action === 'create' && input.marketId && input.expectedAmount !== order.amount) ||
    !validId(order.productId) ||
    !STATES.includes(order.state) ||
    !validOrderAnswers(order) ||
    order.productId !== receipt.productId ||
    (order.productId === BASKET && !validBasketOrder(order, action === 'create' ? body : undefined)) ||
    (receipt.id && receipt.id !== order.id) ||
    !Number.isSafeInteger(order.createdAt) ||
    !Number.isSafeInteger(order.accessUntil)
  ) {
    throw failure('mismatch')
  }
  if (order.market !== undefined) order.market = market
  return order
}
