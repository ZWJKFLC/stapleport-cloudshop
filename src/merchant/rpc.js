import { directRpc, validateIndependentRpcUrl } from '../payment/transport.js'
import { SweepFailure, check } from './tx-chain.js'

const reads = new Set([
  'eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionReceipt', 'eth_getTransactionByHash',
  'eth_getTransactionCount', 'eth_getBalance', 'eth_gasPrice', 'eth_getCode', 'eth_call', 'eth_estimateGas',
])

function endpoint(chainId, override) {
  try {
    const fallback = directRpc(chainId)
    return override === undefined || override === '' ? fallback : validateIndependentRpcUrl(override)
  } catch {
    throw new SweepFailure('rpc')
  }
}

function results(batch, entries) {
  check(Array.isArray(entries) && entries.length === batch.length, 'rpc')
  const replies = new Map()
  for (const item of entries) {
    const id = item?.id
    check(Number.isInteger(id) && id >= 0 && id < batch.length && !replies.has(id) &&
      item.jsonrpc === '2.0' && item.success !== false && !('error' in item) && Object.hasOwn(item, 'result') &&
      (item.result != null || (item.result === null && batch[id].method === 'eth_getTransactionReceipt')), 'rpc')
    replies.set(id, item.result)
  }
  return batch.map(({ id }) => replies.get(id))
}

export function merchantRpc(chainId, override, fetch) {
  const url = endpoint(chainId, override)
  async function post(calls) {
    try {
      const batch = calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }))
      const response = await fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify(batch),
      })
      check(response?.status === 200 && !response.redirected && (!response.url || response.url === url), 'rpc')
      return results(batch, await response.json())
    } catch {
      throw new SweepFailure('rpc')
    }
  }

  async function rpc(calls) {
    check(Array.isArray(calls) && calls.length > 0 && calls.length <= 10 &&
      calls.every((entry) => Array.isArray(entry) && entry.length === 2 &&
        reads.has(entry[0]) && Array.isArray(entry[1])), 'rpc')
    return post(calls)
  }

  async function broadcast(raw, hash) {
    const [result] = await post([['eth_sendRawTransaction', [raw]]])
    check(typeof result === 'string' && result.toLowerCase() === hash, 'rpc')
  }

  return { rpc, broadcast }
}
