import { legacyMarket, orderMarket } from './markets.js'

export const WEEK = 7 * 86400_000
export const BASKET = 'p_basket'
export const STATES = [
  'creating',
  'pending',
  'partial',
  'confirming',
  'paid',
  'procuring',
  'delivered',
  'expired',
  'review',
]
export const TERMINAL = new Set(['expired', 'review', 'delivered'])
export const validId = (id) => typeof id === 'string' && /^[a-z0-9_]{1,100}$/.test(id)
export const validBasketId = (id) => typeof id === 'string' && /^p_[a-f0-9]{32}$/.test(id)
export const validProof = (token) => typeof token === 'string' && /^wc_[a-f0-9]{64}$/.test(token)
export const digital = (method) => ['file', 'content', 'api'].includes(method)
export const takesAnswers = (method) => method === 'manual' || method === 'api'
const ticketPattern = /o_[a-f\d]{32}\.f_[a-f\d]{32}\.[1-9]\d{0,15}\.[a-f\d]{64}/
export const validTicket = (ticket) => typeof ticket === 'string' && ticket.length <= 256 &&
  ticketPattern.exec(ticket)?.[0] === ticket
const retailDecimals = 6
const retailScale = 10n ** BigInt(retailDecimals)
const floor = retailScale / 10n

export function validMedia(path, productId = null) {
  if (typeof path !== 'string') return false
  const owner = /^\/media\/(logo|p_[a-f0-9]{32})\/[a-f0-9]{32}\.png$/.exec(path)?.[1]
  return productId === null ? owner === 'logo' : owner !== 'logo' && owner === productId
}

function units(value, decimals = retailDecimals) {
  if (typeof value !== 'string' || value.length > 100 || !/^\d{1,78}(?:\.\d+)?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > decimals) return null
  return BigInt(whole + fraction.padEnd(decimals, '0'))
}

function decimal(value, decimals = retailDecimals) {
  const scale = 10n ** BigInt(decimals)
  const tail = String(value % scale)
    .padStart(decimals, '0')
    .replace(/0+$/, '')
  return String(value / scale) + (tail ? '.' + tail : '')
}

export function subtotal(price, quantity) {
  const value = units(price)
  if (value === null || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) return null
  return decimal(value * BigInt(quantity))
}

function retailUnits(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.\d{1,6})?$/.test(value) ? units(value) : null
}

export function validDue(value) {
  const amount = retailUnits(value)
  return amount !== null && amount >= floor && amount <= 10_000_000n * retailScale
}

export function validPricing({ price, tiers = [], sale }) {
  let previous = retailUnits(price)
  if (previous === null || previous < floor || previous > 1_000_000n * retailScale) return false
  if (sale !== undefined) {
    const regular = retailUnits(sale?.regularPrice)
    if (regular === null || regular <= previous || regular > 1_000_000n * retailScale) return false
    if (!Number.isSafeInteger(sale.endsAt) || sale.endsAt < 1 || sale.endsAt > 253402300799999) return false
  }
  if (!Array.isArray(tiers) || tiers.length > 9) return false
  let threshold = 1
  for (const tier of tiers) {
    const count = tier?.quantity
    const value = retailUnits(tier?.price)
    if (!Number.isInteger(count) || count <= threshold || count > 10) return false
    if (value === null || value >= previous || value * BigInt(count) < floor) return false
    threshold = count
    previous = value
  }
  return true
}

export function validBasketEntries(items) {
  if (!Array.isArray(items) || items.length > 10) return false
  const products = new Set()
  let total = 0
  for (const item of items) {
    if (!validBasketId(item?.productId) || products.has(item.productId)) return false
    if (!Number.isInteger(item.quantity) || item.quantity < 1) return false
    total += item.quantity
    if (total > 10) return false
    products.add(item.productId)
  }
  return true
}

export function validBasketItems(items) {
  return (
    validBasketEntries(items) &&
    items.length >= 2 &&
    items.every(
      ({ price, version }) => Number.isSafeInteger(version) && version >= 0 && validPricing({ price }),
    )
  )
}

export function localQuote(product, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maximum(product) || !validPricing(product))
    return null
  let unitPrice = product.price
  for (const tier of product.tiers ?? []) {
    if (tier.quantity > quantity) break
    unitPrice = tier.price
  }
  const amount = subtotal(unitPrice, quantity)
  const discount = decimal((units(product.price) - units(unitPrice)) * BigInt(quantity))
  return { amount, unitPrice, discount, tierDiscount: discount, couponDiscount: '0' }
}

function validDiscount(base, quantity, coupon, result) {
  const amount = retailUnits(result?.amount)
  const unitPrice = retailUnits(result?.unitPrice)
  const discount = retailUnits(result?.discount)
  const tier = retailUnits(result?.tierDiscount)
  const code = retailUnits(result?.couponDiscount)
  if ([base, amount, unitPrice, discount, tier, code].includes(null)) return false
  return (
    amount >= floor &&
    amount <= 10_000_000n * retailScale &&
    base === amount + discount &&
    base === unitPrice * BigInt(quantity) + tier &&
    discount === tier + code &&
    (coupon === undefined || (coupon ? code > 0n : code === 0n))
  )
}

export function basketTotals(items) {
  if (!validBasketEntries(items) || !items.length) return null
  let base = 0n
  let amount = 0n
  for (const row of items) {
    if (!validPricing({ price: row.price })) return null
    const quantity = BigInt(row.quantity)
    const line = retailUnits(row.amount)
    const original = retailUnits(row.price) * quantity
    if (line === null || line < floor || line > original || line % quantity) return null
    base += original
    amount += line
  }
  return { price: decimal(base), amount: decimal(amount), tierDiscount: decimal(base - amount) }
}

function matchingLines(items, expected) {
  if (!Array.isArray(items) || items.length < 2 || items.length > 10) return false
  if (expected && (!validBasketItems(expected) || items.length !== expected.length)) return false
  return items.every((row, i) => {
    if (typeof row?.name !== 'string' || !row.name || typeof row.variant !== 'string') return false
    if (!expected) return true
    const { productId, price, quantity } = expected[i]
    return row.productId === productId && row.quantity === quantity && row.price === price
  })
}

function validBasketResult(result, expected, coupon, original) {
  if (!matchingLines(result?.items, expected)) return false
  const totals = basketTotals(result.items)
  return (
    !!totals &&
    (original === undefined || original === totals.price) &&
    result.unitPrice === totals.amount &&
    validDiscount(retailUnits(totals.price), 1, coupon, result)
  )
}

export function validQuote({ productId, items, price, quantity, coupon, marketId }, result) {
  if (orderMarket(result)?.id !== (marketId ?? legacyMarket.id)) return false
  if (productId === BASKET) {
    return validBasketItems(items) && validBasketResult(result, items, !!coupon)
  }
  if (!validPricing({ price })) return false
  return validDiscount(retailUnits(subtotal(price, quantity)), quantity, !!coupon, result)
}

export function validBasketOrder(order, expected) {
  if (
    order?.productId !== BASKET ||
    order.quantity !== 1 ||
    typeof order.price !== 'string' ||
    !validBasketResult(order, expected?.items, expected && !!expected.coupon, order.price) ||
    (expected && order.amount !== expected.expectedAmount) ||
    !Array.isArray(order.codes)
  )
    return false
  const delivered = order.state === 'delivered'
  let count = 0
  for (const row of order.items) {
    if (!Array.isArray(row.codes) || row.codes.length !== (delivered ? row.quantity : 0)) return false
    if (row.instructions != null && (!delivered || typeof row.instructions !== 'string')) return false
    for (const code of row.codes) {
      if (typeof code !== 'string' || !code.trim() || code !== order.codes[count++]) return false
    }
  }
  return order.codes.length === count
}

export function validPaymentAmounts(order, market) {
  return !!market && validDue(order.amount) && units(order.received, market.decimals) !== null
}

export function paymentView(order, now) {
  const { state, address, expiresAt, accessUntil } = order
  const market = orderMarket(order)
  const amount = market && units(order.amount, market.decimals)
  const paid = market && units(order.received, market.decimals)
  const balance = amount === null || paid === null ? null : amount - paid
  const expired = !Number.isSafeInteger(expiresAt) || expiresAt <= now
  const locked = !Number.isSafeInteger(accessUntil) || accessUntil <= now
  const canPay =
    !locked &&
    !expired &&
    state === 'pending' &&
    paid === 0n &&
    validDue(order.amount) &&
    typeof address === 'string' &&
    /^0x(?!0{40}$)[0-9a-fA-F]{40}$/.test(address) &&
    address.toLowerCase() !== market.token.toLowerCase()
  const overdue = expired && ['creating', 'pending', 'partial'].includes(state)
  const short = balance !== null && balance > 0n && paid > 0n ? decimal(balance, market.decimals) : null
  const excess = balance !== null && balance < 0n ? decimal(-balance, market.decimals) : null
  const codes =
    !locked && state === 'delivered' && Array.isArray(order.codes)
      ? order.codes.filter((code) => typeof code === 'string' && !!code.trim())
      : []
  return { locked, overdue, canPay, short, excess, codes }
}

export function remainingTime(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':')
}

export function maximum(product) {
  const { stock, maxQuantity } = product
  if (!Number.isSafeInteger(maxQuantity) || (stock !== null && !Number.isSafeInteger(stock))) return 0
  return Math.max(0, Math.min(digital(product.fulfillment) ? 1 : 10, stock ?? 10, maxQuantity))
}

const groupKey = (name) => name?.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

export function sameGroup(a, b) {
  return !!a.group && groupKey(a.group) === groupKey(b.group)
}

export function filterProducts(products, category, query) {
  const words = query.trim().normalize('NFKC').toLowerCase().split(/\s+/)
  return products.filter((item) => {
    if (category !== null && (item.category || '') !== category) return false
    const text = [item.name, item.category, item.description, item.group, item.variant]
      .join(' ')
      .normalize('NFKC')
      .toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

const credential = /[a-f\d]{64}|VIP-[a-f\d]{20}|dj_[a-f\d]{32}|\b\d{5,16}:[a-z\d_-]{20,}/i
const unsafeFieldText = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u

export function validAnswer(value) {
  return (
    typeof value === 'string' &&
    value.trim().length <= 240 &&
    safeMessage(value) &&
    !credential.test(value) &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value)
  )
}

function validFieldLabel(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value === value.trim().normalize('NFC') && !unsafeFieldText.test(value) && !credential.test(value)
}

export function validManualFields(product) {
  if (product?.fields === undefined) return true
  const { fields, fulfillment, version, prompt, basket } = product
  if (!takesAnswers(fulfillment) || basket || prompt || !Number.isSafeInteger(version) || version < 0)
    return false
  if (!Array.isArray(fields) || !fields.length || fields.length > 5) return false
  const labels = new Set()
  for (const field of fields) {
    if (!validFieldLabel(field?.label, 48) || labels.has(field.label)) return false
    labels.add(field.label)
    const { type, required, options } = field
    if (!['text', 'textarea', 'select'].includes(type) || typeof required !== 'boolean') return false
    if (Object.keys(field).length !== (type === 'select' ? 4 : 3)) return false
    if (type === 'select') {
      if (!Array.isArray(options) || options.length < 2 || options.length > 10) return false
      if (new Set(options).size !== options.length || !options.every((option) => validFieldLabel(option, 32)))
        return false
    }
  }
  return true
}

export function validFieldValue(value) {
  return typeof value === 'string' && value.length <= 240 && !credential.test(value) &&
    !unsafeFieldText.test(value.replaceAll('\n', ''))
}

export function fieldAnswer({ type, required, options }, input) {
  if (typeof input !== 'string') return null
  const value = input.trim().replace(/\r\n?/g, '\n')
  if (!value) return required ? null : ''
  if (!validFieldValue(value)) return null
  if (type === 'select') return options.includes(value) ? value : null
  if (type === 'text' && (value.length > 80 || value.includes('\n'))) return null
  return value
}

export function validOrderAnswers({ answers, answer, fulfillment, prompt }) {
  if (digital(fulfillment) && fulfillment !== 'api' && (answer !== undefined || prompt)) return false
  if (answers === undefined) return true
  if (!takesAnswers(fulfillment) || answer !== undefined || prompt) return false
  if (!Array.isArray(answers) || !answers.length || answers.length > 5) return false
  return answers.every((item) => validFieldLabel(item?.label, 48) && validFieldValue(item.value))
}

export function safeMessage(body, codes = []) {
  const trimmed = body.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length <= 800 &&
    !/(?:wc_|admin_)[a-f\d]{64}/i.test(trimmed) &&
    !/#download=/i.test(trimmed) && !ticketPattern.test(trimmed) &&
    !/VIP-[a-f\d]{20}/i.test(trimmed) &&
    !codes.some((code) => code.length > 0 && trimmed.includes(code))
  )
}

export function pollDelay(failures) {
  return 15_000 * 2 ** Math.min(3, failures)
}

export function inTelegram(scope = globalThis) {
  const { location, navigator, document, webkit, Telegram, TelegramWebviewProxy } = scope
  const blocked = Boolean(
    TelegramWebviewProxy ||
    webkit?.messageHandlers?.TelegramWebviewProxy ||
    Telegram?.WebApp?.initData ||
    /telegram|tgwebview|tg-ios|tg-android/i.test(navigator?.userAgent ?? '') ||
    /^https:\/\/web\.telegram\.org(?:\/|$)/i.test(document?.referrer ?? '') ||
    /(?:^|[#?&])tgwebapp/i.test((location?.search || '') + (location?.hash || '')),
  )
  try {
    if (blocked) scope.sessionStorage?.setItem('cloudshop:telegram', '1')
    return blocked || scope.sessionStorage?.getItem('cloudshop:telegram') === '1'
  } catch {
    return blocked
  }
}
