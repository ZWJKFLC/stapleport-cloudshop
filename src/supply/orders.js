import { checkedQuote } from './catalogue.js'
import { client } from './transport.js'
import { SupplyError, currencyOf, identifier, productKeys, requireValue, units } from './values.js'

const pending = new Set(['paid', 'fulfilling'])
const finished = new Set(['delivered', 'completed', 'fulfilled'])
const rejected = new Set([
  'insufficient_balance',
  'insufficient_stock',
  'payment_failed',
  'sku_unavailable',
  'product_unavailable',
  'invalid_api_key',
  'invalid_signature',
  'user_disabled',
  'timestamp_expired',
  'supplier_auth_failed',
  'bad_request',
])

function review(remoteId, reason) {
  return { remoteId, state: 'review', reason }
}

function expected(input) {
  const keys = productKeys(input)
  const { orderId, cost, currency } = input
  requireValue(
    typeof orderId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(orderId),
    'invalid_order_id',
  )
  requireValue(input.quantity === undefined || input.quantity === 1, 'invalid_quantity')
  const amount = units(cost)
  requireValue(amount > 0n, 'invalid_amount')
  return { ...keys, orderId, amount, currency: currencyOf(currency) }
}

function checkOrder(data, order) {
  requireValue(
    data.downstream_order_no == null || data.downstream_order_no === order.orderId,
    'order_mismatch',
  )
  requireValue(currencyOf(data.currency) === order.currency, 'currency_mismatch')
  requireValue(units(data.amount) === order.amount, 'amount_mismatch')
  requireValue(data.refunded_amount == null || units(data.refunded_amount) === 0n, 'supplier_refund')
  requireValue(
    data.refund_records == null || (Array.isArray(data.refund_records) && !data.refund_records.length),
    'supplier_refund',
  )
  if (data.items !== undefined) {
    requireValue(Array.isArray(data.items) && data.items.length === 1, 'item_mismatch')
    const [item] = data.items
    requireValue(
      identifier(item?.product_id) === order.productId && identifier(item.sku_id) === order.skuId,
      'item_mismatch',
    )
    requireValue(item.quantity === 1, 'item_mismatch')
    requireValue(item.unit_price == null || units(item.unit_price) === order.amount, 'amount_mismatch')
    requireValue(item.total_price == null || units(item.total_price) === order.amount, 'amount_mismatch')
  }
  if (data.status === 'canceled') throw new SupplyError('supplier_canceled')
  if (data.status === 'refunded' || data.status === 'partially_refunded')
    throw new SupplyError('supplier_refund')
  requireValue(pending.has(data.status) || finished.has(data.status), 'unexpected_order_status')
}

function readCode(data) {
  const result = data.fulfillment
  requireValue(result?.status === 'delivered' && result.type === 'auto', 'invalid_delivery')
  const code = result.payload
  requireValue(typeof code === 'string' && code.trim() && code.length <= 500, 'invalid_delivery')
  requireValue(!/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(code), 'invalid_delivery')
  return code
}

export async function purchase(supplier, input, options = {}) {
  let remoteId = identifier(input?.remoteId)
  let submitted = false
  try {
    requireValue(!input?.remoteId, 'already_submitted')
    const order = expected(input)
    const request = client(supplier, options)
    const sku = await checkedQuote(request, order)
    requireValue(sku.currency === order.currency, 'currency_mismatch')
    requireValue(units(sku.price) === order.amount, 'price_changed')
    requireValue(sku.stock !== 0, 'insufficient_stock')
    requireValue(sku.balance !== null, 'balance_unknown')
    requireValue(units(sku.balance) >= order.amount, 'insufficient_balance')
    submitted = true
    const data = await request('/orders', 65536, {
      sku_id: Number(order.skuId),
      quantity: 1,
      downstream_order_no: order.orderId,
      trace_id: order.orderId,
    })
    remoteId = identifier(data.order_id)
    requireValue(remoteId, 'purchase_uncertain')
    checkOrder(data, order)
    return { remoteId, state: 'waiting' }
  } catch (error) {
    if (!(error instanceof SupplyError))
      return review(remoteId, submitted ? 'purchase_uncertain' : 'supplier_precheck_failed')
    if (submitted && !remoteId && !rejected.has(error.code))
      return review(error.remoteId, 'purchase_uncertain')
    return review(remoteId || error.remoteId, error.code)
  }
}

export async function lookup(supplier, input, options = {}) {
  const remoteId = identifier(input?.remoteId)
  try {
    requireValue(remoteId && input.remoteId === remoteId, 'invalid_remote_id')
    const order = expected(input)
    const data = await client(supplier, options)('/orders/' + remoteId, 98304)
    requireValue(identifier(data.order_id) === remoteId, 'order_mismatch')
    checkOrder(data, order)
    if (pending.has(data.status)) return { remoteId, state: 'waiting' }
    return { remoteId, state: 'delivered', code: readCode(data) }
  } catch (error) {
    if (!(error instanceof SupplyError)) return review(remoteId, 'supplier_lookup_failed')
    if (error.retryable) return { remoteId, state: 'waiting', reason: error.code }
    return review(remoteId, error.code)
  }
}
