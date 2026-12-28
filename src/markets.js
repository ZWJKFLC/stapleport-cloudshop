import { enableMarkets, schemaVersion as marketVersion } from '../migrations/payment-markets.js'
import { confirm } from './auth.js'
import { MIN_RETAIL, Problem, requireThat, run, tag } from './basic.js'
import { markets } from './payment/market.js'
import { paymentHub } from './payment/hub.js'
import { validateIndependentRpcUrl } from './payment/transport.js'

const networks = { 1: 'Ethereum', 56: 'BSC', 8453: 'Base', 42161: 'Arbitrum One' }
export const marketCatalog = Object.freeze(markets.map((m) => Object.freeze({
  ...m, network: networks[m.chainId], id: m.chainId + '/' + m.token,
})))
export const defaultMarket = marketCatalog[0]
const byId = new Map(marketCatalog.map((m) => [m.id, m]))

export const marketColumn = (ctx) => ctx.marketSchema
  ? 'market' : '(SELECT version FROM app_meta WHERE id=1) AS market_schema'

export function marketInfo(row) {
  requireThat(row.market_schema == null || row.market_schema < marketVersion, 409, 'market_changed')
  if (row.market == null) return {}
  const market = byId.get(row.market)
  requireThat(market, 503, 'invalid_market')
  return { market }
}

function selected(ids, status = 400) {
  requireThat(Array.isArray(ids) && ids.length > 0 && ids.length <= marketCatalog.length, status, 'invalid_market')
  const choices = marketCatalog.filter((m) => ids.includes(m.id))
  requireThat(choices.length === ids.length && choices[0] === defaultMarket, status, 'invalid_market')
  return choices
}

export function shopMarkets(row, admin) {
  if (row.market_revision == null) return {}
  const markets = selected(JSON.parse(row.payment_markets), 503)
  return { markets, ...(admin ? { marketVersion: row.market_revision } : {}) }
}

const rpcFor = (ctx, chainId) =>
  chainId === 56 ? ctx.env.SHOP_RPC_URL : ctx.env['SHOP_RPC_URL_' + chainId]

export function supported(ctx, mode, treasury, m) {
  if (treasury === m.token) return false
  try {
    if (mode && paymentHub(mode, m) === treasury) return false
    if (mode !== 'delegated') return true
    return !!validateIndependentRpcUrl(rpcFor(ctx, m.chainId))
  } catch {
    return false
  }
}

export function marketSettings(ctx, shop) {
  if (!shop || ctx.minRetail !== MIN_RETAIL || ctx.demo) return {}
  return {
    paymentMarkets: {
      version: shop.marketVersion ?? 0,
      choices: marketCatalog,
      enabled: (shop.markets ?? [defaultMarket]).map((m) => m.id),
      supported: marketCatalog.filter((m) => supported(ctx, shop.paymentMode, shop.treasury, m)).map((m) => m.id),
    },
  }
}

export async function saveMarkets(ctx, shop, data) {
  await confirm(ctx, data.key)
  requireThat(ctx.minRetail === MIN_RETAIL, 409, 'market_upgrade_required')
  requireThat(data.acknowledged === true && Number.isSafeInteger(data.version) && data.version >= 0)
  requireThat(data.version === (shop.marketVersion ?? 0) && data.treasury === shop.treasury &&
    data.paymentMode === shop.paymentMode, 409, 'market_changed')
  const choices = selected(data.enabled)
  requireThat(choices.every((m) => supported(ctx, shop.paymentMode, shop.treasury, m)), 409, 'market_unavailable')
  const enabled = JSON.stringify(choices.map((m) => m.id))
  if (!data.version) {
    requireThat(choices.length > 1, 400, 'invalid_market')
    try {
      await enableMarkets(ctx.db, await tag(ctx, 'schema', 'v1'), shop, enabled)
    } catch (error) {
      if (/duplicate column|market_revision>0|already exists/i.test(error?.message))
        throw new Problem(409, 'market_changed')
      throw error
    }
    ctx.marketSchema = true
  } else {
    const updated = await run(ctx.db, `UPDATE shop SET payment_markets=?,market_revision=market_revision+1
      WHERE id=1 AND market_revision=? AND treasury=? AND payment_mode=?`,
    enabled, data.version, shop.treasury, shop.paymentMode)
    requireThat(updated.meta.changes, 409, 'market_changed')
  }
  return { ok: true, version: data.version + 1 }
}

export function requestedMarket(data) {
  requireThat(!['market', 'chainId', 'chain_id', 'token', 'decimals', 'symbol', 'network', 'hub', 'route',
    'enableMarkets', 'rpcUrl', 'ordersUrl', 'mode', 'paymentMode', 'treasury', 'channel', 'path', 'selfHub', 'selfHubs',
    'policy', 'policyDigest', 'authorization', 'shopId', 'allowDeferred', 'registration', 'release'].some((key) =>
    Object.hasOwn(data, key)), 400, 'invalid_market')
  if (!Object.hasOwn(data, 'marketId')) return null
  requireThat(byId.has(data.marketId), 400, 'invalid_market')
  return data.marketId
}

export function purchaseMarket(ctx, shop, id) {
  requireThat(!!ctx.marketSchema === !!shop.markets, 409, 'market_changed')
  if (!shop.markets && id === null) {
    requireThat(supported(ctx, shop.paymentMode, shop.treasury, defaultMarket), 409, 'market_unavailable')
    return {}
  }
  requireThat(id !== null, 400, 'market_required')
  const market = shop.markets?.find((m) => m.id === id)
  requireThat(market, 409, 'market_changed')
  requireThat(supported(ctx, shop.paymentMode, shop.treasury, market), 409, 'market_unavailable')
  return { market }
}

export function gatewayOptions(ctx, row) {
  if (row.market == null) return ctx.payment
  const { market } = marketInfo(row)
  return { ...ctx.payment, enableMarkets: true, rpcUrl: rpcFor(ctx, market.chainId) }
}
