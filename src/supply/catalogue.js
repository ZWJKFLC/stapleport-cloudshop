import { client } from './transport.js'
import { currencyOf, identifier, productKeys, requireValue, units } from './values.js'

const pageSize = 20

function text(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

function clipped(value, limit) {
  return value
    .slice(0, limit)
    .replace(/[\ud800-\udbff]$/, '')
    .trim()
}

function productName(title) {
  if (typeof title === 'string') return text(title)
  if (!title || typeof title !== 'object' || Array.isArray(title)) return ''
  for (const locale of ['zh-CN', 'zh', 'en', 'zh-TW', ...Object.keys(title)]) {
    const value = text(title[locale])
    if (value) return value
  }
  return ''
}

function isAutomatic(product) {
  if (product?.is_active !== true || product.fulfillment_type !== 'auto') return false
  const schema = product.manual_form_schema
  if (schema == null) return true
  if (typeof schema !== 'object') return false
  return Object.keys(schema).every(
    (key) => key === 'fields' && Array.isArray(schema.fields) && !schema.fields.length,
  )
}

function unpack(product, currency) {
  if (!isAutomatic(product)) return []
  const productId = identifier(product.id)
  const title = productName(product.title)
  requireValue(productId && title && Array.isArray(product.skus))
  requireValue(product.currency == null || currencyOf(product.currency) === currency, 'currency_mismatch')
  const items = []
  for (const sku of product.skus) {
    if (sku?.is_active !== true) continue
    const skuId = identifier(sku.id)
    const quantity = sku.stock_quantity
    requireValue(skuId && Number.isSafeInteger(quantity) && quantity >= -1)
    if (sku.stock_status != null) {
      const allowed =
        quantity === -1 ? ['unlimited'] : quantity === 0 ? ['out_of_stock'] : ['low_stock', 'in_stock']
      requireValue(allowed.includes(sku.stock_status))
    }
    requireValue(sku.currency == null || currencyOf(sku.currency) === currency, 'currency_mismatch')
    if (units(sku.price_amount) === 0n) continue
    const skuCode = clipped(text(sku.sku_code), 32)
    const suffix = product.skus.length > 1 ? ' · ' + (skuCode || skuId) : ''
    const name = clipped(title, 80 - suffix.length) + suffix
    items.push({
      productId,
      skuId,
      name,
      price: sku.price_amount,
      stock: quantity === -1 ? null : quantity,
      currency,
    })
    requireValue(items.length <= 500, 'supplier_catalogue_too_large')
  }
  return items
}

async function account(request) {
  const ping = await request('/ping', 32768)
  requireValue(
    ping.protocol_version == null || ping.protocol_version === '1.0',
    'unsupported_supplier_protocol',
  )
  const currency = currencyOf(ping.currency)
  if (ping.balance != null) units(ping.balance)
  return { currency, balance: ping.balance ?? null }
}

export async function catalogue(supplier, options = {}) {
  const page = options?.page ?? 1
  requireValue(Number.isSafeInteger(page) && page >= 1 && page <= 100000, 'invalid_page')
  const request = client(supplier, options)
  const [wallet, response] = await Promise.all([
    account(request),
    request('/products?page=' + page + '&page_size=' + pageSize, 1048576),
  ])
  const size = response.page_size ?? pageSize
  requireValue(Number.isSafeInteger(size) && size > 0 && size <= 200)
  requireValue(response.page == null || response.page === page)
  requireValue(Array.isArray(response.items) && response.items.length <= size)
  requireValue(Number.isSafeInteger(response.total) && response.total >= response.items.length)
  const items = []
  const ids = new Set()
  for (const product of response.items) {
    for (const item of unpack(product, wallet.currency)) {
      requireValue(!ids.has(item.skuId))
      ids.add(item.skuId)
      items.push(item)
      requireValue(items.length <= 500, 'supplier_catalogue_too_large')
    }
  }
  return { ...wallet, items, page, hasMore: page * size < response.total }
}

export async function checkedQuote(request, input) {
  const { productId, skuId } = productKeys(input)
  const [wallet, data] = await Promise.all([account(request), request('/products/' + productId, 262144)])
  requireValue(identifier(data.product?.id) === productId, 'product_mismatch')
  const matches = unpack(data.product, wallet.currency).filter((item) => item.skuId === skuId)
  requireValue(matches.length === 1, 'sku_unavailable')
  return { ...matches[0], balance: wallet.balance }
}

export async function quote(supplier, input, options = {}) {
  return checkedQuote(client(supplier, options), input)
}
