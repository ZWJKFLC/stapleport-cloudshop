const legacyToken = '0x55d398326f99059ff775485246999027b3197955'
export const marketErrors = ['market_required', 'invalid_market', 'market_changed', 'market_unavailable']
export const legacyMarket = Object.freeze({
  id: '56/' + legacyToken,
  chainId: 56,
  token: legacyToken,
  decimals: 18,
  symbol: 'USDT',
  network: 'BNB Smart Chain',
})

export function validMarketId(id) {
  return typeof id === 'string' && /^[1-9]\d{0,15}\/0x(?!0{40}$)[a-f0-9]{40}$/.test(id) &&
    Number.isSafeInteger(Number(id.split('/')[0]))
}

export function publicMarket(value) {
  if (!value || typeof value !== 'object') return null
  const { id, chainId, token, decimals, symbol, network } = value
  if (!validMarketId(id) || !Number.isSafeInteger(chainId) ||
      typeof token !== 'string' || id !== chainId + '/' + token.toLowerCase() ||
      ![6, 18].includes(decimals) || !['USDT', 'USDC'].includes(symbol) ||
      typeof network !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9 .()-]{0,63}$/.test(network)) return null
  return { id, chainId, token, decimals, symbol, network }
}

export const orderMarket = (order) =>
  order?.market === undefined ? legacyMarket : publicMarket(order.market)

export function sameMarket(actual, expected) {
  return !!actual && !!expected && actual.id === expected.id &&
    actual.decimals === expected.decimals && actual.symbol === expected.symbol
}

export function validMarkets(markets) {
  return markets === undefined || (Array.isArray(markets) &&
    markets.every(publicMarket) && new Set(markets.map((item) => item.id)).size === markets.length)
}

export const tokenName = (market) =>
  market.chainId === 42161 && market.symbol === 'USDT' ? 'USD₮0' : market.symbol
