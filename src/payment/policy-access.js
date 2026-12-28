import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { tag } from '../basic.js'
import { requireValue } from './transport.js'

export const hashHex = (value) => '0x' + bytesToHex(keccak_256(hexToBytes(value.slice(2))))
const word = (value) => BigInt(value).toString(16).padStart(64, '0')
const match = (value) => requireValue(value, 'order_mismatch')

async function identity(ctx, treasury, scope) {
  const bearer = await tag(ctx, 'collect-policy-bearer', scope)
  return { treasury, bearer, shopId: hashHex('0x' + bearer) }
}

export async function policyAccess(ctx, market, treasury, saved, newWallet = false) {
  if (!newWallet) {
    const original = await identity(ctx, treasury, market.id)
    if (!saved || saved === original.shopId) return original
  }
  const scoped = await identity(ctx, treasury, market.id + '/' + treasury)
  match(!saved || saved === scoped.shopId)
  return scoped
}

const saltFor = async (ctx, challenge, index) => '0x' + await tag(ctx, 'collect-policy-salt', challenge + ':' + index)
export const policySalts = (ctx, challenge, slots) =>
  Promise.all(Array.from({ length: slots }, (_, index) => saltFor(ctx, challenge, index)))

export async function orderAccess(ctx, market, row) {
  const { policy, digest, signatureHash, challenge, allowDeferred, enabled } = JSON.parse(row.collection_policy)
  const access = await policyAccess(ctx, market, row.treasury, policy.shopId)
  match(row.payment_mode === 'hosted' && enabled === true && policy.shopId === access.shopId &&
    policy.token === market.token && policy.treasury === row.treasury && /^0x[a-f0-9]{64}$/.test(digest) &&
    /^0x[a-f0-9]{64}$/.test(signatureHash) && /^[a-f0-9]{32}$/.test(challenge))
  return {
    ...access, policy, digest, signatureHash, allowDeferred,
    requestId: row.channel, salt: (index) => saltFor(ctx, challenge, index),
    delivered: row.state === 'delivered' && row.verified != null && row.accepted === row.received,
    released: row.policy_released === 1, height: row.sweep_height, swept: row.swept,
  }
}

export async function policyOrder(client, access, { collectId, body, due, release = false }) {
  const { digest, requestId, signatureHash, policy } = access
  const id = 'pc_' + requestId
  const action = body ? 'orders' : release ? 'release' : 'status'
  match(body ? body.channel === requestId : collectId === id)
  match(!release || access.delivered)
  const fields = body ? { order: { ...body, authorization: digest } } : { id, authorization: digest }
  const { order } = await client.policy(action, access, fields)
  const p = order?.policy
  match(order?.id === id && p?.digest === digest && p.request_id === requestId &&
    Number.isSafeInteger(p.index) && p.index >= 0 && p.index < Number(policy.slots) &&
    typeof p.deferred === 'boolean' && (!p.deferred || access.allowDeferred) &&
    typeof p.released === 'boolean' && (!p.released || access.delivered || access.released) &&
    (p.superseded === undefined || p.superseded === true && p.released && order.status === 'funded' && !order.executed) &&
    (order.status === 'executed' ? p.released && order.executed != null : order.executed == null) &&
    (!release && !access.released || p.released) &&
    typeof p.max_charge === 'string' && /^[1-9]\d{0,77}$/.test(p.max_charge) &&
    order.expires_at?.ms < Number(policy.deadline) * 1000)
  const cap = BigInt(p.max_charge)
  match(cap <= BigInt(policy.maxTokenIn) && cap <= BigInt(policy.totalTokenCap) &&
    due - cap >= BigInt(policy.minTreasuryOut) && cap * 10000n <= due * BigInt(policy.maxBps))
  const invoice = bytesToHex(keccak_256(utf8ToBytes(JSON.stringify([digest, requestId]))))
  const salt = await access.salt(p.index)
  const seed = hashHex(digest + signatureHash.slice(2) + word(p.index) + salt.slice(2) + invoice + word(due) + word(cap))
  match(order.channel === seed.slice(2, 34) && order.channel !== requestId)
  return order
}
