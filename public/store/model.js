export const WEEK = 7 * 86400_000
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
export const validProof = (token) => typeof token === 'string' && /^wc_[a-f0-9]{64}$/.test(token)
const wei = 10n ** 18n

function units(value) {
  if (typeof value !== 'string' || !/^\d{1,78}(?:\.\d{1,18})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * wei + BigInt(fraction.padEnd(18, '0'))
}

function decimal(value) {
  const tail = String(value % wei)
    .padStart(18, '0')
    .replace(/0+$/, '')
  return String(value / wei) + (tail ? '.' + tail : '')
}

export function subtotal(price, quantity) {
  const value = units(price)
  if (value === null || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) return null
  return decimal(value * BigInt(quantity))
}

export function paymentView(order, now) {
  const { state, address, expiresAt, accessUntil } = order
  const amount = units(order.amount)
  const paid = units(order.received)
  const balance = amount === null || paid === null ? null : amount - paid
  const expired = !Number.isSafeInteger(expiresAt) || expiresAt <= now
  const locked = !Number.isSafeInteger(accessUntil) || accessUntil <= now
  const canPay =
    !locked &&
    !expired &&
    state === 'pending' &&
    paid === 0n &&
    amount >= wei &&
    /^[1-9]\d{0,7}(?:\.\d{1,6})?$/.test(order.amount) &&
    amount <= 10_000_000n * wei &&
    typeof address === 'string' &&
    /^0x(?!0{40}$)[0-9a-fA-F]{40}$/.test(address)
  const overdue = expired && ['creating', 'pending', 'partial'].includes(state)
  const short = balance !== null && balance > 0n && paid > 0n ? decimal(balance) : null
  const excess = balance !== null && balance < 0n ? decimal(-balance) : null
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
  return Math.max(0, Math.min(10, stock ?? 10, maxQuantity))
}

export function filterProducts(products, category, query) {
  const words = query.trim().normalize('NFKC').toLowerCase().split(/\s+/)
  return products.filter((item) => {
    if (category !== null && (item.category || '') !== category) return false
    const text = [item.name, item.category, item.description].join(' ').normalize('NFKC').toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

export function safeMessage(body, codes = []) {
  const trimmed = body.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length <= 800 &&
    !/(?:wc_|admin_)[a-f\d]{64}/i.test(trimmed) &&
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
