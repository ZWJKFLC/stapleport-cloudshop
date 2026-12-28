import { pinnedHub, selfHubFor } from '../../public/admin/merchant-hubs.js'
import { BSC_USDT, HUB, markets } from './market.js'
import { failure, requireValue } from './transport.js'

const independentId = /^own_([0-9a-f]{40})_([0-9a-f]{32})(?:\.[0-9a-f]{64})?$/

export function paymentHub(mode, market = BSC_USDT, collectId) {
  if (mode === 'hosted') return HUB
  requireValue(mode === 'direct' || mode === 'delegated', 'invalid_payment')
  if (collectId != null && !String(collectId).startsWith('own_')) return HUB
  try {
    const chain = market.chainId
    const custom = collectId == null
      ? selfHubFor(chain)
      : pinnedHub(chain, '0x' + independentId.exec(collectId)[1])
    if (custom === null) return HUB
    requireValue(custom !== HUB && !markets.some((m) => m.chainId === chain && m.token === custom))
    return custom
  } catch {
    throw failure('invalid_payment')
  }
}

export function independentOrderId(payment) {
  return (payment.selfHub ? 'own_' + payment.selfHub.slice(2) + '_' : 'local_') + payment.channel
}

export function isIndependentId(value) {
  return typeof value === 'string' && value.length === 77 && independentId.test(value)
}
