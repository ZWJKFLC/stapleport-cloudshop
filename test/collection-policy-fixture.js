import assert from 'node:assert/strict'
import { encodeAbiParameters, hashTypedData, keccak256, parseAbiParameters, parseUnits, stringToHex, zeroHash } from 'viem'
import { one } from '../src/basic.js'
import { HUB } from '../src/payment/market.js'
import { marketId } from './multichain-fixture.js'
import { hash, treasury } from './shop-fixture.js'

const routes = {
  1: ['0x7a250d5630b4cf539739df2c5dacb4c659f2488d', '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'],
  56: ['0x10ed43c718714eb63d5aa57b78b54704e256024e', '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'],
  8453: ['0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24', '0x4200000000000000000000000000000000000006'],
  42161: ['0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24', '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'],
}
const executor = '0x16b2556739fe24a2a52f37dfd1fc7dbffc579257'
const prefix = 'https://collect.invalid/v1/policy/'
const resource = 'collection/policy/'
export const units = (asset) => parseUnits('0.1', asset.decimals)
const offline = () => new Response(null, { status: 503 })
const failed = (error) => Response.json({ success: false, error }, { status: 409 })

export function policyFixture(t, { s, net }, asset) {
  const { chainId, token, decimals, symbol } = asset
  const [router, wrapped] = routes[chainId]
  const start = Math.floor(net.now() / 1000)
  const selected = { marketId: marketId(asset) }
  const form = {
    ...selected, key: s.key, maxFee: '0.02', minNet: '0.08', totalCap: '0.05', maxGasAdvance: '0.0001',
    maxBps: 2000, slots: 8, deadline: start + 43200, allowDeferred: true,
  }
  const document = {
    chainId, token, decimals, version: 1, issuedAt: start - 60, expiresAt: start + 86400, active: true,
    ttl: 60, previewGas: 400000, maxBidWei: '200000000', minGross: '0.1', maxFee: '0.03', minNet: '0.01',
    reserveBps: 0, markupBps: 0, flat: '0',
  }
  const state = { nonce: '0', activeDigest: zeroHash, spentToken: '0', usedMask: '0' }
  const errors = [], calls = [], orders = new Map(), wallets = new Map()
  const admin = (action, body = selected) => s.admin(resource + action, body)
  const request = (action, body = selected) => s.request('/api/admin/' + resource + action, body, 'admin')
  const prepare = async (overrides) => {
    const draft = await admin('prepare', { ...form, ...overrides })
    assert.equal(hashTypedData(draft.typedData), draft.digest)
    assert.equal(draft.expiresAt, net.now() + 300000)
    assert.match(draft.challenge, /^[a-f0-9]{32}$/)
    f.draft = draft
    f.allowDeferred = overrides?.allowDeferred ?? form.allowDeferred
    return { ...selected, key: s.key, challenge: draft.challenge, signature: hash() }
  }
  const authorize = async (overrides) => {
    const signed = await prepare(overrides)
    const { current } = await admin('authorize', signed)
    assert.deepEqual(current, { policy: f.draft.typedData.message, digest: f.draft.digest,
      enabled: true, allowDeferred: overrides?.allowDeferred ?? true })
    return signed
  }
  const f = { admin, request, prepare, authorize, selected, form, state, document, calls, orders, legacy: 0 }
  async function create(order, init) {
    const { channel: id, authorization, ...rest } = order
    const { signature, salts, policy } = f.registration
    const { digest } = f.draft
    assert.equal(authorization, digest)
    const index = 3
    const cap = BigInt(policy.maxTokenIn)
    const channel = keccak256(encodeAbiParameters(
      parseAbiParameters('bytes32, bytes32, uint256, bytes32, bytes32, uint256, uint256'),
      [digest, keccak256(signature), BigInt(index), salts[index],
        keccak256(stringToHex(JSON.stringify([digest, id]))), units(asset), cap],
    )).slice(2, 34)
    const response = await net.fetch('https://collect.invalid/v1/orders', {
      ...init, headers: {}, body: JSON.stringify({ ...rest, channel }),
    })
    const { order: issued } = await response.json()
    const record = net.orders.get(marketId(asset) + '/' + issued.wallet_address).order
    record.id = 'pc_' + id
    record.policy = { digest, request_id: id, index, max_charge: String(cap), deferred: true, released: false }
    orders.set(record.id, record)
    return record
  }
  async function handle(action, data, init) {
    const { treasury: wallet, shopId, ...rest } = data
    assert.equal(wallet, action === 'status' || action === 'release' ? treasury : f.wallet ?? treasury)
    assert.equal(rest.token, token)
    assert.equal(rest.chainId, chainId)
    if (action === 'context') {
      if (f.offline) return offline()
      return Response.json({ success: true, document, ...state, time: Math.floor(net.now() / 1000),
        scope: { deployment: 'mainnet', chainId, sourceChainId: chainId, token, symbol, decimals,
          hub: HUB, executor, router, wrapped, treasury: wallet, shopId } })
    }
    if (action === 'authorize') {
      const { registration } = data
      assert.deepEqual(registration.policy, f.draft.typedData.message)
      assert.equal(new Set(registration.salts).size, form.slots)
      assert.equal(registration.salts.length, form.slots)
      assert.equal(registration.allowDeferred, f.allowDeferred)
      if (f.reject) return failed(f.reject)
      f.registration = registration
      if (f.uncertain) return offline()
      return Response.json({ success: true, digest: f.draft.digest, slots: registration.salts.length })
    }
    if (f.reject && action === 'orders') return failed(f.reject)
    const order = action === 'orders' ? await create(data.order, init) : orders.get(data.id)
    if (action !== 'orders') assert.equal(data.authorization, order.policy.digest)
    order.live_balance = order.status === 'executed' ? '0' : order.live_received
    if (order.status !== 'executed') {
      if (order.live_balance === order.expect_amount || order.policy.superseded) order.status = 'funded'
      else if (net.now() >= order.expires_at.ms) order.status = 'expired'
    }
    if (action === 'release') {
      const row = await one(s.env.DB, 'SELECT * FROM orders WHERE channel=?', order.policy.request_id)
      assert.equal(row.state, 'delivered')
      assert.ok(row.verified)
      assert.equal(row.received, row.accepted)
      assert.equal((await one(s.env.DB, "SELECT count(*) AS n FROM codes WHERE state='sent' AND owner=?", row.id)).n, 1)
      assert.equal(order.status, 'funded')
      assert.equal(order.policy.released, false)
      if (f.drop) return offline()
      order.policy.released = true
      if (f.lost) return offline()
    }
    const result = structuredClone(order)
    if (result.executed) {
      const account = net.orders.get(marketId(asset) + '/' + order.wallet_address)
      Object.assign(result.executed, {
        gross: String(account.due), net: String(account.net), sold: String(account.due - account.net),
        block: Number(account.receipt.blockNumber), blockHash: account.receipt.blockHash,
      })
    }
    f.change?.(action, result)
    return Response.json({ success: true, order: result })
  }
  s.options.payment.fetch = async (url, init) => {
    try {
      const auth = new Headers(init.headers).get('authorization')
      if (!url.startsWith(prefix)) {
        assert.equal(auth, null)
        if (url.startsWith('https://collect.invalid/v1/orders')) f.legacy++
        return net.fetch(url, init)
      }
      const action = url.slice(prefix.length)
      calls.push(action)
      assert.match(auth, /^Bearer [a-f0-9]{64}$/)
      assert.equal(init.redirect, 'manual')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.method, 'POST')
      const data = JSON.parse(init.body)
      const bearer = auth.slice(7)
      if (!wallets.has(data.treasury)) {
        assert.ok(![...wallets.values()].includes(bearer))
        wallets.set(data.treasury, bearer)
      }
      f.bearer = wallets.get(data.treasury)
      assert.equal(bearer, f.bearer)
      assert.equal(data.shopId, keccak256('0x' + bearer))
      assert.ok(!init.body.includes(bearer))
      return await handle(action, data, init)
    } catch (err) {
      errors.push(err)
      throw err
    }
  }
  t.after(() => assert.deepEqual(errors, []))
  return f
}
