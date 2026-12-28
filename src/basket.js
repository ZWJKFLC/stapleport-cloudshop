import { saleFields, saleJoin, salePrice } from './sale.js'
import { all, amount, integer, retailPrice, requireThat, safeId, unseal } from './basic.js'
import { decodeCodes } from './catalog.js'
import { quoteSubtotal } from './promotions.js'

export const BASKET = 'p_basket'
export const isBasket = (row) => row.origin === 'local' && row.product === null

function lineInput(ctx, item) {
  requireThat(item && typeof item === 'object')
  const productId = safeId(item.productId)
  requireThat(/^p_[0-9a-f]{32}$/.test(productId))
  return {
    productId,
    quantity: integer(item.quantity, 1, 10),
    version: integer(item.version, 0, Number.MAX_SAFE_INTEGER),
    price: retailPrice(ctx, item.price),
  }
}

export function basketInput(ctx, data) {
  const { items } = data
  requireThat(data.productId === BASKET && data.price == null && data.quantity == null &&
    data.version == null && data.answer == null && Array.isArray(items) && items.length >= 2 && items.length <= 10)
  const lines = items.map((item) => lineInput(ctx, item))
  requireThat(new Set(lines.map((l) => l.productId)).size === lines.length)
  requireThat(lines.reduce((n, l) => n + l.quantity, 0) <= 10, 409, 'quantity_limit')
  return { product: null, quantity: 1, items: lines, price: lines.reduce((n, l) => n + l.price * l.quantity, 0) }
}

export function sameBasket(row, terms) {
  if (!isBasket(row) || !terms.items) return false
  const saved = JSON.parse(row.reference)
  return saved.length === terms.items.length && saved.every((line, i) => {
    const item = terms.items[i]
    return item.productId === line.productId && item.quantity === line.quantity &&
      item.version === line.version && item.price === line.price
  })
}

function display(item) {
  return {
    productId: item.product,
    name: item.name,
    variant: item.variant ?? '',
    quantity: item.qty,
    price: amount(item.price),
    amount: amount(item.amount),
  }
}

export async function quoteBasket(ctx, terms, shop) {
  const rows = await all(ctx.db, `SELECT p.id AS product,p.name,p.price,p.updated,p.origin,p.stock,p.stock_issue,${saleFields},
    x.variant,x.quantity_limit,m.prompt,json_extract(j.value,'$.quantity') AS qty,
    coalesce((SELECT price FROM product_tiers t WHERE t.product=p.id AND t.active=1
      AND t.quantity<=json_extract(j.value,'$.quantity') AND t.price<p.price
      ORDER BY t.quantity DESC LIMIT 1),p.price) AS unit
    FROM json_each(?) j CROSS JOIN products p ON p.id=json_extract(j.value,'$.productId')
    LEFT JOIN product_options x ON x.product=p.id LEFT JOIN manual_products m ON m.product=p.id
    ${saleJoin}
    WHERE p.active=1 ORDER BY j.key`, JSON.stringify(terms.items))
  requireThat(rows.length === terms.items.length, 409, 'basket_unavailable')
  let subtotal = 0
  const lines = rows.map((row, i) => {
    const item = terms.items[i]
    requireThat(row.origin === 'local' && row.prompt == null, 409, 'basket_unavailable')
    row.price = salePrice(row, terms.now)
    row.unit = Math.min(row.unit, row.price)
    requireThat(row.product === item.productId && row.price === item.price && row.updated === item.version,
      409, 'price_changed')
    requireThat(item.quantity <= (row.quantity_limit ?? 10), 409, 'quantity_limit')
    requireThat(!row.stock_issue && row.stock >= item.quantity, 409, 'out_of_stock')
    row.amount = item.quantity * row.unit
    subtotal += row.amount
    return { ...item, amount: row.amount }
  })
  const quote = await quoteSubtotal(ctx, null, subtotal, terms.price - subtotal, subtotal, terms.coupon)
  requireThat(terms.expected == null || quote.amount === terms.expected, 409, 'price_changed')
  const p = {
    id: null, name: '购物车 · ' + rows.length + ' 款商品', price: terms.price, origin: 'local',
    sku: null, cost: null, currency: null, supplier: null, upstream: null, updated: null,
  }
  return { p, shop, quote, items: rows.map(display), choices: JSON.stringify(lines) }
}

export async function basketItems(ctx, row, buyer = false) {
  const delivered = buyer && row.state === 'delivered' && row.verified != null
  const lines = await all(ctx.db,
    `SELECT product,name,variant,qty,price,amount${delivered ? ',instructions' : ''}
      FROM cart_lines WHERE order_id=? ORDER BY position`, row.id)
  requireThat(lines.length >= 2 && lines.length <= 10, 503, 'unavailable')
  if (!buyer) return lines.map(display)
  const cards = delivered ? await all(ctx.db,
    `SELECT product,fingerprint,sealed FROM codes WHERE owner=? AND state='sent' ORDER BY product,seq LIMIT 11`,
    row.id) : []
  if (delivered) requireThat(cards.length === lines.reduce((n, l) => n + l.qty, 0), 503, 'unavailable')
  return Promise.all(lines.map(async (line) => ({
    ...display(line),
    codes: delivered ? await decodeCodes(ctx, cards.filter((c) => c.product === line.product), line.product, line.qty) : [],
    ...(line.instructions && { instructions: await unseal(ctx, 'instructions:' + line.product, line.instructions) }),
  })))
}
