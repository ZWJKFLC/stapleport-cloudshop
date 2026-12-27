import {
  HUB,
  USDT,
  deadlineEvidence,
  evidence,
  isHash,
  pathFor,
  payoutAddress,
  receiptDetails,
} from './evm.js'
import { failure, requireValue, transport } from './transport.js'

export { payoutAddress }
export { validateRpcUrl } from './transport.js'

const statuses = new Set(['pending', 'funded', 'executed', 'expired'])
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(id)
const timestamp = (ms) => Number.isSafeInteger(ms) && ms > 0
const same = (value, expected) => typeof value === 'string' && value.toLowerCase() === expected
const ttl = 1800000
const maxUnits = (1n << 256n) - 1n

function units(input) {
  requireValue(typeof input === 'string' && /^(0|[1-9]\d{0,77})$/.test(input) && BigInt(input) < maxUnits)
  return BigInt(input)
}

function terms(input, client, options) {
  const { channel, amount, createdAt } = input
  const hub = options.testHub === undefined ? HUB : payoutAddress(options.testHub)
  const treasury = payoutAddress(input.treasury)
  requireValue(
    treasury !== hub &&
      typeof channel === 'string' &&
      /^[a-f0-9]{32}$/.test(channel) &&
      typeof amount === 'string' &&
      /^[1-9]\d{0,59}(?:\.\d{1,6})?$/.test(amount) &&
      timestamp(createdAt) &&
      createdAt <= client.now() + 15000,
    'invalid_payment',
  )
  const [whole, fraction = ''] = amount.split('.')
  const due = BigInt(whole + fraction.padEnd(18, '0'))
  requireValue(due < maxUnits, 'invalid_payment')
  return { channel, amount, createdAt, hub, treasury, path: pathFor(channel), due }
}

function validateOrder(order, terms, now) {
  const issued = order.created_at?.ms
  const expiresAt = order.expires_at?.ms
  const { treasury, channel, due, createdAt, path, hub } = terms
  requireValue(
    order.kind === 'order' &&
      validId(order.id) &&
      !order.id.startsWith('local_') &&
      order.chain_id === 56 &&
      order.channel === channel &&
      same(order.path, path) &&
      same(order.treasury, treasury) &&
      same(order.token?.address, USDT) &&
      order.token.symbol === 'USDT' &&
      order.token.decimals === 18 &&
      order.token.is_native === false &&
      order.received_base === '0' &&
      order.expect_amount === due.toString() &&
      statuses.has(order.status) &&
      timestamp(issued) &&
      timestamp(expiresAt) &&
      issued >= createdAt - 15000 &&
      issued <= now + 15000 &&
      expiresAt > issued &&
      expiresAt - issued <= ttl &&
      expiresAt > createdAt,
    'order_mismatch',
  )
  const address = payoutAddress(order.wallet_address)
  requireValue(address !== treasury && address !== hub, 'order_mismatch')
  return { ...terms, createdAt: Math.max(issued, createdAt), expiresAt, address, collectId: order.id }
}

function result(state, snapshot, reason, proof = snapshot) {
  const { received = 0n, swept = 0n } = snapshot ?? {}
  const { block, blockHash, time } = proof ?? {}
  return {
    state,
    received: received.toString(),
    swept: swept.toString(),
    ...(block ? { block, blockHash, time } : {}),
    ...(reason ? { reason } : {}),
  }
}

function localInvoice(requested) {
  return { ...requested, collectId: 'local_' + requested.channel, expiresAt: requested.createdAt + ttl }
}

export async function issuePayment(input, options = {}) {
  const { mode = 'hosted' } = input
  const client = transport(options, mode)
  const requested = terms(input, client, options)
  let invoice = localInvoice(requested)
  if (mode === 'hosted') {
    const order = await client.order(null, {
      chain_id: 56,
      kind: 'order',
      token: USDT,
      treasury: requested.treasury,
      channel: requested.channel,
      expect_amount: requested.amount,
    })
    invoice = validateOrder(order, requested, client.now())
    requireValue(
      order.status === 'pending' &&
        order.executed == null &&
        order.funded_at == null &&
        order.arrived !== true &&
        (order.live_received == null || units(order.live_received) === 0n) &&
        (order.live_balance == null || units(order.live_balance) === 0n) &&
        (order.actual_amount == null || units(order.actual_amount) === 0n),
      'channel_conflict',
    )
  }
  const { collectId, expiresAt } = invoice
  requireValue(expiresAt > client.now(), 'channel_conflict')
  const snapshot = await evidence(client, invoice)
  requireValue(
    snapshot.received === 0n && expiresAt > Math.max(client.now(), snapshot.time),
    'channel_conflict',
  )
  return { collectId, address: snapshot.address, expiresAt }
}

async function hostedOrder(client, saved) {
  const order = await client.order(saved.collectId)
  const invoice = validateOrder(order, saved, client.now())
  requireValue(
    invoice.collectId === saved.collectId &&
      invoice.address === saved.address &&
      invoice.expiresAt === saved.expiresAt,
    'order_mismatch',
  )
  return { invoice, order }
}

function observed(order, now, expiresAt) {
  if (!order) return { amount: 0n, signaled: false }
  const actual = order.actual_amount == null ? null : units(order.actual_amount)
  const live = order.live_received == null ? null : units(order.live_received)
  const balance = order.live_balance == null ? null : units(order.live_balance)
  const amount = live ?? actual ?? balance ?? 0n
  const signaled =
    order.arrived === true ||
    order.funded_at != null ||
    order.executed != null ||
    order.status === 'funded' ||
    order.status === 'executed'
  requireValue(order.status !== 'expired' || now >= expiresAt, 'order_mismatch')
  const consistent =
    (actual == null || actual <= amount) &&
    (balance == null || balance <= amount) &&
    !(live === 0n && signaled) &&
    (order.arrived == null || typeof order.arrived === 'boolean') &&
    (live == null || order.arrived == null || order.arrived === live > 0n)
  requireValue(consistent, 'inconsistent_amount')
  return { amount, signaled }
}

async function settlementInfo(client, invoice, latest, order) {
  try {
    const record = order ?? (await hostedOrder(client, invoice)).order
    if (!isHash(record.executed?.tx)) return {}
    return await receiptDetails(client, invoice, latest, record.executed.tx.toLowerCase())
  } catch {
    return {}
  }
}

async function verify(client, invoice, latest, hint, order, verified) {
  const { due, expiresAt, createdAt } = invoice
  const { time, received, swept } = latest
  let proof = latest
  if (verified) {
    requireValue(received >= due, 'chain_unavailable')
  } else {
    const elapsed = client.now() >= expiresAt
    const closed = time >= expiresAt
    if (!closed && (received > due || (!elapsed && hint.amount > due))) {
      return result('review', latest, 'overpaid')
    }
    if (elapsed !== closed) return result('confirming', latest, 'awaiting_finality')
    if (closed && received >= due) {
      try {
        proof = await deadlineEvidence(client, invoice, latest)
      } catch (error) {
        if (error.code === 'overpaid' || error.code === 'late_payment')
          return result('review', latest, error.code)
        if (error.code === 'invalid_evidence') return result('review', latest, 'deadline_unverified')
        throw error
      }
    }
    if (hint.amount > received || (hint.signaled && received === 0n)) {
      return closed && received < due
        ? result('review', latest, 'inconsistent_amount')
        : result('confirming', latest, 'awaiting_finality')
    }
    if (received < due) {
      if (closed) return received === 0n ? result('expired', latest) : result('review', latest, 'underpaid')
      return result(received === 0n ? 'pending' : 'partial', latest)
    }
    if (proof.time + 999 < createdAt || proof.time >= expiresAt)
      return result('review', latest, 'invalid_evidence')
  }
  const reason = received > due ? 'additional_payment' : undefined
  const state = swept >= due ? 'collected' : 'funded'
  const payment = result(state, latest, reason, proof)
  if (received > due && !verified) {
    requireValue(proof.deadlineReceived === due.toString())
    payment.deadlineReceived = proof.deadlineReceived
  }
  if (state === 'collected' && received === due && invoice.mode === 'hosted') {
    return { ...payment, ...(await settlementInfo(client, invoice, latest, order)) }
  }
  return payment
}

export async function checkPayment(input, options = {}) {
  const { mode = 'hosted', verified = false, collectId, expiresAt } = input
  const client = transport(options, mode)
  const requested = terms(input, client, options)
  requireValue(
    validId(collectId) &&
      timestamp(expiresAt) &&
      expiresAt > requested.createdAt &&
      typeof verified === 'boolean',
    'invalid_payment',
  )
  const address = payoutAddress(input.address)
  let invoice = { ...requested, address, mode, collectId, expiresAt }
  let order
  try {
    if (mode === 'hosted') {
      requireValue(!collectId.startsWith('local_'), 'order_mismatch')
      if (!verified) ({ invoice, order } = await hostedOrder(client, invoice))
    } else {
      const local = localInvoice(requested)
      requireValue(collectId === local.collectId && expiresAt === local.expiresAt, 'order_mismatch')
    }
    const hint = observed(order, client.now(), expiresAt)
    const latest = await evidence(client, invoice)
    return await verify(client, invoice, latest, hint, order, verified)
  } catch (error) {
    if (
      ['chain_unavailable', 'chain_rate_limited', 'collect_unavailable', 'collect_rate_limited'].includes(
        error.code,
      )
    ) {
      throw error
    }
    if (verified) throw failure('chain_unavailable')
    if (error.code === 'order_mismatch' || error.code === 'invalid_address')
      return result('review', null, 'order_mismatch')
    if (error.code === 'invalid_evidence' || error.code === 'inconsistent_amount')
      return result('review', null, error.code)
    throw failure('chain_unavailable')
  }
}
