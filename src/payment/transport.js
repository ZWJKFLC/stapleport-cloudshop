const ORDERS = 'https://api.stapleport.com/v1/orders'
const RPC = Object.freeze({
  56: 'https://bsc-dataseed.bnbchain.org/',
  1: 'https://ethereum-rpc.publicnode.com/',
  8453: 'https://base-rpc.publicnode.com/',
  42161: 'https://arb1.arbitrum.io/rpc',
})
const marketRequestLimit = 40
const collectProxy = 'https://api.stapleport.com/api/rpc'

export function usesCollectProxy(mode, url) {
  if (mode !== 'delegated') return false
  try {
    return validateRpcUrl(url).replace(/\/+$/, '') === collectProxy
  } catch {
    return false
  }
}

export function retryTime(error, now) {
  if (!['chain_rate_limited', 'collect_rate_limited'].includes(error?.code)) return 0
  const value = error.retryAfter
  const seconds = Number.isSafeInteger(value) && value > 0 ? Math.min(value, 86400) : 60
  return now + seconds * 1000
}
const paymentReads = new Set([
  'eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call', 'eth_getTransactionReceipt',
])

export function failure(code) {
  return Object.assign(new Error(code), { code })
}

export function requireValue(valid, code = 'invalid_evidence') {
  if (!valid) throw failure(code)
}

function externalGatewayResult(method, response, chainId) {
  for (const key of ['chainId', 'chain_id']) {
    if (Object.hasOwn(response, key)) requireValue(response[key] === chainId)
  }
  const { result } = response
  if (method === 'eth_chainId') {
    const tag = '0x' + chainId.toString(16)
    requireValue(result === tag || result === String(chainId))
    return tag
  }
  if (method !== 'eth_getBlockByNumber') return result
  const { number, timestamp } = result
  if (typeof number === 'string' && typeof timestamp === 'string') return result
  requireValue(
    Number.isSafeInteger(number) && number > 0 && number < 2 ** 48 &&
      Number.isSafeInteger(timestamp) && timestamp > 0 && Number.isSafeInteger(timestamp * 1000),
  )
  return { ...result, number: '0x' + number.toString(16), timestamp: '0x' + timestamp.toString(16) }
}

function checkHistory(response, method) {
  if (method !== 'eth_getBlockByNumber' && method !== 'eth_call') return
  const message = response?.error?.message ?? response?.error
  const detail = typeof message === 'string' ? message.slice(0, 512) : ''
  const pruned =
    !/temporar|time(?:d? ?out)|retry|rate limit|busy/i.test(detail) &&
    /missing trie node|historical state.{0,128}(?:not available|unavailable)|(?:state|history|block).{0,80}pruned|archive node required/i.test(
      detail,
    )
  const missing = response?.result === null && response.error == null && response.success !== false
  requireValue(!pruned && !missing)
}

export function validateRpcUrl(value) {
  const input = typeof value === 'string' ? value.trim() : ''
  const invalid = 'invalid_rpc_url'
  requireValue(
    input.length <= 2048 && /^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[^\s?#\\]*)?$/i.test(input),
    invalid,
  )
  let url
  try {
    url = new URL(input)
  } catch {
    throw failure(invalid)
  }
  const host = url.hostname
  const names = host.split('.')
  requireValue(
    host.length <= 253 &&
      names.length >= 2 &&
      /^[a-z]{2,63}$/.test(names.at(-1)) &&
      names.every((name) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) &&
      !/(^|\.)(?:localhost|localdomain|local|internal|private|lan|intranet|intra|home|corp|arpa|test|example|invalid|onion)$/.test(
        host,
      ) &&
      !/(^|\.)(?:nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|local\.gd)$/.test(host),
    invalid,
  )
  return url.href
}

export function validateIndependentRpcUrl(value) {
  const url = validateRpcUrl(value)
  requireValue(!/(^|\.)stapleport\.com$/i.test(new URL(url).hostname), 'invalid_rpc_url')
  return url
}

export function directRpc(chainId) {
  requireValue(Object.hasOwn(RPC, chainId), 'invalid_payment')
  return validateIndependentRpcUrl(RPC[chainId])
}

export function transport(options, mode, market) {
  requireValue(['hosted', 'direct', 'delegated'].includes(mode), 'invalid_payment')
  const injected = options.fetch
  const isolated = typeof injected === 'function' && injected !== globalThis.fetch
  if (market) {
    const enabled = injected === undefined && Object.hasOwn(options, 'enableMarkets') && options.enableMarkets === true
    requireValue(options.testHub === undefined && (isolated || enabled), 'invalid_options')
    requireValue(Number.isSafeInteger(market.chainId) && Object.hasOwn(RPC, market.chainId), 'invalid_payment')
  }
  requireValue(isolated || (options.testHub === undefined && options.now === undefined), 'invalid_options')
  const chainId = market?.chainId ?? 56
  const testingMarket = market && isolated
  const orders = testingMarket ? 'https://collect.invalid/v1/orders' : ORDERS
  const defaultRpc = testingMarket ? 'https://rpc-' + chainId + '.invalid/' : RPC[chainId]
  const target = mode === 'delegated' ? validateRpcUrl(options.rpcUrl) : defaultRpc
  const officialProxy = usesCollectProxy(mode, target)
  const endpoint = officialProxy ? collectProxy : target
  const envelope = mode === 'delegated' && /\/api\/rpc\/*$/.test(endpoint)
  const send = injected ?? ((url, init) => globalThis.fetch(url, init))
  const now = isolated && options.now ? options.now : Date.now
  let remaining = marketRequestLimit

  function reserve(count) {
    if (!market) return
    requireValue(count <= remaining)
    remaining -= count
  }

  async function request(url, body, chain = false, bearer) {
    const unavailable = chain ? 'chain_unavailable' : 'collect_unavailable'
    let response
    try {
      response = await send(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      })
    } catch {
      throw failure(unavailable)
    }
    requireValue(
      response &&
        !response.redirected &&
        (!response.url || response.url === url) &&
        (response.status < 300 || response.status >= 400),
      unavailable,
    )
    if (response.status === 429) {
      const error = failure(chain ? 'chain_rate_limited' : 'collect_rate_limited')
      const hint = response.headers?.get('Retry-After') ?? ''
      const retry = /^\d+$/.test(hint) ? Number(hint) :
        /GMT$/i.test(hint) ? Math.ceil((Date.parse(hint) - now()) / 1000) : 0
      if (Number.isSafeInteger(retry) && retry > 0) error.retryAfter = retry
      throw error
    }
    const creating = !chain && url === orders
    if (creating && response.status === 409) throw failure('channel_conflict')
    if (creating && response.status === 400) throw failure('collect_rejected')
    if (bearer && [400, 401, 403, 409].includes(response.status)) {
      const error = await response.json().catch(() => null)
      const code = error?.success === false ? error.error : null
      if (code === 'invalid_signature') throw failure('invalid_signature')
      if (['rule_changed', 'scope_mismatch', 'authorization_changed', 'authorization_mismatch', 'authorization_conflict',
        'route_mismatch', 'router_changed'].includes(code))
        throw failure('policy_changed')
      if (['policy_inactive', 'policy_paused', 'policy_expiring', 'authorization_required'].includes(code))
        throw failure('policy_inactive')
      if (['below_floor', 'insufficient_net', 'invoice_over_limit', 'quote_over_limit', 'budget_exhausted',
        'slots_exhausted', 'slot_used', 'request_conflict', 'channel_taken', 'policy_address_conflict'].includes(code))
        throw failure('policy_rejected')
      throw failure(unavailable)
    }
    requireValue(response.status === 200 || (creating && response.status === 201), unavailable)
    try {
      return await response.json()
    } catch {
      throw failure(unavailable)
    }
  }

  async function order(collectId, body) {
    requireValue(mode === 'hosted', 'invalid_payment')
    reserve(1)
    const url = collectId ? orders + '/' + collectId + '?chain_id=' + chainId + '&fresh=1' : orders
    const data = await request(url, body)
    requireValue(data?.success === true && data.order, 'collect_unavailable')
    return data.order
  }

  async function policy(action, { bearer, shopId, treasury }, fields = {}) {
    requireValue(mode === 'hosted' && market && /^[a-f0-9]{64}$/.test(bearer) &&
      ['context', 'authorize', 'orders', 'status', 'release'].includes(action), 'invalid_options')
    reserve(1)
    const url = new URL('/v1/policy/' + action, orders).href
    const data = await request(url, { ...fields, chainId, token: market.token, treasury, shopId }, false, bearer)
    requireValue(data?.success === true, 'collect_unavailable')
    return data
  }

  async function rpc(calls, { history = false } = {}) {
    if (market) requireValue(calls.length > 0 && calls.every(([method]) => paymentReads.has(method)), 'invalid_payment')
    reserve(envelope ? calls.length : 1)
    const batch = calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }))
    if (envelope) {
      return Promise.all(
        batch.map(async (item) => {
          const chain = officialProxy ? { chain_id: chainId } : { chainId }
          const value = await request(endpoint, { ...chain, request: { ...item, id: 0 } }, true)
          if (officialProxy) requireValue(value?.chain_id === chainId, 'chain_unavailable')
          if (history) checkHistory(value, item.method)
          requireValue(
            value?.success === true && value.result != null && !('error' in value),
            'chain_unavailable',
          )
          return officialProxy ? value.result : externalGatewayResult(item.method, value, chainId)
        }),
      )
    }
    const raw = await request(endpoint, batch, true)
    requireValue(Array.isArray(raw) && raw.length === calls.length, 'chain_unavailable')
    const results = new Map()
    for (const entry of raw) {
      const id = entry?.id
      requireValue(
        Number.isInteger(id) && id >= 0 && id < batch.length && !results.has(id) && entry.jsonrpc === '2.0',
        'chain_unavailable',
      )
      if (history) checkHistory(entry, batch[id].method)
      requireValue(
        !('error' in entry) &&
          (entry.result != null ||
            (batch[id].method === 'eth_getTransactionReceipt' && entry.result === null)),
        'chain_unavailable',
      )
      results.set(id, entry.result)
    }
    return batch.map(({ id }) => results.get(id))
  }

  async function estimate(amount) {
    requireValue(market && mode === 'hosted', 'invalid_payment')
    reserve(1)
    const url = new URL('/v1/estimate', orders)
    url.search = new URLSearchParams({ view: 'collection_quote', chain_id: String(chainId), token: market.token, amount })
    return request(url.href)
  }

  async function health() {
    requireValue(mode === 'hosted', 'invalid_payment')
    reserve(1)
    const info = await request(new URL('/api/health', orders).href)
    return info?.status === 'ok' && Array.isArray(info.chains) && info.chains.includes(chainId)
  }

  return { now, order, rpc, health, market, estimate, policy }
}
