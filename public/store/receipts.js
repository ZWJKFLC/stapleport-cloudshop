import { failure, now, requestOrder } from './api.js'
import { WEEK, validId, validProof, TERMINAL, STATES, inTelegram } from './model.js'

const prefix = 'cloudshop:buyer:v1:'
const keyOf = (receipt) => prefix + (receipt.id ? 'order:' + receipt.id : 'draft:' + receipt.productId)
const rejected = new Set([
  'bad_request',
  'invalid_coupon',
  'not_found',
  'shop_paused',
  'out_of_stock',
  'price_changed',
  'telegram_blocked',
])
const pending = new Map()

function valid(receipt) {
  return (
    validProof(receipt?.proof) &&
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

function makeDraft(productId) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32))
  const proof = 'wc_' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  const createdAt = now()
  const draft = {
    id: null,
    productId,
    proof,
    createdAt: Math.floor(createdAt),
    accessUntil: Math.floor(createdAt) + WEEK,
  }
  save(draft)
  return draft
}

export async function loadOrder(receipt, action = 'read', body) {
  const order = await requestOrder(receipt, action, body)
  if (order.accessUntil <= now()) throw failure('missing')
  const { id, productId, createdAt, accessUntil, state } = order
  const record = { id, productId, createdAt, accessUntil, state, proof: receipt.proof }
  if (!receipt.id) {
    save(record)
    clearDraft(receipt)
  } else if (state !== receipt.state) {
    try {
      save(record)
    } catch {}
  }
  return order
}

async function submit(body, acknowledged) {
  const { productId } = body
  const previous = unfinished(productId)
  if (previous?.id && previous.id !== acknowledged) return { id: previous.id }
  let draft = read(keyOf({ productId }))
  if (draft) {
    try {
      return await loadOrder(draft)
    } catch (error) {
      if (error.code !== 'not_found') throw error
    }
  } else {
    draft = makeDraft(productId)
  }
  try {
    return await loadOrder(draft, 'create', body)
  } catch (error) {
    if (rejected.has(error.code)) {
      clearDraft(draft)
      throw error
    }
    if (error.code === 'storage' || error.code === 'rate_limited') throw error
    try {
      return await loadOrder(draft)
    } catch {
      throw error
    }
  }
}

export function placeOrder({ productId, price, quantity, coupon }, acknowledged = null) {
  if (inTelegram()) throw failure('telegram_blocked')
  if (!validId(productId)) throw failure('bad_request')
  if (pending.has(productId)) return pending.get(productId)
  const input = { productId, price, quantity }
  if (coupon) input.coupon = coupon
  const locks = globalThis.navigator?.locks
  const task = locks
    ? locks.request(prefix + productId, () => submit(input, acknowledged))
    : submit(input, acknowledged)
  const result = task.finally(() => pending.delete(productId))
  pending.set(productId, result)
  return result
}
