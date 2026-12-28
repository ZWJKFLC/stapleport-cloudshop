export const selfHubs = Object.freeze({})
for (const list of Object.values(selfHubs)) if (Array.isArray(list)) Object.freeze(list)

const address = (value) => typeof value === 'string' && /^0x[0-9a-f]{40}$/.test(value) && BigInt(value) !== 0n

function entries(chainId) {
  const list = selfHubs[chainId]
  if (!Number.isSafeInteger(chainId) || !Object.hasOwn(selfHubs, chainId) || !Array.isArray(list) ||
    list.length < 1 || list.length > 16 || new Set(list).size !== list.length || !list.every(address))
    throw new Error('unconfigured_merchant_hub')
  return list
}

export function pinnedHub(chainId, raw) {
  if (!address(raw) || !entries(chainId).includes(raw)) throw new Error('unknown_merchant_hub')
  return raw
}

export function selfHubFor(chainId) {
  return Object.keys(selfHubs).length ? entries(chainId)[0] : null
}
