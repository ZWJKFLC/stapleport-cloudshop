import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { requireThat } from '../basic.js'
import { HUB, markets } from './market.js'

const executor = '0x16b2556739fe24a2a52f37dfd1fc7dbffc579257'
const deploymentFor = (sourceChainId) => ({ deployment: 'mainnet', sourceChainId, hub: HUB, executor })
const routes = {
  1: {
    router: '0x7a250d5630b4cf539739df2c5dacb4c659f2488d',
    wrapped: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  },
  56: {
    router: '0x10ed43c718714eb63d5aa57b78b54704e256024e',
    wrapped: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
  },
  8453: {
    router: '0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24',
    wrapped: '0x4200000000000000000000000000000000000006',
  },
  42161: {
    router: '0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24',
    wrapped: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
  },
}
const ruleFields = [
  'chainId', 'token', 'decimals', 'version', 'issuedAt', 'expiresAt', 'active',
  'ttl', 'previewGas', 'maxBidWei', 'minGross', 'maxFee', 'minNet', 'reserveBps', 'markupBps', 'flat',
]
const formFields = ['maxFee', 'minNet', 'totalCap', 'maxGasAdvance', 'maxBps', 'slots', 'deadline', 'allowDeferred']
const contextFields = ['success', 'scope', 'document', 'nonce', 'activeDigest', 'spentToken', 'usedMask', 'time']
const checkedAt = new WeakMap()
const zeroHash = '0x' + '0'.repeat(64)
const singlePathGas = 774144
const verify = (ok) => requireThat(ok, 503, 'policy_unavailable')
const valid = (ok) => requireThat(ok, 400, 'invalid_policy')
const range = (n, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max
const hash = (s) => typeof s === 'string' && /^0x[0-9a-f]{64}$/.test(s)
const address = (s) => typeof s === 'string' && /^0x[0-9a-f]{40}$/.test(s) && !/^0x0+$/.test(s)
const record = (v) => v && typeof v === 'object' && !Array.isArray(v)
const exact = (v, fields) => record(v) && Object.keys(v).length === fields.length &&
  fields.every((key) => Object.hasOwn(v, key))

function units(raw, decimals, check = verify) {
  check(typeof raw === 'string' && /^(0|[1-9]\d{0,77})(?:\.\d{1,18})?$/.test(raw))
  const [whole, fraction = ''] = raw.split('.')
  check(fraction.length <= decimals)
  const n = BigInt(whole + fraction.padEnd(decimals, '0'))
  check(n < (1n << 256n))
  return n
}

function checkedScope(raw, market, treasury, shopId) {
  verify(record(market) && address(treasury) && hash(shopId) && shopId !== zeroHash)
  const { chainId, token, symbol, decimals } = market
  const selected = markets.find((m) => m.chainId === chainId && m.token === token)
  verify(selected && selected.decimals === decimals && selected.symbol === symbol &&
    market.id === chainId + '/' + token)
  const deployment = deploymentFor(chainId)
  const route = routes[deployment.sourceChainId]
  verify(route)
  const scope = { chainId, token, symbol, decimals, ...deployment, ...route, treasury, shopId }
  const keys = Object.keys(scope)
  verify(exact(raw, keys) && keys.every((key) => raw[key] === scope[key]))
  const addresses = [scope.hub, treasury, scope.executor, scope.router, token, scope.wrapped]
  verify(addresses.every(address) && new Set(addresses).size === addresses.length)
  return Object.freeze(scope)
}

function checkedRule(raw, scope, time, now) {
  verify(exact(raw, ruleFields))
  const rule = Object.fromEntries(ruleFields.map((key) => [key, raw[key]]))
  const { chainId, token, decimals, issuedAt, expiresAt, previewGas, reserveBps, markupBps } = rule
  verify(chainId === scope.sourceChainId && token === scope.token && decimals === scope.decimals &&
    range(rule.version, 1) && range(issuedAt, 1) && range(expiresAt, issuedAt + 1) && typeof rule.active === 'boolean')
  requireThat(rule.active && issuedAt <= time && expiresAt > Math.max(time, now), 409, 'policy_inactive')
  verify(range(rule.ttl, 1, 300) && range(previewGas, 21000, 30000000) &&
    range(reserveBps, 0, 10000) && range(markupBps, 0, 10000) &&
    previewGas * (10000 + reserveBps + markupBps) <= singlePathGas * 10000)
  verify(units(rule.maxBidWei, 0) > 0n && units(rule.minNet, decimals) > 0n &&
    units(rule.flat, decimals) < units(rule.maxFee, decimals))
  units(rule.minGross, decimals)
  return Object.freeze(rule)
}

export function validatePolicyContext(raw, market, treasury, shopId, now) {
  verify(record(raw) && contextFields.every((key) => Object.hasOwn(raw, key)) && raw.success === true)
  const { nonce, activeDigest, spentToken, usedMask, time } = raw
  verify(range(now, 1) && range(time, 1) && time <= now + 5 && now - time < 120)
  const scope = checkedScope(raw.scope, market, treasury, shopId)
  const document = checkedRule(raw.document, scope, time, now)
  verify(hash(activeDigest))
  units(nonce, 0)
  const empty = activeDigest === zeroHash
  verify((units(spentToken, 0) === 0n) === empty && (units(usedMask, 0) === 0n) === empty)
  const context = Object.freeze({ scope, document, nonce, activeDigest, spentToken, usedMask, time })
  checkedAt.set(context, now)
  return context
}

const textHash = (s) => bytesToHex(keccak_256(utf8ToBytes(s)))
const hexHash = (s) => bytesToHex(keccak_256(hexToBytes(s)))
const word = (n) => BigInt(n).toString(16).padStart(64, '0')

export function policyRuleHash(context, allowDeferred) {
  verify(checkedAt.has(context))
  valid(typeof allowDeferred === 'boolean')
  return '0x' + textHash(JSON.stringify(['collect-lean-v2', context.document, allowDeferred]))
}

function slotRoot(slots, salts) {
  valid(Array.isArray(salts) && salts.length === slots && new Set(salts).size === slots)
  let layer = Array.from(salts, (salt, index) => {
    valid(hash(salt) && salt !== zeroHash)
    return hexHash(word(index) + salt.slice(2))
  })
  while (layer.length > 1) {
    const next = []
    for (let i = 0; i < layer.length; i += 2) {
      const a = layer[i]
      const b = layer[i + 1] ?? a
      next.push(hexHash(a < b ? a + b : b + a))
    }
    layer = next
  }
  return '0x' + layer[0]
}

const schema = {
  EIP712Domain: 'string name,string version,uint256 chainId,address verifyingContract',
  LeanPolicy: 'address treasury,address token,address executor,address router,bytes32 shopId,bytes32 root,' +
    'uint256 slots,uint256 maxGasAdvance,uint256 maxTokenIn,uint256 minTreasuryOut,uint256 totalTokenCap,' +
    'uint256 validAfter,uint256 deadline,uint256 nonce,bytes32 ruleHash,uint256 maxBps',
}
const types = Object.freeze(Object.fromEntries(Object.entries(schema).map(([key, fields]) => [
  key, Object.freeze(fields.split(',').map((field) => {
    const [type, name] = field.split(' ')
    return Object.freeze({ name, type })
  })),
])))

function structHash(key, data) {
  const prefix = textHash(key + '(' + schema[key] + ')')
  const encoded = types[key].map(({ name, type }) => {
    const value = data[name]
    if (type === 'uint256') return word(value)
    if (type === 'string') return textHash(value)
    return value.slice(2).padStart(64, '0')
  })
  return hexHash(prefix + encoded.join(''))
}

export function preparePolicy(context, form, salts) {
  const now = checkedAt.get(context)
  verify(now !== undefined)
  valid(exact(form, formFields))
  const { scope, document, time, nonce, activeDigest } = context
  requireThat(activeDigest === zeroHash, 409, 'policy_changed')
  const { chainId, hub, token, decimals, treasury, executor, router, shopId } = scope
  const { slots, maxBps, deadline, allowDeferred } = form
  valid(range(slots, 1, 256) && range(maxBps, 1, 10000) &&
    range(deadline, Math.max(now, time) + 1, document.expiresAt))
  const maxFee = units(form.maxFee, decimals, valid)
  const minNet = units(form.minNet, decimals, valid)
  const totalCap = units(form.totalCap, decimals, valid)
  const advance = units(form.maxGasAdvance, 18, valid)
  valid(maxFee > 0n && maxFee <= units(document.maxFee, decimals) && minNet >= units(document.minNet, decimals) &&
    totalCap >= maxFee && advance > 0n)
  const ruleHash = policyRuleHash(context, allowDeferred)
  const domain = { name: 'Stapleport Collect', version: '2', chainId, verifyingContract: hub }
  const message = {
    treasury, token, executor, router, shopId, root: slotRoot(slots, salts), slots: String(slots),
    maxGasAdvance: String(advance), maxTokenIn: String(maxFee), minTreasuryOut: String(minNet),
    totalTokenCap: String(totalCap), validAfter: String(time), deadline: String(deadline), nonce,
    ruleHash, maxBps: String(maxBps),
  }
  const typedData = { domain, types, primaryType: 'LeanPolicy', message }
  const digest = '0x' + hexHash('1901' + structHash('EIP712Domain', domain) + structHash('LeanPolicy', message))
  return { typedData, digest }
}
