import { STATES, validId, validProof } from './model.js'

export const failure = (code) => Object.assign(new Error(code), { code })
let serverClock

export function now() {
  if (!serverClock) return Date.now()
  return serverClock.time + Math.max(Date.now() - serverClock.at, performance.now() - serverClock.tick)
}

async function request(path, proof, data) {
  const headers = { Accept: 'application/json' }
  if (proof !== undefined) {
    if (!validProof(proof)) throw failure('missing')
    headers.Authorization = 'Bearer ' + proof
  }
  if (data !== undefined) headers['Content-Type'] = 'application/json'
  const controller = new AbortController()
  const cancel = setTimeout(() => controller.abort(), 20_000)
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
    if (!response.ok) {
      if (json?.error === 'open_in_browser') throw failure('telegram_blocked')
      throw failure(typeof json?.error === 'string' ? json.error : 'network')
    }
    return json
  } finally {
    clearTimeout(cancel)
  }
}

function readData(doc, id, type) {
  const node = doc.getElementById(id)
  if (node?.tagName !== 'SCRIPT' || node.type !== type) throw failure('network')
  return JSON.parse(node.textContent)
}

function listing(stockInfo, item) {
  const { id, stock, maxQuantity, emptyDescription } = stockInfo
  const { sku, name, category = '', description, offers } = item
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
    typeof offers.price !== 'string' ||
    !/^[1-9]\d{0,6}(?:\.\d{1,6})?$/.test(offers.price) ||
    (stock !== null && (!Number.isSafeInteger(stock) || stock < 0)) ||
    !Number.isSafeInteger(maxQuantity) ||
    maxQuantity < 1 ||
    maxQuantity > 10
  )
    throw failure('network')
  return {
    id,
    name,
    category,
    description: emptyDescription ? '' : description,
    price: offers.price,
    stock,
    maxQuantity,
  }
}

function pageShop(path, doc) {
  const data = readData(doc, 'store-data', 'application/json')
  const { time, shop, products } = data
  if (data.path !== path || !Number.isSafeInteger(time) || !Array.isArray(products)) throw failure('network')
  const detail = path !== '/'
  let items = []
  if (shop !== null) {
    if (
      typeof shop.open !== 'boolean' ||
      !['name', 'headline', 'notice', 'support'].every((k) => typeof shop[k] === 'string')
    ) {
      throw failure('network')
    }
    if (!detail || products.length) {
      const schema = readData(doc, 'store-schema', 'application/ld+json')
      if (schema['@type'] !== (detail ? 'Product' : 'ItemList')) throw failure('network')
      if (detail && products[0].id !== path.slice(3)) throw failure('network')
      items = detail ? [schema] : schema.itemListElement.map((entry) => entry.item)
    }
  }
  if (products.length !== items.length) throw failure('network')
  const result = products.map((info, i) => listing(info, items[i]))
  serverClock = { time, at: Date.now(), tick: performance.now() }
  return { shop, products: result }
}

export async function getShop(path = '/', doc = globalThis.document) {
  if (doc && (path === '/' || /^\/p\/[a-z0-9_]+$/.test(path))) {
    try {
      return pageShop(path, doc)
    } catch {}
  }
  const result = await request(/^\/order\/[a-z0-9_]+$/.test(path) ? '/api/shop?summary=1' : '/api/shop')
  if (!Array.isArray(result?.products) || !('shop' in result)) throw failure('network')
  return result
}

export async function requestOrder(receipt, action = 'read', body) {
  if (!validProof(receipt?.proof)) throw failure('missing')
  const routes = {
    read: ['/api/order'],
    create: ['/api/orders', body],
    check: ['/api/order/refresh', {}],
    ticket: ['/api/order/ticket', { body }],
  }
  const [path, data] = routes[action]
  const { order } = await request(path, receipt.proof, data)
  if (
    !validId(order?.id) ||
    !validId(order.productId) ||
    !STATES.includes(order.state) ||
    order.productId !== receipt.productId ||
    (receipt.id && receipt.id !== order.id) ||
    !Number.isSafeInteger(order.createdAt) ||
    !Number.isSafeInteger(order.accessUntil)
  ) {
    throw failure('mismatch')
  }
  return order
}
