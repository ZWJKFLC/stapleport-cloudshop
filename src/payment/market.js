import { requireValue } from './transport.js'

export const HUB = '0x16c171e909c29d86267150f004bdd26a6b0d2743'
export const USDT = '0x55d398326f99059ff775485246999027b3197955'

const asset = (chainId, token, decimals, symbol) => Object.freeze({ chainId, token, decimals, symbol })
export const BSC_USDT = asset(56, USDT, 18, 'USDT')
export const markets = Object.freeze([
  BSC_USDT,
  asset(56, '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', 18, 'USDC'),
  asset(1, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 6, 'USDC'),
  asset(1, '0xdac17f958d2ee523a2206206994597c13d831ec7', 6, 'USDT'),
  asset(8453, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6, 'USDC'),
  asset(42161, '0xaf88d065e77c8cc2239327c5edb3a432268e5831', 6, 'USDC'),
  asset(42161, '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', 6, 'USDT'),
])

const marketFields = new Set(['chainId', 'token', 'decimals', 'symbol', 'route', 'hub'])
const networkFields = ['chainId', 'chain_id', 'token', 'decimals', 'marketId', 'network', 'symbol', 'route']
const serverFields = ['enableMarkets', 'rpcUrl', 'ordersUrl', 'fetch', 'testHub', 'hub', 'now']

export function selectMarket(input) {
  requireValue(
    !networkFields.some((key) => Object.hasOwn(input, key)) &&
      (!('market' in input) || Object.hasOwn(input, 'market')),
    'invalid_payment',
  )
  if (!Object.hasOwn(input, 'market')) return undefined
  const selection = input.market
  requireValue(
    !serverFields.some((key) => Object.hasOwn(input, key)) &&
      selection && typeof selection === 'object' && !Array.isArray(selection) &&
      ['chainId', 'token', 'decimals'].every((key) => Object.hasOwn(selection, key)) &&
      Object.keys(selection).every((key) => marketFields.has(key)) &&
      typeof selection.token === 'string',
    'invalid_payment',
  )
  const { chainId, token, decimals, symbol, route, hub } = selection
  const match = markets.find(
    (m) => m.chainId === chainId && m.token === token.toLowerCase() && m.decimals === decimals,
  )
  requireValue(
    match &&
      (symbol === undefined || symbol === match.symbol) &&
      (route === undefined || route === 'v2') &&
      (hub === undefined || (typeof hub === 'string' && hub.toLowerCase() === HUB)),
    'invalid_payment',
  )
  return match
}
