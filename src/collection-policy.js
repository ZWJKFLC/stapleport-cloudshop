import { enablePolicies } from '../migrations/collection-policy.js'
import { confirm } from './auth.js'
import { id, MIN_RETAIL, nowOf, one, Problem, requireThat, run } from './basic.js'
import { defaultMarket, marketCatalog } from './markets.js'
import { hashHex, policyAccess, policySalts } from './payment/policy-access.js'
import { policyRuleHash, preparePolicy, validatePolicyContext } from './payment/policy-terms.js'
import { transport } from './payment/transport.js'

const changed = (ok) => requireThat(ok, 409, 'policy_changed')
const inactive = (ok) => requireThat(ok, 409, 'policy_inactive')
const epoch = (ctx) => Math.floor(nowOf(ctx) / 1000)
const pick = (value) => {
  if (!value) return null
  const { digest, policy, allowDeferred, enabled, pending } = value
  return { digest, policy, allowDeferred, enabled, ...(pending && { pending }) }
}
const exact = (data, keys) => requireThat(Object.keys(data).length === keys.length &&
  keys.every((key) => Object.hasOwn(data, key)), 400, 'invalid_policy')

async function upstream(request) {
  try {
    return await request()
  } catch (error) {
    if (error.code === 'collect_rate_limited') throw new Problem(429, 'rate_limited')
    if (error.code === 'invalid_signature') throw new Problem(400, 'invalid_signature')
    if (error.code === 'policy_changed' || error.code === 'policy_inactive') throw new Problem(409, error.code)
    throw new Problem(503, 'policy_unavailable')
  }
}

async function load(ctx, market, treasury) {
  if (!ctx.policySchema) return {}
  const row = await one(ctx.db, 'SELECT * FROM collection_policies WHERE market=? AND treasury=?', market.id, treasury)
  if (row) return row
  return { newWallet: !!await one(ctx.db, 'SELECT 1 FROM collection_policies WHERE market=? LIMIT 1', market.id) }
}

function registrationOf(raw) {
  const { registeredDigest, registeredNonce } = raw
  if (registeredDigest === undefined && registeredNonce === undefined) return {}
  requireThat(typeof registeredDigest === 'string' && /^0x[a-f0-9]{64}$/.test(registeredDigest) &&
    BigInt(registeredDigest) > 0n && typeof registeredNonce === 'string' &&
    /^(0|[1-9]\d{0,77})$/.test(registeredNonce) && BigInt(registeredNonce) < 1n << 256n, 503, 'policy_unavailable')
  return { registeredDigest, registeredNonce }
}

function pendingGrant(row, registration) {
  if (!row.draft) return
  const draft = JSON.parse(row.draft)
  const { acknowledged } = draft
  const submitted = draft.signatureHash ? { ...draft, challenge: row.challenge } : draft.submitted
  if (!submitted) return
  const { signatureHash, digest, policy, allowDeferred, challenge } = submitted
  if (!signatureHash || acknowledged &&
    (registration?.registeredDigest !== digest || registration.registeredNonce !== policy.nonce)) return
  return { digest, policy, allowDeferred, challenge, signatureHash, enabled: false, pending: !acknowledged }
}

function checkGrant(grant, context, now, registered) {
  const { policy, digest, allowDeferred } = grant
  changed(context.nonce === policy.nonce && (BigInt(context.activeDigest) === 0n || context.activeDigest === digest) &&
    (registered.registeredNonce !== policy.nonce || registered.registeredDigest === digest) &&
    ['executor', 'token', 'treasury', 'shopId', 'router'].every((key) => context.scope[key] === policy[key]) &&
    policyRuleHash(context, allowDeferred) === policy.ruleHash)
  inactive(Number(policy.deadline) > Math.max(now, context.time) + 1800 &&
    BigInt(context.spentToken) < BigInt(policy.totalTokenCap) &&
    BigInt(context.usedMask) < (1n << BigInt(policy.slots)) - 1n)
}

function shopGuard(ctx, shop) {
  const condition = ctx.marketSchema ? 'market_revision=?' : '(SELECT version FROM app_meta WHERE id=1)=3'
  return {
    where: "EXISTS(SELECT 1 FROM shop WHERE id=1 AND payment_mode='hosted' AND treasury=? AND " + condition + ')',
    args: [shop.treasury, ...(ctx.marketSchema ? [shop.marketVersion] : [])],
  }
}

async function prepare(ctx, info, context, form) {
  const { market, treasury, guard, current } = info
  changed(current?.policy.nonce !== context.nonce && info.registered.registeredNonce !== context.nonce)
  requireThat(Number.isInteger(form.slots) && form.slots > 0 && form.slots <= 256, 400, 'invalid_policy')
  const challenge = id()
  const salts = await policySalts(ctx, challenge, form.slots)
  const { typedData, digest } = preparePolicy(context, form, salts)
  const draft = { digest, policy: typedData.message, scope: context.scope,
    allowDeferred: form.allowDeferred, submitted: pendingGrant(info.row) }
  checkGrant(draft, context, epoch(ctx), info.registered)
  await enablePolicies(ctx.db)
  const expiresAt = nowOf(ctx) + 300000
  const result = await run(ctx.db, `INSERT INTO collection_policies(market,treasury,draft,session,challenge,expires)
    SELECT ?,?,?,?,?,? WHERE ${guard.where}
    ON CONFLICT(market,treasury) DO UPDATE SET draft=excluded.draft,session=excluded.session,
      challenge=excluded.challenge,expires=excluded.expires,lease=NULL,lease_until=0
    WHERE lease_until<=? AND current IS ? AND draft IS ?`,
  market.id, treasury, JSON.stringify(draft), ctx.session, challenge, expiresAt, ...guard.args,
  nowOf(ctx), info.row.current ?? null, info.row.draft ?? null)
  changed(result.meta.changes)
  return { ok: true, typedData, digest, challenge, expiresAt }
}

async function authorize(ctx, info, context, data) {
  const { market, treasury, row, current, client, access, guard } = info
  const { challenge } = data
  requireThat(typeof data.signature === 'string' && /^0x(?:[0-9a-fA-F]{2}){1,2048}$/.test(data.signature) &&
    !/^0x0+$/.test(data.signature), 400, 'invalid_signature')
  const signature = data.signature.toLowerCase()
  const signatureHash = hashHex(signature)
  if (current?.enabled && current.challenge === challenge && current.signatureHash === signatureHash) {
    checkGrant(current, context, epoch(ctx), info.registered)
    return { ok: true, current: pick(current) }
  }
  changed(row.draft && row.session === ctx.session && row.challenge === challenge && row.expires > nowOf(ctx))
  const draft = JSON.parse(row.draft)
  changed(JSON.stringify(draft.scope) === JSON.stringify(context.scope))
  changed(!draft.signatureHash || draft.signatureHash === signatureHash)
  checkGrant(draft, context, epoch(ctx), info.registered)
  const { digest, policy, allowDeferred } = draft
  const salts = await policySalts(ctx, challenge, Number(policy.slots))
  const lease = id()
  const key = [market.id, treasury, challenge, ctx.session]
  const match = 'market=? AND treasury=? AND challenge=? AND session=?'
  const pending = JSON.stringify({ ...draft, signatureHash })
  const lock = await run(ctx.db, `UPDATE collection_policies SET lease=?,lease_until=?,draft=? WHERE ${match}
    AND draft=? AND expires>? AND lease_until<=? AND ${guard.where}`,
  lease, nowOf(ctx) + 30000, pending, ...key, row.draft, nowOf(ctx), nowOf(ctx), ...guard.args)
  changed(lock.meta.changes)
  let accepted = false
  try {
    const registration = { policy, signature, salts, allowDeferred }
    const result = await upstream(() => client.policy('authorize', access, { registration }))
    accepted = true
    changed(result.digest === digest && result.slots === salts.length)
    const approved = { digest, policy, allowDeferred, enabled: true, challenge, signatureHash }
    const saved = await run(ctx.db, `UPDATE collection_policies SET current=?,draft=NULL,session=NULL,
      challenge=NULL,expires=NULL,lease=NULL,lease_until=0 WHERE ${match} AND lease=? AND ${guard.where}`,
    JSON.stringify(approved), ...key, lease, ...guard.args)
    changed(saved.meta.changes)
    return { ok: true, current: pick(approved) }
  } catch (error) {
    const failed = !accepted && error instanceof Problem && [400, 409, 429].includes(error.status)
    await run(ctx.db, `UPDATE collection_policies SET lease=NULL,lease_until=0,draft=? WHERE ${match} AND lease=?`,
      failed ? row.draft : pending, ...key, lease)
    throw error
  }
}

async function toggle(ctx, info, data, enabled, context) {
  const { market, treasury, current, row, guard } = info
  const pending = pendingGrant(row, info.registered)
  const grant = pending ?? current
  changed(grant && grant.digest === data.digest)
  if (enabled) {
    changed(!pending || info.registered.registeredDigest === grant.digest &&
      info.registered.registeredNonce === grant.policy.nonce)
    checkGrant(grant, context, epoch(ctx), info.registered)
  }
  const keep = pending && !enabled
  const target = keep ? current : grant
  const next = target && { ...target, enabled, pending: false }
  const saved = await run(ctx.db, `UPDATE collection_policies SET current=?,draft=?,challenge=?,
    session=NULL,expires=NULL,lease=NULL,lease_until=0 WHERE market=? AND treasury=? AND current IS ?
    AND draft IS ? AND lease_until<=? AND ${guard.where}`,
  next && JSON.stringify(next), keep ? JSON.stringify({ ...JSON.parse(row.draft), acknowledged: true }) : null,
  keep ? row.challenge : null, market.id, treasury, row.current, row.draft, nowOf(ctx), ...guard.args)
  changed(saved.meta.changes)
  return { ok: true, current: pick(next) }
}

export async function collectionPolicy(ctx, shop, action, data) {
  requireThat(ctx.minRetail === MIN_RETAIL, 409, 'market_upgrade_required')
  requireThat(shop.paymentMode === 'hosted' && !ctx.demo, 409, 'market_unavailable')
  const market = marketCatalog.find((entry) => entry.id === data.marketId)
  requireThat(market, 400, 'invalid_market')
  if (!['local', 'disable'].includes(action))
    requireThat((shop.markets ?? [defaultMarket]).some((item) => item.id === market.id), 409, 'market_unavailable')
  if (['local', 'context'].includes(action)) exact(data, ['marketId'])
  else await confirm(ctx, data.key)
  const { treasury } = shop
  const row = await load(ctx, market, treasury)
  const current = row.current ? JSON.parse(row.current) : null
  const local = { ok: true, market, treasury, current: pick(pendingGrant(row) ?? current) }
  if (action === 'local') return local
  const info = { market, treasury, row, current, guard: shopGuard(ctx, shop) }
  if (action === 'disable') {
    exact(data, ['marketId', 'key', 'digest', 'acknowledgeStandard'])
    requireThat(data.acknowledgeStandard === true, 400, 'invalid_policy')
    return toggle(ctx, info, data, false)
  }
  const client = transport({ ...ctx.payment, enableMarkets: true }, 'hosted', market)
  const saved = current?.policy.shopId ?? (row.draft && JSON.parse(row.draft).policy.shopId)
  const access = await policyAccess(ctx, market, treasury, saved, row.newWallet)
  const raw = await upstream(() => client.policy('context', access))
  const context = validatePolicyContext(raw, market, treasury, access.shopId, epoch(ctx))
  info.registered = registrationOf(raw)
  if (action === 'context') return {
    ...local, ...context, ...info.registered, current: pick(pendingGrant(row, info.registered) ?? current),
    ruleHashImmediate: policyRuleHash(context, false),
    ruleHashDeferred: policyRuleHash(context, true),
  }
  if (action === 'prepare') {
    const { key, marketId, ...form } = data
    return prepare(ctx, info, context, form)
  }
  if (action === 'enable') {
    exact(data, ['marketId', 'key', 'digest'])
    return toggle(ctx, info, data, true, context)
  }
  exact(data, ['marketId', 'key', 'challenge', 'signature'])
  return authorize(ctx, { ...info, client, access }, context, data)
}
