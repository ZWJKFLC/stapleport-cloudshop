import { amount, integer, MAX_PRICE, micro, MIN_RETAIL, nowOf, Problem, requireThat, retailPrice } from './basic.js'
import { marketCatalog } from './markets.js'
import { transport } from './payment/transport.js'

const scale = 10000n
const max = (a, b) => a > b ? a : b
const ceil = (a, b) => (a + b - 1n) / b
const allowed = new Set(['marketId', 'amount', 'maxFee', 'minNet', 'maxBps'])
const valid = (n) => Number.isSafeInteger(n) && n > 0
const verify = (ok) => requireThat(ok, 503, 'estimate_unavailable')

function units(raw, positive = false) {
  verify(typeof raw === 'string' && /^(0|[1-9]\d{0,77})$/.test(raw))
  const n = BigInt(raw)
  verify(n < 1n << 256n && (!positive || n > 0n))
  return n
}

function parseMinimum(raw, decimals) {
  verify(typeof raw === 'string' && /^(0|[1-9]\d{0,77})(?:\.\d{1,18})?$/.test(raw))
  const [whole, fraction = ''] = raw.split('.')
  verify(fraction.length <= decimals)
  const minimum = BigInt(whole + fraction.padEnd(decimals, '0'))
  verify(minimum > 0n && minimum < 1n << 256n)
  return minimum
}

function officialQuote(response, gross, market, now) {
  const empty = { state: 'unavailable', minimum: null, shareBps: null, quotedAt: null }
  if (response.collection_mode === 'manual') return { ...empty, state: 'manual' }
  if (response.collection_mode != null && response.collection_mode !== 'auto') return empty
  const row = response.auto_collect
  if (!row || !valid(row.share_bps) || row.share_bps > 10000) return empty
  const at = typeof row.quoted_at === 'string' ? Date.parse(row.quoted_at) : NaN
  if (!valid(at) || at > now + 5000 || now - at >= 120000) return empty
  const meta = { ...empty, quotedAt: at, shareBps: row.share_bps }
  if (row.ok === false && ['gas_price_too_high', 'gas_budget_exceeded'].includes(row.reason))
    return { ...meta, state: 'limited' }
  if (row.min_amount == null || typeof row.ok !== 'boolean') return empty
  try {
    const floor = parseMinimum(row.min_amount, market.decimals)
    if ((gross >= floor) !== row.ok || row.reason !== (row.ok ? 'ok' : 'below_threshold')) return empty
    return {
      ...meta,
      state: row.ok ? 'eligible' : 'below_threshold',
      minimum: amount(ceil(floor, 10n ** BigInt(market.decimals - 6))),
    }
  } catch {
    return empty
  }
}

function evaluate(row, market, gross, bounds, now) {
  if (row == null) return null
  if (row.status === 'paused') return { state: 'paused' }
  const { chainId, token, decimals } = market
  verify(row.status === 'quoted' && row.advisory === true && valid(row.rule_version) &&
    row.chain_id === chainId && row.token === token && row.decimals === decimals && units(row.amount) === gross)
  const from = row.quoted_at
  const to = row.expires_at
  verify(valid(row.block) && valid(from) && valid(to) && from * 1000 <= now + 5000 &&
    to > from && to - from <= 300 && to * 1000 > now)
  const gas = units(row.gas_units)
  const bid = units(row.gas_price_wei, true)
  const extra = units(row.extra_fee_wei)
  const network = gas * bid + extra
  verify(gas >= 21000n && gas <= 30000000n && network < 1n << 256n)
  if (chainId === 42161) {
    verify(row.l1_source === 'arbGasInfoEstimate' && units(row.l1_fee_wei, true) === extra &&
      units(row.l1_gas, true) * bid === extra)
  } else {
    verify((chainId === 8453 || extra === 0n) &&
      ['l1_source', 'l1_fee_wei', 'l1_gas'].every((key) => !Object.hasOwn(row, key)))
  }
  const debit = units(row.total_fee, true)
  const cost = units(row.cost, true)
  const reserve = units(row.reserve)
  const markup = units(row.markup)
  verify(debit === cost + reserve + markup)
  const quantum = 10n ** BigInt(decimals - 6)
  const cap = units(row.max_fee, true)
  const minGross = units(row.min_gross)
  const minNet = max(units(row.min_net, true), bounds.minNet * quantum)
  const maxFee = cap < bounds.maxFee * quantum ? cap : bounds.maxFee * quantum
  const minimum = max(minGross, max(debit + minNet, ceil(debit * scale, bounds.maxBps)))
  const reason = debit > maxFee ? 'absolute_cap' : gross < minGross ? 'min_gross'
    : gross < minNet + debit ? 'min_net' : gross * bounds.maxBps < debit * scale ? 'share_cap' : 'ok'
  const display = (n) => amount(n, decimals)
  const dataCost = (cost * extra + network / 2n) / network
  return {
    state: 'quoted', version: row.rule_version, quotedAt: from * 1000, expiresAt: to * 1000, block: row.block,
    networkWei: network.toString(), cost: display(cost), reserve: display(reserve), markup: display(markup), totalFee: display(debit),
    ...(chainId === 42161 && { arbitrum: { execution: display(cost - dataCost), l1Data: display(dataCost) } }),
    maxFee: display(maxFee), minGross: display(minGross), minNet: display(minNet),
    minimum: reason === 'absolute_cap' ? null : amount(ceil(minimum, quantum)),
    estimatedNet: reason === 'ok' ? display(gross - debit) : null, reason,
  }
}

export async function collectionEstimate(ctx, shop, data) {
  requireThat(ctx.minRetail === MIN_RETAIL, 409, 'market_upgrade_required')
  requireThat(shop.paymentMode === 'hosted', 409, 'market_unavailable')
  requireThat(Object.keys(data).every((key) => allowed.has(key)))
  const market = marketCatalog.find((m) => m.id === data.marketId)
  requireThat(market, 400, 'invalid_market')
  const value = retailPrice(ctx, data.amount, MAX_PRICE * 10)
  const price = amount(value)
  const gross = BigInt(value) * 10n ** BigInt(market.decimals - 6)
  const bounds = {
    maxFee: BigInt(micro(data.maxFee, 1, MAX_PRICE * 10)),
    minNet: BigInt(micro(data.minNet, 0, MAX_PRICE * 10)),
    maxBps: BigInt(integer(data.maxBps, 1, 10000)),
  }
  let info
  try {
    const client = transport({ ...ctx.payment, enableMarkets: true }, 'hosted', market)
    info = await client.estimate(price)
  } catch (error) {
    if (error.code === 'collect_rate_limited') throw new Problem(429, 'rate_limited')
    throw new Problem(503, 'estimate_unavailable')
  }
  const checkedAt = nowOf(ctx)
  verify(info?.success === true && info.chain_id === market.chainId && typeof info.token?.address === 'string' &&
    info.token.address.toLowerCase() === market.token &&
    info.token.decimals === market.decimals && info.token.symbol === market.symbol && info.amount === gross.toString())
  const live = officialQuote(info, gross, market, checkedAt)
  let preview
  try {
    preview = info.collection_mode === 'manual' ? null : evaluate(info.collection_preview, market, gross, bounds, checkedAt)
  } catch {
    preview = { state: 'unavailable' }
  }
  return { ok: true, market, amount: price, checkedAt, live, preview }
}
