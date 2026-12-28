import assert from 'node:assert/strict'
import { checkPayment, issuePayment } from '../src/payment/index.js'

export const markets = [
  { chainId: 1, token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6, symbol: 'USDC' },
  { chainId: 1, token: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6, symbol: 'USDT' },
  { chainId: 56, token: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', decimals: 18, symbol: 'USDC' },
  { chainId: 56, token: '0x55d398326f99059ff775485246999027b3197955', decimals: 18, symbol: 'USDT' },
  { chainId: 8453, token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, symbol: 'USDC' },
  { chainId: 42161, token: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6, symbol: 'USDC' },
  { chainId: 42161, token: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', decimals: 6, symbol: 'USDT' },
]
const lags = { 1: 932, 56: 2, 8453: 955, 42161: 1000 }
const modeRpc = 'https://rpc.vendor.org/api/rpc'
const orders = 'https://collect.invalid/v1/orders'
const hub = '0x16c171e909c29d86267150f004bdd26a6b0d2743'
const treasury = '0x' + '1'.repeat(40)
const address = '0x' + '3'.repeat(40)
const channel = '0123456789abcdef0123456789abcdef'
const path = '0x9a57067ee21cfc99ac55dbc3bc5e6f9461dbd7ffc60b79a12f3e93c9c987f0cf'
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const lean = '0x4bf753ba1e2b7d53317c850c30ecfa0a61ff19f4ded1f7c838a05dd9efbd3092'
const createdAt = 1798358400000
const expiresAt = createdAt + 1800000
const origin = 1_000_000
const word = (n) => BigInt(n).toString(16).padStart(64, '0')
const encode = (...values) => '0x' + values.map(word).join('')
const hex = (n) => '0x' + n.toString(16)
export const blockAt = (second) => ({
  number: hex(origin + second),
  hash: encode(origin + second),
  timestamp: hex(createdAt / 1000 + second),
})
const tx = '0x' + 'a'.repeat(64)

function receipt(token, due, net, second) {
  const { number: blockNumber, hash: blockHash } = blockAt(second)
  const log = (address, topics, data) => ({
    address, topics, data, transactionHash: tx, blockHash, removed: false,
  })
  return {
    status: '0x1', to: hub, transactionHash: tx, blockHash, blockNumber,
    logs: [
      log(token, [transfer, encode(address), encode(hub)], encode(due)),
      log(token, [transfer, encode(hub), encode(treasury)], encode(net)),
      log(hub, [lean, encode(treasury), encode(token)], encode(due, net, 1, 128, 1, path)),
    ],
  }
}

export function fixture({ chainId, token, decimals, symbol }, mode = 'hosted', amount = '0.1') {
  const [whole, fraction = ''] = amount.split('.')
  const due = BigInt(whole + fraction.padEnd(decimals, '0'))
  const net = due - 2n
  const market = { chainId, token, decimals }
  const request = { treasury, channel, amount, createdAt, market, mode }
  const deposits = []
  const f = {
    request, due, net, tx, calls: [], reads: [], errors: [],
    order: {
      kind: 'order', id: 'TEST_ORDER', chain_id: chainId, channel, path, treasury,
      token: { address: token, symbol, decimals, is_native: false },
      wallet_address: address, created_at: { ms: createdAt }, expires_at: { ms: expiresAt },
      expect_amount: String(due), received_base: '0', status: 'pending', live_received: '0',
    },
    at(second, lag = lags[chainId]) {
      f.now = createdAt + second * 1000
      f.tip = second
      f.final = second - lag
      return f
    },
    pay(second, value = due) {
      deposits.push({ second, value })
      f.order.live_received = String(BigInt(f.order.live_received) + value)
      return f
    },
    sweep(second) {
      f.sweepAt = second
      f.receipt = receipt(token, due, net, second)
      Object.assign(f.order, { status: 'executed', executed: { tx } })
      return f
    },
    async issue() {
      const issued = await issuePayment(f.request, f.options)
      f.saved = JSON.parse(JSON.stringify({ ...f.request, ...issued }))
      return issued
    },
    check(override = {}) {
      return checkPayment({ ...f.saved, ...override }, f.options)
    },
  }
  function serve(method, params) {
    f.reads.push([method, params])
    if (method === 'eth_chainId') return hex(chainId)
    if (method === 'eth_getTransactionReceipt') {
      assert.deepEqual(params, [tx])
      return f.receipt
    }
    const [arg, tag] = params
    if (method === 'eth_getBlockByNumber') {
      assert.equal(tag, false)
      if (arg === 'finalized') return blockAt(f.final)
      if (arg === 'latest') return blockAt(f.tip)
      assert.match(arg, /^0x[a-f0-9]+$/)
      return blockAt(Number(arg) - origin)
    }
    assert.match(tag, /^0x[a-f0-9]+$/)
    const at = Number(tag) - origin
    assert.ok(at <= f.final)
    if (method === 'eth_getCode') {
      assert.ok([hub, token].includes(arg))
      assert.equal(at, f.final)
      return '0x60cafe'
    }
    assert.equal(method, 'eth_call')
    const { to, data } = arg
    if (to === token && data === '0x313ce567') return encode(decimals)
    assert.equal(to, hub)
    if (data === '0xe51a9fea') return encode(1)
    if (data === '0xe79bd9dd' + word(treasury) + word(path)) return encode(address)
    assert.equal(data, '0x25b9516b' + encode(treasury, 64, 1, 32, token, 64, 1, path).slice(2))
    const received = deposits.reduce((n, d) => n + (at >= d.second ? d.value : 0n), 0n)
    const swept = at >= f.sweepAt ? due : 0n
    return encode(32, 1, 32, 64, received, 1, path, token, address, received - swept, swept, received)
  }
  function respond(url, init) {
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    if (url === orders || url.startsWith(orders + '/')) {
      assert.equal(mode, 'hosted')
      if (url === orders) {
        assert.equal(init.method, 'POST')
        assert.deepEqual(JSON.parse(init.body), {
          chain_id: chainId, kind: 'order', token, treasury, channel, expect_amount: amount,
        })
      } else {
        assert.equal(init.method, 'GET')
        assert.equal(url, orders + '/TEST_ORDER?chain_id=' + chainId + '&fresh=1')
      }
      return Response.json({ success: true, order: f.order })
    }
    assert.equal(init.method, 'POST')
    assert.equal(url, mode === 'delegated' ? f.options.rpcUrl : 'https://rpc-' + chainId + '.invalid/')
    const body = JSON.parse(init.body)
    const envelope = url.endsWith('/api/rpc')
    if (envelope) {
      assert.equal(body.chainId, chainId)
      assert.equal(body.request.id, 0)
    }
    const batch = envelope ? [body.request] : body
    const entries = batch.map(({ method, params, id, jsonrpc }) => {
      assert.equal(jsonrpc, '2.0')
      const value = serve(method, params)
      const result = f.rewrite ? f.rewrite(method, params, value) : value
      return { id, jsonrpc, result }
    })
    return Response.json(envelope ? { success: true, result: entries[0].result } : entries.reverse())
  }
  f.options = {
    now: () => f.now,
    rpcUrl: modeRpc,
    async fetch(url, init) {
      f.calls.push(url)
      try {
        return respond(url, init)
      } catch (error) {
        f.errors.push(error)
        throw error
      }
    },
  }
  return f.at(20)
}
