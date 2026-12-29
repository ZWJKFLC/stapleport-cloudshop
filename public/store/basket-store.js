import { failure } from './api.js'
import { localQuote, validBasketEntries, validBasketId } from './model.js'

export const basketKey = 'cloudshop:basket:v1'
export const basketEvent = 'cloudshop:basket'
export const basketCount = (entries) => entries.reduce((total, item) => total + item.quantity, 0)
export const sameSelection = (a, b) =>
  a.length === b.length &&
  a.every((item, i) => item.productId === b[i]?.productId && item.quantity === b[i].quantity)

export function eligible(product) {
  return (
    product?.basket === true &&
    validBasketId(product.id) &&
    (product.fulfillment === undefined || product.fulfillment === 'auto') &&
    !product.prompt &&
    Number.isSafeInteger(product.version) &&
    product.version >= 0
  )
}

const selection = (items) => items.map(({ productId, quantity }) => ({ productId, quantity }))

export function readBasket() {
  let raw
  try {
    raw = localStorage.getItem(basketKey)
  } catch {
    throw failure('storage')
  }
  if (!raw || raw.length > 4096) return []
  try {
    const entries = JSON.parse(raw)
    return validBasketEntries(entries) ? selection(entries) : []
  } catch {
    return []
  }
}

export function updateBasket(before, after) {
  if (!validBasketEntries(after)) throw failure('basket_limit')
  if (!sameSelection(before, readBasket())) throw failure('basket_changed')
  const raw = after.length ? JSON.stringify(selection(after)) : null
  try {
    if (raw === null) localStorage.removeItem(basketKey)
    else localStorage.setItem(basketKey, raw)
    if (localStorage.getItem(basketKey) !== raw) throw failure('storage')
  } catch {
    throw failure('storage')
  }
  window.dispatchEvent?.(new Event(basketEvent))
}

export function addProduct(product, quantity) {
  if (!eligible(product)) throw failure('basket_unavailable')
  if (!Number.isInteger(quantity) || quantity < 1) throw failure('basket_quantity')
  const entries = readBasket()
  const current = entries.find((item) => item.productId === product.id)
  const count = (current?.quantity ?? 0) + quantity
  if (!localQuote(product, count)) throw failure('basket_quantity')
  const item = { productId: product.id, quantity: count }
  const next = current ? entries.map((entry) => (entry === current ? item : entry)) : [...entries, item]
  updateBasket(entries, next)
}
