import { amount, bodyOf, integer, micro, nowOf, Problem, requireThat, safeId, text } from './basic.js'
import { checkedAddress } from './catalog.js'
import { peerCredentials } from './peer.js'
import { units } from './supply/values.js'
import { supplierOrigin } from './supply/index.js'

const failure = () => new Problem(502, 'supplier_unavailable')
function check(condition) {
  if (!condition) throw failure()
}

async function call(ctx, supplier, action, data) {
  const origin = supplierOrigin(supplier.origin)
  check(peerCredentials(supplier.key, supplier.secret))
  const send = ctx.vendorFetch ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const response = await send(origin + '/api/peer', {
      method: 'POST',
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-dealer-key': supplier.key,
        authorization: 'Bearer ' + supplier.secret,
        'cache-control': 'no-store',
      },
      body: JSON.stringify({ ...data, action }),
    })
    if (!response.ok || (response.url && new URL(response.url).origin !== origin)) {
      await response.body?.cancel()
      throw failure()
    }
    const result = await bodyOf(response, 65000)
    check(!controller.signal.aborted)
    return result
  } catch {
    throw failure()
  } finally {
    clearTimeout(timer)
  }
}
function item(row) {
  check(row.currency === 'USDT' && row.skuId === row.productId)
  return {
    productId: safeId(row.productId),
    skuId: row.skuId,
    name: text(row.name, 80, 1),
    price: amount(micro(row.price, 1)),
    currency: 'USDT',
    stock: integer(row.stock, 0, Number.MAX_SAFE_INTEGER),
  }
}
function wallet(row) {
  check(row.currency === 'USDT' && units(row.balance) >= 0n)
  return { balance: row.balance, currency: 'USDT' }
}
export async function catalogue(ctx, supplier, page) {
  const remote = await call(ctx, supplier, 'catalogue', { page })
  check(
    remote.page === page &&
      typeof remote.hasMore === 'boolean' &&
      Array.isArray(remote.items) &&
      remote.items.length <= 20,
  )
  return { ...wallet(remote), items: remote.items.map(item), page, hasMore: remote.hasMore }
}
export async function quote(ctx, supplier, keys) {
  const remote = await call(ctx, supplier, 'quote', keys)
  check(remote.productId === keys.productId && remote.skuId === keys.skuId)
  return { ...wallet(remote), ...item(remote) }
}
export async function procure(ctx, supplier, input, action) {
  const row = await call(ctx, supplier, action, input)
  check(
    row.state === 'delivered' &&
      row.currency === 'USDT' &&
      row.cost === input.cost &&
      row.orderId === input.orderId &&
      row.productId === input.productId &&
      row.skuId === input.skuId &&
      (!input.remoteId || input.remoteId === row.remoteId),
  )
  return { remoteId: safeId(row.remoteId), state: 'delivered', code: text(row.code, 500, 1) }
}
export async function topup(ctx, supplier, record, creating) {
  const row = await call(ctx, supplier, creating ? 'topup' : 'status', {
    reference: record.reference,
    amount: amount(record.amount),
  })
  check(row.reference === record.reference && row.amount === amount(record.amount) && row.currency === 'USDT')
  check(
    ['creating', 'pending', 'partial', 'confirming', 'expired', 'delivered', 'review'].includes(row.state),
  )
  const received = units(row.received)
  const net = row.net === null ? null : units(row.net)
  const expected = units(row.amount)
  check(
    row.state !== 'delivered' ||
      ((net === null || (net > 0n && net <= expected)) &&
        received >= expected &&
        (row.accepted === undefined ? received === expected : row.accepted === row.amount)),
  )
  check(row.state !== 'pending' || received === 0n)
  const address = row.address == null ? null : checkedAddress(row.address)
  const expiresAt = integer(row.expiresAt, record.created - 60000, nowOf(ctx) + 3600000)
  check(row.state !== 'pending' || address)
  check(!record.remote || record.remote === row.id)
  check(!record.address || (address === record.address && expiresAt === record.expires))
  return {
    id: safeId(row.id),
    address,
    amount: row.amount,
    state: row.state,
    expiresAt,
    received: row.received,
    net: row.net,
  }
}
