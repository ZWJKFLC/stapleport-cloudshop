const ORDERS = 'https://api.stapleport.com/v1/orders'
const RPC = 'https://bsc-dataseed.bnbchain.org/'

export function failure(code) {
  return Object.assign(new Error(code), { code })
}

export function requireValue(valid, code = 'invalid_evidence') {
  if (!valid) throw failure(code)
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

export function transport(options, mode) {
  requireValue(['hosted', 'direct', 'delegated'].includes(mode), 'invalid_payment')
  const endpoint = mode === 'delegated' ? validateRpcUrl(options.rpcUrl) : RPC
  const envelope = mode === 'delegated' && /\/api\/rpc\/*$/.test(endpoint)
  const send = options.fetch ?? ((url, init) => globalThis.fetch(url, init))
  const isolated = typeof options.fetch === 'function' && options.fetch !== globalThis.fetch
  requireValue(isolated || (options.testHub === undefined && options.now === undefined), 'invalid_options')
  const now = isolated && options.now ? options.now : Date.now

  async function request(url, body, chain = false) {
    const unavailable = chain ? 'chain_unavailable' : 'collect_unavailable'
    let response
    try {
      response = await send(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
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
      const retry = Number(response.headers?.get('Retry-After'))
      if (Number.isSafeInteger(retry) && retry > 0) error.retryAfter = retry
      throw error
    }
    const creating = !chain && url === ORDERS
    if (creating && response.status === 409) throw failure('channel_conflict')
    if (creating && response.status === 400) throw failure('collect_rejected')
    requireValue(response.status === 200 || (creating && response.status === 201), unavailable)
    try {
      return await response.json()
    } catch {
      throw failure(unavailable)
    }
  }

  async function order(collectId, body) {
    requireValue(mode === 'hosted', 'invalid_payment')
    const url = collectId ? ORDERS + '/' + collectId + '?chain_id=56&fresh=1' : ORDERS
    const data = await request(url, body)
    requireValue(data?.success === true && data.order, 'collect_unavailable')
    return data.order
  }

  async function rpc(calls, { history = false } = {}) {
    const batch = calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }))
    if (envelope) {
      return Promise.all(
        batch.map(async (item) => {
          const value = await request(endpoint, { chainId: 56, request: { ...item, id: 0 } }, true)
          if (history) checkHistory(value, item.method)
          requireValue(
            value?.success === true && value.result != null && !('error' in value),
            'chain_unavailable',
          )
          return value.result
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

  async function health() {
    requireValue(mode === 'hosted', 'invalid_payment')
    const info = await request(new URL('/api/health', ORDERS).href)
    return info?.status === 'ok' && Array.isArray(info.chains) && info.chains.includes(56)
  }

  return { now, order, rpc, health }
}
