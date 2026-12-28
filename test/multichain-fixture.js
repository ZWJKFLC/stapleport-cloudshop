import assert from 'node:assert/strict'
import { id, one } from '../src/basic.js'
import { HUB, pathFor } from '../src/payment/evm.js'
import { blockAt, fixture, markets } from './market-fixture.js'
import { local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

export const marketId = ({ chainId, token }) => chainId + '/' + token
export const bscTether = markets.find((m) => m.chainId === 56 && m.symbol === 'USDT')
export const base = markets.find((m) => m.chainId === 8453)
export const orderRow = (s, order) => one(s.env.DB, 'SELECT * FROM orders WHERE id=?', order.id)
const lags = { 1: 932, 56: 2, 8453: 955, 42161: 1000 }
const epoch = Number(blockAt(0).timestamp) * 1000
const origin = Number(blockAt(0).number)
const collect = 'https://collect.invalid/v1/orders'
const rpc = (chain) => 'https://rpc-' + chain + '.example.org/api/rpc'
const wallet = (path) => '0x' + path.slice(-40)
const word = (n) => BigInt(n).toString(16).padStart(64, '0')
const encode = (...values) => '0x' + values.map(word).join('')
const key = (asset, address) => marketId(asset) + '/' + address

export function network(t, mode) {
  const errors = []
  const orders = new Map()
  const entries = []
  const receipts = new Map()
  const reads = []
  let second = 0
  const now = () => epoch + second * 1000
  const balance = (asset, address, at) => {
    const account = key(asset, address)
    let received = 0n, swept = 0n
    for (const move of entries) {
      if (move.account !== account || move.at > at) continue
      received += move.incoming
      swept += move.outgoing
    }
    return { received, swept }
  }
  function fund(asset, address, at, incoming) {
    const account = key(asset, address)
    entries.push({ account, at, incoming, outgoing: 0n })
    const hosted = orders.get(account)
    if (hosted) hosted.order.live_received = String(BigInt(hosted.order.live_received) + incoming)
  }
  function sweep(asset, address, at, value) {
    const account = key(asset, address)
    const { received, swept } = balance(asset, address, at)
    const outgoing = value ?? received - swept
    assert.ok(outgoing > 0n && outgoing <= received - swept)
    entries.push({ account, at, incoming: 0n, outgoing })
    const hosted = orders.get(account)
    if (!hosted || outgoing !== hosted.due) return
    const { order, receipt } = hosted.sweep(at)
    const tx = pathFor('sweep:' + order.channel)
    order.executed.tx = tx
    receipt.transactionHash = tx
    for (const log of receipt.logs) log.transactionHash = tx
    receipt.logs[0].topics[1] = encode(address)
    receipt.logs[1].topics[2] = encode(treasury)
    receipt.logs[2].topics[1] = encode(treasury)
    receipt.logs[2].data = receipt.logs[2].data.slice(0, -64) + order.path.slice(2)
    receipts.set(asset.chainId + '/' + tx, receipt)
    return tx
  }
  function hostedOrder(url, init) {
    assert.equal(mode, 'hosted')
    if (url === collect) {
      assert.equal(init.method, 'POST')
      const input = JSON.parse(init.body)
      const { channel, chain_id: chainId, token, expect_amount: price } = input
      assert.deepEqual(input, { chain_id: chainId, kind: 'order', token, treasury, channel, expect_amount: price })
      assert.match(channel, /^[a-f0-9]{32}$/)
      const asset = markets.find((m) => m.chainId === chainId && m.token === token)
      assert.ok(asset)
      const path = pathFor(channel)
      const address = wallet(path)
      const account = key(asset, address)
      if (!orders.has(account)) {
        const hosted = fixture(asset, mode, price)
        Object.assign(hosted.order, {
          id: 'SHOP_' + channel, channel, path, treasury, wallet_address: address,
          created_at: { ms: now() }, expires_at: { ms: now() + 1800000 },
        })
        orders.set(account, hosted)
      }
      return orders.get(account).order
    }
    assert.equal(init.method, 'GET')
    for (const { order } of orders.values()) {
      if (url === collect + '/' + order.id + '?chain_id=' + order.chain_id + '&fresh=1') return order
    }
    assert.fail('unknown Collect order')
  }
  function read(chainId, { method, params, jsonrpc }) {
    assert.equal(jsonrpc, '2.0')
    reads.push({ chainId, method, params })
    const final = second - lags[chainId]
    if (method === 'eth_chainId') return '0x' + (net.reportedChain ?? chainId).toString(16)
    const [arg, tag] = params
    if (method === 'eth_getBlockByNumber') {
      assert.equal(tag, false)
      if (arg === 'latest') return blockAt(second)
      if (arg === 'finalized') return blockAt(final)
      assert.match(arg, /^0x[a-f0-9]+$/)
      return blockAt(Number(arg) - origin)
    }
    if (method === 'eth_getTransactionReceipt') {
      const receipt = receipts.get(chainId + '/' + arg)
      assert.ok(receipt)
      return receipt
    }
    assert.match(tag, /^0x[a-f0-9]+$/)
    const at = Number(tag) - origin
    assert.ok(at <= final)
    const tokenFor = (address) => markets.find((m) => m.chainId === chainId && m.token === address)
    if (method === 'eth_getCode') {
      assert.ok(arg === HUB || tokenFor(arg))
      return '0x60cafe'
    }
    assert.equal(method, 'eth_call')
    const { to, data } = arg
    if (data === '0x313ce567') return encode(tokenFor(to).decimals)
    assert.equal(to, HUB)
    if (data === '0xe51a9fea') return encode(1)
    const path = '0x' + data.slice(-64)
    const address = wallet(path)
    if (data === '0xe79bd9dd' + word(treasury) + word(path)) return encode(address)
    const token = '0x' + data.slice(10).match(/.{64}/g)[4].slice(-40)
    assert.equal(data, '0x25b9516b' + encode(treasury, 64, 1, 32, token, 64, 1, path).slice(2))
    const { received, swept } = balance(tokenFor(token), address, at)
    return encode(32, 1, 32, 64, received, 1, path, token, address, received - swept, swept, received)
  }
  async function fetch(url, init) {
    try {
      assert.equal(init.credentials, 'omit')
      assert.equal(init.redirect, 'manual')
      if (url === collect || url.startsWith(collect + '/')) {
        return Response.json({ success: true, order: hostedOrder(url, init) })
      }
      assert.equal(init.method, 'POST')
      const delegated = mode === 'delegated'
      const chain = Object.keys(lags).find((c) => url === (delegated ? rpc(c) : 'https://rpc-' + c + '.invalid/'))
      assert.ok(chain, 'unrecognized payment endpoint ' + url)
      if (net.offline) return new Response(null, { status: 503 })
      const body = JSON.parse(init.body)
      if (delegated) {
        assert.equal(body.chainId, Number(chain))
        return Response.json({ success: true, result: read(body.chainId, body.request) })
      }
      return Response.json(body.map((r) => ({
        jsonrpc: r.jsonrpc, id: r.id, result: read(Number(chain), r),
      })).reverse())
    } catch (err) {
      errors.push(err)
      throw err
    }
  }
  const net = { now, fetch, reads, orders, fund, sweep, at(value) { second = value } }
  t.after(() => assert.deepEqual(errors, []))
  return net
}

export async function enable(s, assets) {
  const { paymentMarkets, shop } = await s.dash()
  await s.admin('payment-markets', {
    version: paymentMarkets.version, enabled: assets.map(marketId), acknowledged: true, key: s.key,
    treasury: shop.treasury, paymentMode: shop.paymentMode,
  })
}

async function peer(t, net) {
  const issuer = await store(t, { origin: 'https://warehouse.example' })
  issuer.sim.step(net.now() - issuer.sim.clock())
  await issuer.open(merchant({
    paymentMode: 'direct', firstProduct: local({ wholesale: '0.05', codes: ['WHOLESALE-A', 'WHOLESALE-B'] }),
  }))
  const dealer = await issuer.admin('dealer', { name: 'Retail' })
  return {
    supplier: { kind: 'peer', name: 'Warehouse', origin: issuer.origin, key: dealer.key, secret: dealer.secret },
    fetch: issuer.remote,
    code: 'WHOLESALE-A',
    ledger: () => issuer.admin('dealers/' + dealer.id + '/ledger'),
    async credit(s, path) {
      const reference = id()
      const invoice = await s.admin(path + 'topup', { amount: '1', reference })
      issuer.sim.fund(invoice.address)
      issuer.sim.step()
      await issuer.tick()
      const posted = await s.admin(path + 'topup/' + reference)
      assert.equal(posted.state, 'delivered')
      issuer.sim.step()
    },
  }
}

export async function supplierShop(t, mode, { kind = 'dujiao', price = '0.1' } = {}) {
  const net = network(t, mode)
  const upstream = kind === 'peer' ? await peer(t, net) : createSupplyFixture({ price: '0.30', balance: '5.00' })
  const dispatches = []
  const s = await store(t, {
    env: { SHOP_RPC_URL: rpc(56), SHOP_RPC_URL_1: rpc(1), SHOP_RPC_URL_8453: rpc(8453), SHOP_RPC_URL_42161: rpc(42161) },
    options: {
      payments: undefined, clock: net.now, payment: { fetch: net.fetch, now: net.now },
      async vendorFetch(url, init) {
        if (init.method === 'POST' && init.body) {
          const data = JSON.parse(init.body)
          const orderId = kind === 'peer' ? data.action === 'purchase' && data.orderId : data.downstream_order_no
          if (orderId) dispatches.push(await orderRow(s, { id: orderId }))
        }
        return upstream.fetch(url, init)
      },
    },
  })
  await s.open(merchant({ paymentMode: mode }))
  const initial = await s.dash()
  assert.equal(initial.retailMinimum, '0.1')
  assert.equal(initial.paymentMarkets.version, 0)
  assert.deepEqual(initial.paymentMarkets.enabled, [marketId(bscTether)])
  assert.deepEqual(initial.paymentMarkets.choices.map((m) => m.id).sort(), markets.map(marketId).sort())
  assert.deepEqual([...initial.paymentMarkets.supported].sort(), markets.map(marketId).sort())
  await enable(s, markets)
  const { paymentMarkets } = await s.dash()
  assert.equal(paymentMarkets.version, 1)
  assert.deepEqual([...paymentMarkets.enabled].sort(), markets.map(marketId).sort())
  const path = 'suppliers/' + (await s.admin('supplier', upstream.supplier)).id + '/'
  if (kind === 'peer') await upstream.credit(s, path)
  const [item] = (await s.admin(path + 'catalogue')).items
  const { id: productId } = await s.admin(path + 'import', {
    productId: item.productId, skuId: item.skuId, active: true, expectedCost: item.price,
    currency: item.currency, price,
  })
  async function invoice(asset) {
    const token = proof()
    const body = purchase(productId, { price, expectedAmount: price, marketId: marketId(asset) })
    const choice = paymentMarkets.choices.find((m) => m.id === body.marketId)
    for (const [k, v] of Object.entries(asset)) assert.equal(choice[k], v)
    const quote = await s.data('/api/quote', body)
    assert.equal(quote.amount, price)
    assert.deepEqual(quote.market, choice)
    const order = await s.order(token, body)
    assert.equal(order.state, 'pending')
    assert.deepEqual(order.market, choice)
    assert.equal(order.amount, price)
    assert.equal(order.received, '0')
    assert.match(order.address, /^0x[a-f0-9]{40}$/)
    assert.deepEqual(order.codes, [])
    return { order, body, token, choice, refreshAdmin: () => s.admin('orders/' + order.id + '/refresh', {}) }
  }
  return { s, net, upstream, dispatches, invoice }
}
