import { failure, now, requestOrder } from './api.js'
import {
  BASKET,
  digital,
  WEEK,
  validBasketItems,
  validDue,
  validFieldValue,
  validId,
  validProof,
  TERMINAL,
  STATES,
  inTelegram,
} from './model.js'
import { readReceiptFile } from './receipt-file.js'
import { legacyMarket, marketErrors, orderMarket, publicMarket, sameMarket, validMarketId } from './markets.js'

const prefix = 'cloudshop:buyer:v1:'
const keyOf = (receipt) => prefix + (receipt.id ? 'order:' + receipt.id : 'draft:' + receipt.productId)
const rejected = new Set([
  'bad_request',
  'basket_unavailable',
  'invalid_answer',
  'invalid_coupon',
  ...marketErrors,
  'not_found',
  'shop_paused',
  'out_of_stock',
  'price_changed',
  'quantity_limit',
  'telegram_blocked',
])
const pending = new Map()

const marketKey = (value) => typeof value === 'string' ? value : value.id

function validPriorMarkets({ id, market, marketId, priorMarkets }) {
  if (priorMarkets === undefined) return true
  if (id !== null || !Array.isArray(priorMarkets) || !priorMarkets.length ||
      !priorMarkets.every((item) => validMarketId(item) || publicMarket(item))) return false
  const ids = priorMarkets.map(marketKey)
  ids.push(market?.id ?? marketId ?? legacyMarket.id)
  return new Set(ids).size === ids.length
}

function valid(receipt) {
  return (
    validProof(receipt?.proof) &&
    (receipt.market === undefined || !!publicMarket(receipt.market)) &&
    (receipt.marketId === undefined || validMarketId(receipt.marketId)) &&
    !(receipt.market && receipt.marketId) && validPriorMarkets(receipt) &&
    validId(receipt.productId) &&
    Number.isSafeInteger(receipt.createdAt) &&
    Number.isSafeInteger(receipt.accessUntil) &&
    receipt.accessUntil > receipt.createdAt &&
    (receipt.id === null || (validId(receipt.id) && STATES.includes(receipt.state)))
  )
}

function read(key) {
  let raw
  try {
    raw = localStorage.getItem(key)
  } catch {
    throw failure('storage')
  }
  if (!raw) return null
  let record
  try {
    record = JSON.parse(raw)
  } catch {
    return null
  }
  if (!valid(record) || keyOf(record) !== key) return null
  if (record.accessUntil > now()) return record
  try {
    localStorage.removeItem(key)
  } catch {}
  return null
}

function save(record) {
  if (!valid(record)) throw failure('mismatch')
  const key = keyOf(record)
  const text = JSON.stringify(record)
  try {
    if (localStorage.getItem(key) !== text) localStorage.setItem(key, text)
    if (localStorage.getItem(key) !== text) throw failure('storage')
  } catch {
    throw failure('storage')
  }
}

function clearDraft(draft) {
  try {
    const key = keyOf(draft)
    if (!draft.id && read(key)?.proof === draft.proof) localStorage.removeItem(key)
  } catch {}
}

export function findReceipt(id) {
  return validId(id) ? read(keyOf({ id })) : null
}

export function receipts() {
  const list = []
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      const receipt = read(key)
      if (receipt) list.push(receipt)
    }
  } catch {
    throw failure('storage')
  }
  const finalized = new Set(list.filter((item) => item.id).map((item) => item.proof))
  return list
    .filter((item) => item.id || !finalized.has(item.proof))
    .sort((a, b) => b.createdAt - a.createdAt)
}

export function unfinished(productId) {
  return receipts().find(
    (item) =>
      item.productId === productId && (!item.id || !TERMINAL.has(item.state) || item.state === 'review'),
  )
}

function lastDelivery(order) {
  if (!digital(order.fulfillment)) return {}
  const data = { fulfillment: order.fulfillment }
  if (order.fulfillment === 'api' && order.state === 'paid' &&
      ['pending', 'retrying', 'attention'].includes(order.apiStatus))
    data.apiStatus = order.apiStatus
  return data
}

function makeDraft(productId, binding) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32))
  const proof = 'wc_' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  const createdAt = now()
  const draft = {
    id: null,
    productId,
    ...binding,
    proof,
    createdAt: Math.floor(createdAt),
    accessUntil: Math.floor(createdAt) + WEEK,
  }
  save(draft)
  return draft
}

export async function restoreReceipt(file, passphrase, expectedId) {
  const receipt = await readReceiptFile(file, passphrase, expectedId)
  const order = await requestOrder(receipt)
  if (order.accessUntil <= now()) throw failure('file_expired')
  if (order.createdAt !== receipt.createdAt || order.accessUntil !== receipt.accessUntil)
    throw failure('mismatch')
  const record = { ...receipt, state: order.state, ...lastDelivery(order) }
  if (order.market) record.market = order.market
  try {
    save(record)
  } catch (error) {
    if (error.code !== 'storage') throw error
    return { stored: false, receipt: record, order }
  }
  clearDraft({ ...receipt, id: null })
  return { stored: true, id: order.id }
}

export async function loadOrder(receipt, action = 'read', body, persist = true) {
  const order = await requestOrder(receipt, action, body)
  if (order.accessUntil <= now()) throw failure('missing')
  if (!persist) return order
  const { id, productId, createdAt, accessUntil, state } = order
  const record = { id, productId, createdAt, accessUntil, state, proof: receipt.proof, ...lastDelivery(order) }
  if (order.market || receipt.market || receipt.marketId || receipt.priorMarkets) record.market = orderMarket(order)
  if (!receipt.id) {
    const saved = receipts().find((item) => item.id && item.proof === receipt.proof)
    if (saved && (saved.id !== id || !sameMarket(orderMarket(saved), orderMarket(order)))) throw failure('mismatch')
    save(record)
    clearDraft(receipt)
  } else if (state !== receipt.state || record.market?.id !== receipt.market?.id ||
             record.fulfillment !== receipt.fulfillment || record.apiStatus || receipt.apiStatus) {
    try {
      save(record)
    } catch {}
  }
  return order
}

function retryDraft({ market, marketId, priorMarkets = [], ...identity }, binding) {
  const attempts = new Map()
  for (const value of [...priorMarkets, market ?? marketId ?? legacyMarket]) attempts.set(marketKey(value), value)
  const next = binding?.market?.id ?? binding?.marketId ?? legacyMarket.id
  const known = attempts.get(next)
  if (known && typeof known !== 'string') {
    if (binding?.market && !sameMarket(known, binding.market)) throw failure('market_changed')
    if (binding?.marketId) binding = { market: known }
  }
  attempts.delete(next)
  const draft = { ...identity, ...binding }
  if (attempts.size) draft.priorMarkets = [...attempts.values()]
  return draft
}

async function submit(body, acknowledged, binding) {
  const { productId } = body
  const previous = unfinished(productId)
  if (previous?.id && previous.id !== acknowledged) return { id: previous.id }
  const original = read(keyOf({ productId }))
  let draft = original
  if (draft) {
    try {
      return await loadOrder(draft)
    } catch (error) {
      if (error.code !== 'not_found') throw error
    }
    draft = retryDraft(draft, binding)
    save(draft)
  } else {
    draft = makeDraft(productId, binding)
  }
  try {
    return await loadOrder(draft, 'create', body)
  } catch (error) {
    if (rejected.has(error.code)) {
      if (original && (original.market || original.marketId || draft.priorMarkets)) {
        if (read(keyOf(original))?.proof === original.proof) save(original)
      } else clearDraft(draft)
      throw error
    }
    if (error.code === 'storage' || error.code === 'rate_limited') throw error
    if ((productId === BASKET || body.marketId) && error.code === 'mismatch') throw error
    try {
      return await loadOrder(draft)
    } catch {
      throw error
    }
  }
}

export function placeOrder(
  { productId, price, quantity, coupon, expectedAmount, answer, answers, version, items, marketId },
  acknowledged = null,
  quotedMarket,
) {
  if (inTelegram()) throw failure('telegram_blocked')
  if (!validId(productId)) throw failure('bad_request')
  if (pending.has(productId)) return pending.get(productId)
  const input = { productId }
  let binding
  if (marketId !== undefined) {
    if (!validMarketId(marketId)) throw failure('invalid_market')
    if (!validDue(expectedAmount)) throw failure('bad_request')
    const market = publicMarket(quotedMarket)
    if (quotedMarket !== undefined && market?.id !== marketId) throw failure('market_changed')
    binding = market ? { market } : { marketId }
    input.marketId = marketId
  }
  if (answers !== undefined) {
    if (productId === BASKET || answer !== undefined || !Number.isSafeInteger(version) || version < 0 ||
        !Array.isArray(answers) || !answers.length || answers.length > 5)
      throw failure('invalid_answer')
    input.answers = [...answers]
    if (!input.answers.every(validFieldValue)) throw failure('invalid_answer')
  }
  if (productId === BASKET) {
    if (
      !validBasketItems(items) ||
      !validDue(expectedAmount)
    )
      throw failure('bad_request')
    input.items = items.map(({ productId, quantity, price, version }) => ({
      productId, quantity, price, version,
    }))
  } else {
    input.price = price
    input.quantity = quantity
    if (typeof answer === 'string' && answer.trim()) input.answer = answer.trim()
    if (Number.isSafeInteger(version)) input.version = version
  }
  if (coupon) input.coupon = coupon
  if (typeof expectedAmount === 'string') input.expectedAmount = expectedAmount
  const locks = globalThis.navigator?.locks
  const task = locks
    ? locks.request(prefix + productId, () => submit(input, acknowledged, binding))
    : submit(input, acknowledged, binding)
  const result = task.finally(() => pending.delete(productId))
  pending.set(productId, result)
  return result
}
