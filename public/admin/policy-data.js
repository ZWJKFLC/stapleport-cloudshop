import { knownMarket } from './sweep-markets.js'
import { decimal, HUB, pad, units, word } from './sweep-tx.js'
import { message } from './values.js'

export const policyExecutor = '0x16b2556739fe24a2a52f37dfd1fc7dbffc579257'
export const emptyDigest = '0x' + '0'.repeat(64)

const domainTypes = { name: 'string', version: 'string', chainId: 'uint256', verifyingContract: 'address' }
const policyTypes = {
  treasury: 'address', token: 'address', executor: 'address', router: 'address',
  shopId: 'bytes32', root: 'bytes32', slots: 'uint256', maxGasAdvance: 'uint256',
  maxTokenIn: 'uint256', minTreasuryOut: 'uint256', totalTokenCap: 'uint256', validAfter: 'uint256',
  deadline: 'uint256', nonce: 'uint256', ruleHash: 'bytes32', maxBps: 'uint256',
}
const fields = Object.keys(policyTypes)
const uint = (value) => typeof value === 'string' && /^(0|[1-9]\d{0,77})$/.test(value) && BigInt(value) < 1n << 256n
const address = (value) => typeof value === 'string' && /^0x(?!0{40}$)[a-f\d]{40}$/.test(value)
const hash = (value) => typeof value === 'string' && /^0x(?!0{64}$)[a-f\d]{64}$/.test(value)
const time = (seconds) => Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8640000000000
const integer = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max
const exact = (item, keys) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).length === keys.length && keys.every((key) => Object.hasOwn(item, key))

export class PolicyError extends Error {}

const errors = new Map([
  ['policy_unavailable', '限额归集服务暂不可用，请稍后重查。本店仍可单独停用授权。'],
  ['policy_changed', '授权、规则或链上状态已变更，请重新查询后核对。'],
  ['policy_rejected', '超出授权条件或名额已用尽，请重新查询授权限额。'],
  ['policy_inactive', '授权已失效或尚未生效，请重新查询链上状态。'],
  ['invalid_signature', '签名未通过验证，请核对钱包、网络和签名内容。'],
  ['invalid_policy', '请核对限额、有效期和当前费用规则，再准备授权。'],
  ['market_unavailable', '请先在店铺设置中保存官方托管，并开通所选网络与币种。'],
  ['market_changed', '收款设置已变更，请返回店铺设置并刷新页面。'],
])

export function policyError(error) {
  if (error instanceof PolicyError) return error.message
  return errors.get(error?.code) ?? message(error)
}

export function requirePolicy(valid, reason = '授权资料不匹配，请刷新后核对网络、合约与收款钱包。') {
  if (!valid) throw new PolicyError(reason)
}

function amount(text, decimals, allowZero = false) {
  let n
  try {
    n = units(text, decimals)
  } catch {}
  requirePolicy(n > 0n || (allowZero && n === 0n),
    '请使用十进制正数，最多 ' + decimals + ' 位小数，不使用千分位或科学计数法。')
  return n
}

function validatePolicy(policy, market, treasury) {
  requirePolicy(exact(policy, fields) && fields.every((name) => {
    const value = policy[name]
    const type = policyTypes[name]
    if (type === 'address') return address(value)
    if (type === 'bytes32') return hash(value)
    return uint(value) && (value !== '0' || name === 'nonce')
  }))
  requirePolicy(policy.treasury === treasury && policy.token === market.token &&
    policy.executor === policyExecutor && new Set([HUB, treasury, policy.executor, policy.router, policy.token]).size === 5 &&
    Number(policy.slots) <= 256 && Number(policy.maxBps) <= 10000 &&
    time(Number(policy.deadline)) && Number(policy.validAfter) < Number(policy.deadline))
}

export function localPolicy(response, market, treasury) {
  requirePolicy(response?.ok === true && knownMarket(response.market) === market && address(treasury) &&
    response.treasury === treasury)
  const current = response.current
  if (current !== null) {
    requirePolicy(hash(current?.digest) && typeof current.enabled === 'boolean' &&
      typeof current.allowDeferred === 'boolean' &&
      (current.pending === undefined || (typeof current.pending === 'boolean' && !(current.pending && current.enabled))))
    validatePolicy(current.policy, market, treasury)
  }
  return current
}

export function policyContext(response, market, treasury) {
  const current = localPolicy(response, market, treasury)
  const { scope, document: rule, nonce, activeDigest, spentToken, usedMask, time: now,
    ruleHashImmediate, ruleHashDeferred } = response
  requirePolicy(scope?.deployment === 'mainnet' && scope.chainId === market.chainId &&
    scope.sourceChainId === market.chainId && scope.symbol === market.symbol && scope.decimals === market.decimals &&
    scope.token === market.token && scope.hub === HUB && scope.treasury === treasury && hash(scope.shopId) &&
    scope.executor === policyExecutor && address(scope.router) && address(scope.wrapped) &&
    new Set([HUB, treasury, scope.token, scope.executor, scope.router, scope.wrapped]).size === 6 &&
    (!current || current.policy.shopId === scope.shopId))
  const empty = activeDigest === emptyDigest
  requirePolicy(uint(nonce) && (!current || BigInt(nonce) >= BigInt(current.policy.nonce)) &&
    (hash(activeDigest) || empty) && uint(spentToken) && uint(usedMask) &&
    (spentToken === '0') === empty && (usedMask === '0') === empty)
  if (Object.hasOwn(response, 'registeredNonce') || Object.hasOwn(response, 'registeredDigest')) {
    requirePolicy(uint(response.registeredNonce) && hash(response.registeredDigest) &&
      BigInt(response.registeredNonce) <= BigInt(nonce))
  }
  const clock = Math.floor(Date.now() / 1000)
  requirePolicy(time(now) && now <= clock + 5 && clock - now < 120 &&
    rule?.chainId === market.chainId && rule.token === market.token &&
    rule.decimals === market.decimals && rule.active === true && Number.isSafeInteger(rule.version) && rule.version > 0 &&
    time(rule.issuedAt) && rule.issuedAt <= now && time(rule.expiresAt) && rule.expiresAt > Math.max(now, clock) &&
    integer(rule.reserveBps, 10000) && integer(rule.markupBps, 10000) && integer(rule.ttl, 300) && rule.ttl > 0 &&
    integer(rule.previewGas, 30000000) && rule.previewGas >= 21000 && uint(rule.maxBidWei) && rule.maxBidWei !== '0' &&
    rule.previewGas * (10000 + rule.reserveBps + rule.markupBps) <= 774144 * 10000 &&
    hash(ruleHashImmediate) && hash(ruleHashDeferred) && ruleHashImmediate !== ruleHashDeferred,
  '无法核对费用规则或有效期，请稍后重查。')
  requirePolicy(amount(rule.flat, market.decimals, true) < amount(rule.maxFee, market.decimals))
  amount(rule.minNet, market.decimals)
  amount(rule.minGross, market.decimals, true)
  return { ...response, market }
}

export function policyUsage(context) {
  const { current, activeDigest, nonce, usedMask, spentToken } = context
  if (!current || nonce !== current.policy.nonce || (current.pending && nonce !== context.registeredNonce) ||
    (nonce === context.registeredNonce && context.registeredDigest !== current.digest) ||
    (activeDigest !== emptyDigest && activeDigest !== current.digest)) return null
  const policy = current.policy
  const remaining = BigInt(policy.totalTokenCap) - BigInt(spentToken)
  const bits = BigInt(usedMask).toString(2)
  requirePolicy(remaining >= 0n && bits.length <= Number(policy.slots))
  return { remaining, unused: Number(policy.slots) - bits.replaceAll('0', '').length }
}

export function canPreparePolicy({ activeDigest, current, registeredNonce, nonce }) {
  return activeDigest === emptyDigest && registeredNonce !== nonce &&
    (current?.policy.nonce !== nonce || current.pending === true)
}

export function cancellationData({ token, shopId, nonce }) {
  requirePolicy(address(token) && hash(shopId) && uint(nonce))
  return '0xbdf8ffee' + pad(token) + shopId.slice(2) + word(BigInt(nonce))
}

function feeLimit({ market, document: rule }, text) {
  const max = amount(text, market.decimals)
  requirePolicy(max <= units(rule.maxFee, market.decimals), '单笔费用上限不能高于本期官方上限。')
  return max
}

function orderLimits(context, input) {
  const { market, document: rule } = context
  const max = feeLimit(context, input.maxFee)
  const min = amount(input.minNet, market.decimals)
  requirePolicy(min >= units(rule.minNet, market.decimals), '单笔最低净收不能低于本期官方下限。')
  requirePolicy(integer(input.maxBps, 10000) && input.maxBps > 0, '费用占比须为 1 至 10,000 的整数基点。')
  return { max, min }
}

function feeBudget({ market }, text, max) {
  const total = amount(text, market.decimals)
  requirePolicy(total >= max, '累计费用上限不能低于单笔费用上限。')
  return total
}

function orderCount(slots) {
  requirePolicy(integer(slots, 256) && slots > 0, '订单数须为 1 至 256 的整数。')
  return BigInt(slots)
}

export function policyBudget(context, maxFee, slots) {
  const total = feeLimit(context, maxFee) * orderCount(slots)
  requirePolicy(total < 1n << 256n, '计算结果超出可用范围，请手动填写预算。')
  return decimal(total, context.market.decimals)
}

export function previewPolicyLimits(context, input) {
  const { market: { decimals }, document: rule } = context
  const { max, min } = orderLimits(context, input)
  const total = input.totalCap === undefined || input.totalCap === '' ? null : feeBudget(context, input.totalCap, max)
  const micros = amount(input.sampleAmount, 6)
  requirePolicy(micros >= 100_000n && micros <= 10_000_000_000_000n, '试算订单金额须为 0.10 至 10,000,000。')
  const gross = micros * 10n ** BigInt(decimals - 6)
  requirePolicy(gross >= units(rule.minGross, decimals), '低于本期最低订单额 ' + rule.minGross + '，不能按此授权开单。')
  requirePolicy(gross > min, '最低净收已达到或超过订单金额，没有可用的扣费空间。')
  const share = gross * BigInt(input.maxBps) / 10000n
  const room = gross - min
  const cap = [max, share, room].reduce((a, b) => a < b ? a : b)
  requirePolicy(cap > 0n, '可扣费用不足一个代币最小单位，不能按此授权开单。')
  return { cap, net: gross - cap, share, room, covered: total === null ? null : total / cap }
}

export function validateLimits(context, input) {
  const { document: rule } = context
  const { max } = orderLimits(context, input)
  feeBudget(context, input.totalCap, max)
  amount(input.maxGasAdvance, 18)
  orderCount(input.slots)
  requirePolicy(typeof input.allowDeferred === 'boolean')
  requirePolicy(time(input.deadline) && input.deadline > Math.max(context.time, Date.now() / 1000) + 1800 &&
    input.deadline <= rule.expiresAt, '授权须剩余超过 30 分钟，且不能晚于本期规则到期时间。')
}

function matchesTypes(list, expected) {
  const names = Object.keys(expected)
  return Array.isArray(list) && list.length === names.length &&
    names.every((name, i) => exact(list[i], ['name', 'type']) &&
      list[i].name === name && list[i].type === expected[name])
}

export function checkedPreparation(context, input, response) {
  validateLimits(context, input)
  const { scope, market, treasury } = context
  const { typedData, challenge, digest, expiresAt } = response
  requirePolicy(response.ok === true && hash(digest) && typeof challenge === 'string' && /^[\da-f]{32}$/.test(challenge) &&
    Number.isSafeInteger(expiresAt) && expiresAt > Date.now() && expiresAt <= Date.now() + 305000,
  '签名请求已过期或不完整，请重新准备授权。')
  requirePolicy(exact(typedData, ['domain', 'types', 'primaryType', 'message']))
  const { domain, types, primaryType, message: policy } = typedData
  requirePolicy(exact(domain, Object.keys(domainTypes)) && domain.name === 'Stapleport Collect' &&
    domain.version === '2' && domain.chainId === market.chainId && domain.verifyingContract === HUB &&
    primaryType === 'LeanPolicy' && exact(types, ['EIP712Domain', 'LeanPolicy']) &&
    matchesTypes(types.EIP712Domain, domainTypes) && matchesTypes(types.LeanPolicy, policyTypes),
  '签名域、网络、验证合约或数据类型不匹配，已停止授权。')
  validatePolicy(policy, market, treasury)
  requirePolicy(canPreparePolicy(context) &&
    policy.router === scope.router &&
    policy.shopId === scope.shopId && policy.nonce === context.nonce &&
    policy.ruleHash === (input.allowDeferred ? context.ruleHashDeferred : context.ruleHashImmediate) &&
    Number(policy.validAfter) >= context.time && Number(policy.validAfter) <= Date.now() / 1000 + 5 &&
    policy.deadline === String(input.deadline) && policy.slots === String(input.slots) &&
    policy.maxBps === String(input.maxBps) && BigInt(policy.maxGasAdvance) === units(input.maxGasAdvance) &&
    BigInt(policy.maxTokenIn) === units(input.maxFee, market.decimals) &&
    BigInt(policy.totalTokenCap) === units(input.totalCap, market.decimals) &&
    BigInt(policy.minTreasuryOut) === units(input.minNet, market.decimals),
  '签名内容与刚核对的店铺、授权条件或费用规则不符，请重新查询。')
  return Object.freeze({
    digest, challenge, expiresAt: Math.min(expiresAt, (input.deadline - 1800) * 1000),
    data: JSON.stringify(typedData), policy: Object.freeze(policy), allowDeferred: input.allowDeferred,
  })
}

export function matchesAuthorization(current, prepared) {
  return current?.enabled === true && !current.pending && current.digest === prepared.digest &&
    current.allowDeferred === prepared.allowDeferred && exact(current.policy, fields) &&
    fields.every((name) => current.policy[name] === prepared.policy[name])
}
