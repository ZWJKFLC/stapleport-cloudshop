export class SupplyError extends Error {
  constructor(code, retryable = false, remoteId = '') {
    super(code)
    this.name = 'SupplyError'
    this.code = code
    this.retryable = retryable
    this.remoteId = remoteId
  }
}

export function requireValue(valid, code = 'invalid_supplier_response') {
  if (!valid) throw new SupplyError(code)
}

export function identifier(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)))
    return value
  return ''
}

export function productKeys(input) {
  const productId = identifier(input?.productId)
  const skuId = identifier(input?.skuId)
  requireValue(
    productId && skuId && productId === input.productId && skuId === input.skuId,
    'invalid_product',
  )
  return { productId, skuId }
}

export function currencyOf(value) {
  requireValue(typeof value === 'string' && /^[A-Za-z]{3,12}$/.test(value), 'invalid_currency')
  return value.toUpperCase()
}

export function units(value) {
  requireValue(
    typeof value === 'string' && /^(?:0|[1-9]\d{0,29})(?:\.\d{1,18})?$/.test(value),
    'invalid_amount',
  )
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(18, '0'))
}
