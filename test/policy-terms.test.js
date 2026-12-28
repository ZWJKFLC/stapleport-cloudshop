import test from 'node:test'
import assert from 'node:assert/strict'
import {
  concatHex, encodeAbiParameters, hashTypedData, keccak256, maxUint256, parseAbiParameters,
  parseUnits, stringToHex, toHex, zeroAddress, zeroHash,
} from 'viem'
import { HUB, markets } from '../src/payment/market.js'
import { policyRuleHash, preparePolicy, validatePolicyContext } from '../src/payment/policy-terms.js'

const routes = {
  1: ['0x7a250d5630b4cf539739df2c5dacb4c659f2488d', '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'],
  56: ['0x10ed43c718714eb63d5aa57b78b54704e256024e', '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'],
  8453: ['0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24', '0x4200000000000000000000000000000000000006'],
  42161: ['0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24', '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'],
}
const now = 1800000000
const executor = '0x16b2556739fe24a2a52f37dfd1fc7dbffc579257'
const treasury = '0x' + '1'.repeat(40)
const word = (n) => toHex(n, { size: 32 })
const shopId = word(42)
const salts = [0xaa, 0xbb, 0xcc, 0xdd, 0xee].map(word)
const form = {
  maxFee: '0.02', minNet: '0.08', totalCap: '0.05', maxGasAdvance: '0.000000123456789123',
  slots: salts.length, maxBps: 2000, deadline: now + 600, allowDeferred: true,
}
const unavailable = { status: 503, code: 'policy_unavailable' }
const invalid = { status: 400, code: 'invalid_policy' }
const inactive = { status: 409, code: 'policy_inactive' }
const catalog = markets.map((m) => ({ ...m, id: m.chainId + '/' + m.token }))

function sample({ chainId, token, symbol, decimals } = catalog[0]) {
  const [router, wrapped] = routes[chainId]
  return {
    success: true,
    scope: {
      deployment: 'mainnet', chainId, sourceChainId: chainId, token, symbol, decimals, router, wrapped,
      hub: HUB, treasury, executor, shopId,
    },
    document: {
      chainId, token, decimals, version: 7, issuedAt: now - 200, expiresAt: now + 900, active: true,
      ttl: 180, previewGas: 705000, maxBidWei: '1000000000', minGross: '0.10', maxFee: '0.02',
      minNet: '0.08', reserveBps: 400, markupBps: 100, flat: '0.00005',
    },
    nonce: '9007199254740993', activeDigest: zeroHash, spentToken: '0', usedMask: '0', time: now - 1,
  }
}
const context = (raw = sample(), market = catalog[0]) => validatePolicyContext(raw, market, treasury, shopId, now)

function rootFor(values) {
  const tuple = parseAbiParameters('uint256,bytes32')
  const level = (nodes) => nodes.length === 1 ? nodes[0] : level(
    Array.from({ length: Math.ceil(nodes.length / 2) }, (_, i) => {
      const pair = [nodes[2 * i], nodes[2 * i + 1] ?? nodes[2 * i]].sort()
      return keccak256(concatHex(pair))
    }),
  )
  return level(values.map((salt, i) => keccak256(encodeAbiParameters(tuple, [BigInt(i), salt]))))
}

for (const m of catalog) {
  test(m.id + ' produces canonical Collect v2 JSON with the selected limits and domain', () => {
    const raw = sample(m)
    const { scope, document } = raw
    raw.document = Object.fromEntries(Object.entries(document).reverse())
    const c = context(raw, m)
    const { typedData, digest } = preparePolicy(c, form, salts)
    const message = {
      treasury, token: m.token, executor, router: scope.router, shopId, root: rootFor(salts),
      slots: '5', maxGasAdvance: '123456789123', maxTokenIn: String(parseUnits(form.maxFee, m.decimals)),
      minTreasuryOut: String(parseUnits(form.minNet, m.decimals)), totalTokenCap: String(parseUnits(form.totalCap, m.decimals)),
      validAfter: String(raw.time), deadline: String(form.deadline), nonce: raw.nonce,
      ruleHash: keccak256(stringToHex(JSON.stringify(['collect-lean-v2', document, true]))), maxBps: '2000',
    }
    const domain = { name: 'Stapleport Collect', version: '2', chainId: m.chainId, verifyingContract: HUB }
    const LeanPolicy = Object.keys(message).map((name, i) => ({
      name, type: i < 4 ? 'address' : ['shopId', 'root', 'ruleHash'].includes(name) ? 'bytes32' : 'uint256',
    }))
    const EIP712Domain = [
      { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
    ]
    assert.deepEqual(typedData, { domain, types: { EIP712Domain, LeanPolicy }, primaryType: 'LeanPolicy', message })
    assert.deepEqual(JSON.parse(JSON.stringify(typedData)), typedData)
    assert.equal(hashTypedData({ domain, types: { LeanPolicy }, primaryType: 'LeanPolicy', message }), digest)
    assert.equal(policyRuleHash(c, true), message.ruleHash)
    const immediate = preparePolicy(c, { ...form, allowDeferred: false }, salts)
    assert.equal(policyRuleHash(c, false), immediate.typedData.message.ruleHash)
    assert.notEqual(immediate.typedData.message.ruleHash, message.ruleHash)
    assert.notEqual(immediate.digest, digest)
  })
}

test('context contains only validated immutable fields and cannot be replaced by a client copy', () => {
  const raw = { ...sample(), signer: 'ignored', types: { arbitrary: true }, privateMetadata: 'ignored' }
  const c = context(raw)
  assert.deepEqual(Object.keys(c), ['scope', 'document', 'nonce', 'activeDigest', 'spentToken', 'usedMask', 'time'])
  const initial = preparePolicy(c, form, salts)
  raw.scope.executor = treasury
  raw.document.version++
  assert.deepEqual(preparePolicy(c, form, salts), initial)
  assert.throws(() => { c.scope.token = treasury }, TypeError)
  assert.throws(() => { c.document.flat = '0' }, TypeError)
  assert.throws(() => preparePolicy({ ...c, nonce: '0' }, form, salts), unavailable)
  assert.throws(() => policyRuleHash({ ...c }, true), unavailable)
})

test('scope pins the exact market, deployment, treasury, executor, route and store', () => {
  const raw = sample()
  for (const change of [
    { chainId: 31391 }, { sourceChainId: 1 }, { deployment: undefined }, { deployment: 'fork' },
    { hub: zeroAddress }, { hub: treasury }, { router: raw.scope.wrapped }, { wrapped: raw.scope.router },
    { token: catalog[1].token }, { decimals: 6 }, { symbol: 'USDC' }, { treasury: executor },
    { shopId: word(43) }, { executor: '0x' + '2'.repeat(40) }, { domain: { chainId: 1 } },
  ]) assert.throws(() => context({ ...raw, scope: { ...raw.scope, ...change } }), unavailable)
  for (const change of [
    { id: catalog[1].id }, { token: treasury }, { chainId: 31391 }, { chainId: '56' }, { decimals: 6 }, { symbol: 'USDC' },
  ]) assert.throws(() => context(raw, { ...catalog[0], ...change }), unavailable)
  for (const value of [executor, HUB, raw.scope.router, raw.scope.wrapped, raw.scope.token, zeroAddress, '0x12']) {
    const conflict = { ...raw, scope: { ...raw.scope, treasury: value } }
    assert.throws(() => validatePolicyContext(conflict, catalog[0], value, shopId, now), unavailable)
  }
  raw.scope.shopId = zeroHash
  assert.throws(() => validatePolicyContext(raw, catalog[0], treasury, zeroHash, now), unavailable)
})

test('rule validation rejects unpriced, stale, inconsistent and over-budget terms', () => {
  const raw = sample()
  const changed = (fields) => context({ ...raw, document: { ...raw.document, ...fields } })
  for (const fields of [
    { unknown: '0' }, { active: 1 }, { version: 0 }, { chainId: 1 }, { token: catalog[1].token }, { decimals: 6 },
    { issuedAt: 0 }, { expiresAt: now + 0.25 }, { ttl: 0 }, { ttl: 301 }, { maxBidWei: '0' }, { maxBidWei: '1.1' },
    { maxBidWei: String(maxUint256 + 1n) }, { previewGas: 20999 }, { previewGas: 774144 }, { markupBps: -1 },
    { reserveBps: 10001 }, { flat: raw.document.maxFee }, { flat: '1e-7' }, { minGross: '-1' }, { minNet: '0' },
    { minGross: 0.1 }, { maxFee: '00.02' }, { minNet: '0.0000000000000000001' },
  ]) assert.throws(() => changed(fields), unavailable)
  for (const fields of [{ active: false }, { issuedAt: now + 1 }, { expiresAt: now }]) {
    assert.throws(() => changed(fields), inactive)
  }
  const { flat, ...missing } = raw.document
  assert.throws(() => context({ ...raw, document: missing }), unavailable)
  assert.throws(() => context({ ...raw, document: null }), unavailable)
  assert.equal(changed({ minGross: '0', flat: '0', previewGas: 774144, reserveBps: 0, markupBps: 0 }).document.flat, '0')
})

test('only a fresh unoccupied nonce can be used to prepare a new policy', () => {
  const raw = sample()
  for (const value of [null, [], Object.create(raw), { success: true }, { ...raw, success: 'true' }]) {
    assert.throws(() => context(value), unavailable)
  }
  for (const changed of [
    { nonce: 1 }, { nonce: '01' }, { nonce: String(maxUint256 + 1n) }, { nonce: '0x1' },
    { usedMask: '1' }, { spentToken: '1' }, { activeDigest: word(1) }, { activeDigest: '0x00' },
    { time: now - 120 }, { time: now + 6 }, { time: now * 1000 }, { time: String(now) },
  ]) assert.throws(() => context({ ...raw, ...changed }), unavailable)
  const busy = context({ ...raw, activeDigest: word(1), spentToken: '42', usedMask: String(1n << 255n) })
  assert.throws(() => preparePolicy(busy, form, salts), { status: 409, code: 'policy_changed' })
  assert.throws(() => preparePolicy(context(), { ...form, deadline: now }, salts), invalid)
})

test('amounts are strict token and native decimal strings and never round or widen the rule', () => {
  const m = catalog.find((market) => market.decimals === 6)
  const c = context(sample(m), m)
  for (const key of ['minNet', 'maxFee', 'maxGasAdvance', 'totalCap']) {
    for (const n of ['0', '-1', '01', '.1', '1.', '+1', '1e-2', '1 ', 0.1, '1'.repeat(78), null]) {
      assert.throws(() => preparePolicy(c, { ...form, [key]: n }, salts), invalid)
    }
  }
  for (const fields of [
    { maxFee: '0.020001' }, { minNet: '0.079999' }, { totalCap: '1.0000000' }, { totalCap: '0.019999' },
    { maxGasAdvance: '0.0000000000000000001' }, { slots: 0 }, { slots: 257 }, { slots: 1.5 }, { slots: '5' },
    { maxBps: 0 }, { maxBps: 10001 }, { maxBps: 2.5 }, { deadline: c.document.expiresAt + 1 },
    { allowDeferred: 'false' }, { allowDeferred: 1 }, { nonce: '0' }, { treasury }, { router: HUB },
  ]) assert.throws(() => preparePolicy(c, { ...form, ...fields }, salts), invalid)
  const tight = { ...form, maxFee: '0.019999', minNet: '0.080001', maxGasAdvance: '0.000000000000000001' }
  const { message } = preparePolicy(c, tight, salts).typedData
  assert.equal(message.maxTokenIn, '19999')
  assert.equal(message.minTreasuryOut, '80001')
  assert.equal(message.maxGasAdvance, '1')
})

test('unique nonzero slots preserve order and duplicate the final node at each odd layer', () => {
  const c = context()
  for (const list of [null, [], new Array(5), salts.slice(1), [...salts, word(1)], salts.with(0, salts[1]),
    salts.with(0, zeroHash), salts.with(0, '0xaa'), salts.with(0, '0x' + 'A'.repeat(64))]) {
    assert.throws(() => preparePolicy(c, form, list), invalid)
  }
  for (const slots of [1, 3, 8, 17, 256]) {
    const list = Array.from({ length: slots }, (_, i) => word(i + 1))
    const input = { ...form, slots, maxBps: 10000, deadline: c.document.expiresAt }
    const { typedData, digest } = preparePolicy(c, input, list)
    assert.equal(typedData.message.root, rootFor(list))
    assert.equal(digest, hashTypedData(typedData))
    if (slots > 1) assert.notEqual(preparePolicy(c, input, list.reverse()).digest, digest)
  }
})
