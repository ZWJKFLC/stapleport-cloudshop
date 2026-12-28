import { idPattern } from './values.js'
import { BSC_USDT, knownMarket, marketCatalog } from './sweep-markets.js'
import { pinnedHub } from './merchant-hubs.js'

export const HUB = '0x16c171e909c29d86267150f004bdd26a6b0d2743'
export const USDT = BSC_USDT.token
export const LEAN = '0xd8af2e8f'
export const LIMIT = 10
const EVENT = '0x4bf753ba1e2b7d53317c850c30ecfa0a61ff19f4ded1f7c838a05dd9efbd3092'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const MAX = (1n << 256n) - 1n
const marketFields = ['marketId', 'chainId', 'chain_id', 'token', 'network', 'decimals', 'symbol', 'hub', 'route']
const marketError = '无法核对订单网络、代币合约或精度，已停用这笔订单的归集。'

export class SweepError extends Error {}
export function check(condition, message = '通道资料不完整，请刷新后重试。') {
  if (!condition) throw new SweepError(message)
}

export function address(value) {
  check(typeof value === 'string' && /^0x(?!0{40}$)[a-f\d]{40}$/i.test(value))
  return value.toLowerCase()
}

export function asHash(value) {
  check(typeof value === 'string' && /^0x(?!0{64}$)[a-f\d]{64}$/i.test(value))
  return value.toLowerCase()
}

export function sweepMarket(item) {
  check(item && typeof item === 'object' && !Array.isArray(item))
  check(!marketFields.some((key) => key in item), marketError)
  if (!('market' in item)) return BSC_USDT
  const market = Object.hasOwn(item, 'market') && knownMarket(item.market)
  check(market, marketError)
  return market
}

function sweepHub(item, market) {
  if (!('selfHub' in item)) return HUB
  const issue = '无法确认商家自有 Hub。请核对订单、网络和本店固定的归集合约地址。'
  check(Object.hasOwn(item, 'selfHub') && Object.hasOwn(item, 'paymentMode') &&
    (item.paymentMode === 'direct' || item.paymentMode === 'delegated'), issue)
  let hub
  try {
    hub = pinnedHub(market.chainId, item.selfHub)
  } catch {
    throw new SweepError(issue)
  }
  check(hub !== HUB && hub !== USDT && !marketCatalog.some((m) => market.chainId === m.chainId && m.token === hub), issue)
  return hub
}

export function units(text, decimals = 18) {
  check(decimals === 6 || decimals === 18)
  check(typeof text === 'string' && /^(0|[1-9]\d{0,71})(\.\d{1,18})?$/.test(text))
  const [whole, digits = ''] = text.split('.')
  check(digits.length <= decimals, '金额超出代币精度，请复查订单。')
  const value = BigInt(whole + digits.padEnd(decimals, '0'))
  check(value <= MAX)
  return value
}

export function decimal(amount, decimals = 18) {
  check(decimals === 6 || decimals === 18)
  const digits = amount.toString().padStart(decimals + 1, '0')
  const fraction = digits.slice(-decimals).replace(/0+$/, '')
  return digits.slice(0, -decimals) + (fraction ? '.' + fraction : '')
}

export const word = (value) => value.toString(16).padStart(64, '0')
export const pad = (addr) => word(addr.slice(2))
const topic = (addr) => '0x' + pad(addr)
const array = (paths) => word(paths.length) + paths.map((path) => path.slice(2)).join('')
const unique = (items) => new Set(items).size === items.length

export function encodeSweep(treasury, paths, market = BSC_USDT) {
  const dest = address(treasury)
  const { chainId, token } = sweepMarket({ market })
  check(dest !== HUB && dest !== USDT && !marketCatalog.some((m) => m.chainId === chainId && m.token === dest))
  check(Array.isArray(paths) && paths.length > 0 && paths.length <= LIMIT)
  const verified = paths.map(asHash)
  check(unique(verified), '不能重复归集同一通道。')
  return LEAN + pad(dest) + pad(token) + word(192) + word(0).repeat(3) + array(verified)
}

export function sweepGroup(rows) {
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= LIMIT, '请选择 1 至 10 笔订单。')
  const treasury = address(rows[0]?.treasury)
  const market = sweepMarket(rows[0])
  const hub = sweepHub(rows[0], market)
  check(hub !== treasury, '收款国库不能是归集合约。')
  let total = 0n
  let received = 0n
  const entries = rows.map((item) => {
    check(address(item?.treasury) === treasury, '每笔交易仅支持一个国库。')
    check(sweepMarket(item) === market, '每笔交易仅支持同一网络、同一代币合约。')
    check(sweepHub(item, market) === hub, '每笔交易仅支持同一个归集合约。')
    check(typeof item.id === 'string' && idPattern.test(item.id))
    const source = address(item.address)
    check(![treasury, HUB, hub, market.token, USDT].includes(source))
    const balance = units(item.balance, market.decimals)
    const paid = units(item.swept, market.decimals)
    const income = units(item.received, market.decimals)
    check(balance > 0n && balance + paid === income, '金额已变动，请复查订单。')
    total += balance
    received += income
    return {
      id: item.id,
      market,
      ...(hub !== HUB && { selfHub: hub, paymentMode: item.paymentMode }),
      address: source,
      path: asHash(item.path),
      balance: item.balance,
      swept: item.swept,
      received: item.received,
      treasury,
    }
  })
  check(received <= MAX && unique(entries.map((r) => r.id)) && unique(entries.map((r) => r.address)))
  const paths = entries.map((r) => r.path)
  const data = encodeSweep(treasury, paths, market)
  return { market, hub, treasury, paths, total, received, entries, data }
}

export function totalsCall({ market, treasury, paths }) {
  return '0x25b9516b' + pad(treasury) + word(64) + word(1) + word(32) + pad(market.token) + word(64) + array(paths)
}

export function matchTotals({ market, entries, received }, reply) {
  const encoded =
    '0x' +
    word(32) +
    word(1) +
    word(32) +
    word(64) +
    word(received) +
    word(entries.length) +
    entries
      .map(
        (r) =>
          r.path.slice(2) +
          pad(market.token) +
          pad(r.address) +
          word(units(r.balance, market.decimals)) +
          word(units(r.swept, market.decimals)) +
          word(units(r.received, market.decimals)),
      )
      .join('')
  check(
    typeof reply === 'string' && encoded === reply.toLowerCase(),
    '链上通道或金额与记录不符，可能已由其他人归集。请先复查所选订单。',
  )
}

export function settlement(receipt, group) {
  const { market, treasury, total, paths, entries } = group
  const confirmed = new Set()
  const expected = new Map(entries.map((r) => [topic(r.address), '0x' + word(units(r.balance, market.decimals))]))
  const hub = topic(group.hub)
  const dest = topic(treasury)
  const event = '0x' + word(total).repeat(2) + word(0) + word(128) + array(paths)
  let lean = false
  let outbound = false
  check(Array.isArray(receipt.logs))
  if (receipt.status === '0x0') return 'reverted'
  check(receipt.status === '0x1')
  for (const log of receipt.logs) {
    check(
      !log.removed &&
        asHash(log.transactionHash) === asHash(receipt.transactionHash) &&
        asHash(log.blockHash) === asHash(receipt.blockHash) &&
        Array.isArray(log.topics) &&
        log.topics.every((value) => typeof value === 'string') &&
        typeof log.data === 'string',
    )
    const [kind, from, to] = log.topics.map((value) => value.toLowerCase())
    const source = address(log.address)
    if (source === group.hub && kind === EVENT) {
      if (
        lean ||
        log.topics.length !== 3 ||
        from !== dest ||
        to !== topic(market.token) ||
        log.data.toLowerCase() !== event
      )
        return 'review'
      lean = true
    }
    if (kind === TRANSFER && (to === hub || from === hub)) {
      if (source !== market.token) return 'review'
      if (log.topics.length !== 3) return 'review'
      if (to === hub) {
        if (confirmed.has(from) || expected.get(from) !== log.data.toLowerCase()) return 'review'
        confirmed.add(from)
      }
      if (from === hub) {
        if (outbound || to !== dest || log.data.toLowerCase() !== '0x' + word(total)) return 'review'
        outbound = true
      }
    }
  }
  if (!lean && !outbound && !confirmed.size) return 'empty'
  return lean && outbound && confirmed.size === entries.length ? 'confirmed' : 'review'
}
