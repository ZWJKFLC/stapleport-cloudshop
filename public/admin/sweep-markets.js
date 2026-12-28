function asset(chainId, network, symbol, token, decimals) {
  return Object.freeze({ id: chainId + '/' + token, chainId, token, decimals, symbol, network })
}

export const BSC_USDT = asset(56, 'BSC', 'USDT', '0x55d398326f99059ff775485246999027b3197955', 18)
export const marketCatalog = Object.freeze([
  BSC_USDT,
  asset(56, 'BSC', 'USDC', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', 18),
  asset(1, 'Ethereum', 'USDC', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 6),
  asset(1, 'Ethereum', 'USDT', '0xdac17f958d2ee523a2206206994597c13d831ec7', 6),
  asset(8453, 'Base', 'USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6),
  asset(42161, 'Arbitrum One', 'USDC', '0xaf88d065e77c8cc2239327c5edb3a432268e5831', 6),
  asset(42161, 'Arbitrum One', 'USDT', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', 6),
])

const fields = Object.keys(BSC_USDT)

export function knownMarket(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(value, key)) ||
    typeof value.token !== 'string'
  ) return null
  return marketCatalog.find(
    (market) =>
      market.id === value.id &&
      market.chainId === value.chainId &&
      market.token === value.token.toLowerCase() &&
      market.decimals === value.decimals &&
      market.symbol === value.symbol &&
      market.network === value.network,
  )
}

export const nativeSymbol = ({ chainId }) => (chainId === 56 ? 'BNB' : 'ETH')
export const chainTag = ({ chainId }) => '0x' + chainId.toString(16)
