import { MIN_RETAIL } from '../basic.js'
import { BSC_USDT, selectMarket } from './market.js'
import { independentOrderId, isIndependentId, paymentHub } from './hub.js'
import { policyOrder } from './policy-access.js'
import { compareAmounts } from './receipts.js'
import {
  HUB,
  checkFreshness,
  deadlineEvidence,
  evidence,
  isHash,
  openingEvidence,
  pathFor,
  payoutAddress,
  receiptDetails,
} from './evm.js'
import { failure, requireValue, retryTime, transport, validateIndependentRpcUrl } from './transport.js'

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

function terms(input, client, options, storedId) {
  const { channel, amount, createdAt } = input
  const market = client.market ?? BSC_USDT
  const configured = paymentHub(input.mode ?? 'hosted', market, storedId)
  const hub = options.testHub === undefined ? configured : payoutAddress(options.testHub)
  requireValue(configured === HUB || options.testHub === undefined, 'invalid_options')
  const treasury = payoutAddress(input.treasury)
  requireValue(
    treasury !== hub &&
      treasury !== market.token &&
      typeof channel === 'string' &&
      /^[a-f0-9]{32}$/.test(channel) &&
      typeof amount === 'string' &&
      /^(?:0|[1-9]\d{0,59})(?:\.\d{1,6})?$/.test(amount) &&
      timestamp(createdAt) &&
      createdAt <= client.now() + (client.market ? 0 : 15000),
    'invalid_payment',
  )
  const [whole, fraction = ''] = amount.split('.')
  const due = BigInt(whole + fraction.padEnd(market.decimals, '0'))
  const floor = BigInt(MIN_RETAIL) * 10n ** BigInt(market.decimals - 6)
  requireValue(due >= floor && due < maxUnits, 'invalid_payment')
  return {
    channel, amount, createdAt, hub, treasury, path: pathFor(channel), due, market,
    ...(configured !== HUB && { selfHub: configured }),
  }
}

function validateOrder(order, terms, client) {
  const issued = order.created_at?.ms
  const expiresAt = order.expires_at?.ms
  const { treasury, channel, due, createdAt, path, hub, market } = terms
  requireValue(
    order.kind === 'order' &&
      (!client.market || order.collection_mode == null) &&
      validId(order.id) &&
      !order.id.startsWith('local_') &&
      order.chain_id === market.chainId &&
      order.channel === channel &&
      same(order.path, path) &&
      same(order.treasury, treasury) &&
      same(order.token?.address, market.token) &&
      order.token.symbol === market.symbol &&
      order.token.decimals === market.decimals &&
      order.token.is_native === false &&
      order.received_base === '0' &&
      order.expect_amount === due.toString() &&
      statuses.has(order.status) &&
      timestamp(issued) &&
      timestamp(expiresAt) &&
      issued >= createdAt - 15000 &&
      issued <= client.now() + (client.market ? 0 : 15000) &&
      expiresAt > issued &&
      expiresAt - issued <= ttl &&
      expiresAt > createdAt,
    'order_mismatch',
  )
  const address = payoutAddress(order.wallet_address)
  requireValue(address !== treasury && address !== hub && address !== market.token, 'order_mismatch')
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
  return { ...requested, collectId: independentOrderId(requested), expiresAt: requested.createdAt + ttl }
}

function boundId(requested, mode, { collectId, address, expiresAt }) {
  const { market, channel, treasury, createdAt, due } = requested
  const fields = [
    'cloudshop-market-v1', collectId, mode, market.chainId, market.token, market.decimals,
    channel, treasury, createdAt, due.toString(), address, expiresAt,
  ]
  return collectId + '.' + pathFor(JSON.stringify(fields)).slice(2)
}

export async function issuePayment(input, options = {}) {
  const { mode = 'hosted' } = input
  const client = transport(options, mode, selectMarket(input))
  if (mode === 'delegated') validateIndependentRpcUrl(options.rpcUrl)
  let requested = terms(input, client, options)
  const digest = options.policyDigest
  const access = options.policyAccess
  if (access) requireValue(mode === 'hosted' && client.market && digest === undefined &&
    requested.treasury === access.treasury && requested.channel === access.requestId, 'invalid_options')
  if (digest !== undefined) {
    requireValue(
      mode === 'hosted' && [31391, 31393].includes(client.market?.chainId) &&
        typeof options.fetch === 'function' && options.fetch !== globalThis.fetch &&
        typeof digest === 'string' && /^0x[0-9a-f]{64}$/.test(digest) && BigInt(digest) !== 0n,
      'invalid_options',
    )
  }
  let invoice = localInvoice(requested)
  if (client.market) requireValue(invoice.expiresAt > client.now(), 'channel_conflict')
  if (mode === 'hosted') {
    const body = {
      chain_id: requested.market.chainId,
      kind: 'order',
      token: requested.market.token,
      treasury: requested.treasury,
      channel: requested.channel,
      expect_amount: requested.amount,
      ...(digest === undefined ? {} : { authorization: digest }),
    }
    const order = access
      ? await policyOrder(client, access, { body, due: requested.due })
      : await client.order(null, body)
    if (access || digest !== undefined) {
      requireValue(order.policy?.digest === (access?.digest ?? digest) && order.policy.request_id === requested.channel &&
        order.id === 'pc_' + requested.channel && order.channel !== requested.channel, 'order_mismatch')
      requested = terms({ ...input, channel: order.channel }, client, options)
    }
    invoice = validateOrder(order, requested, client)
    requireValue(
      order.status === 'pending' &&
        order.executed == null &&
        order.funded_at == null &&
        (client.market ? order.arrived == null || order.arrived === false : order.arrived !== true) &&
        (!client.market || order.listed == null || order.listed === false) &&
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
  const issued = { collectId, address: snapshot.address, expiresAt }
  if (!client.market) return issued
  const { chainId, token, decimals } = client.market
  const bound = boundId(requested, mode, issued)
  const policyInvoice = access || digest !== undefined
  return { ...issued, collectId: policyInvoice ? bound + '.' + requested.channel : bound, market: { chainId, token, decimals } }
}

async function hostedOrder(client, saved, access, release = false) {
  const order = access
    ? await policyOrder(client, access, { collectId: saved.collectId, due: saved.due, release })
    : await client.order(saved.collectId)
  const invoice = validateOrder(order, saved, client)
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
    const execution = record.policy?.released === true ? record.executed : null
    const receipt = await receiptDetails(client, invoice, latest, record.executed.tx.toLowerCase(), execution)
    if (execution) {
      const fee = invoice.due - BigInt(receipt.net)
      if (record.status !== 'executed' || execution.net !== receipt.net || execution.gross !== String(invoice.due) ||
        execution.sold !== String(fee) || fee <= 0n || fee > BigInt(record.policy.max_charge)) return {}
    }
    return receipt
  } catch (error) {
    if (error.code === 'chain_changed') throw failure('chain_unavailable')
    const retry = retryTime(error, client.now())
    return retry ? { receiptRetryAt: retry } : {}
  }
}

async function verify(client, invoice, latest, hint, order, verified) {
  const { due, expiresAt, createdAt } = invoice
  const { time, received, swept } = latest
  const { relation } = compareAmounts({ received, baseline: 0n, due })
  const enough = relation === 'exact' || relation === 'excess'
  let proof = latest
  if (client.market && time + 999 < createdAt) {
    requireValue(!verified, 'chain_unavailable')
    if (relation !== 'none') return result('review', latest, 'invalid_evidence')
    if (client.now() < expiresAt && hint.amount === 0n && !hint.signaled) return result('pending', latest)
    return result('confirming', latest, 'awaiting_finality')
  }
  if (verified) {
    requireValue(enough, 'chain_unavailable')
  } else {
    const elapsed = client.now() >= expiresAt
    const closed = time >= expiresAt
    if (!closed && (relation === 'excess' || (!elapsed && hint.amount > due))) {
      return result('review', latest, 'overpaid')
    }
    if (elapsed !== closed) return result('confirming', latest, 'awaiting_finality')
    if (closed && enough) {
      try {
        proof = await deadlineEvidence(client, invoice, latest)
      } catch (error) {
        if (error.code === 'overpaid' || error.code === 'late_payment')
          return result('review', latest, error.code)
        if (error.code === 'invalid_evidence') return result('review', latest, 'deadline_unverified')
        throw error
      }
    }
    if (hint.amount > received || (hint.signaled && relation === 'none')) {
      return closed && !enough
        ? result('review', latest, 'inconsistent_amount')
        : result('confirming', latest, 'awaiting_finality')
    }
    if (!enough) {
      if (closed) return relation === 'none' ? result('expired', latest) : result('review', latest, 'underpaid')
      return result(relation === 'none' ? 'pending' : 'partial', latest)
    }
    if (proof.time + 999 < createdAt || proof.time >= expiresAt)
      return result('review', latest, 'invalid_evidence')
    if (client.market) {
      try {
        await openingEvidence(client, invoice, latest)
      } catch (error) {
        if (error.code === 'invalid_evidence') return result('review', latest, 'invalid_evidence')
        throw error
      }
    }
  }
  const reason = relation === 'excess' ? 'additional_payment' : undefined
  const state = swept >= due ? 'collected' : 'funded'
  const payment = result(state, latest, reason, proof)
  if (relation === 'excess' && !verified) {
    requireValue(proof.deadlineReceived === due.toString())
    payment.deadlineReceived = proof.deadlineReceived
  }
  if (state === 'collected' && relation === 'exact' && invoice.mode === 'hosted') {
    return { ...payment, ...(await settlementInfo(client, invoice, latest, order)) }
  }
  return payment
}

export function channelFor({ channel, mode, collectId }) {
  if (mode !== 'hosted' || collectId == null) return channel
  const match = /^pc_([0-9a-f]{32})\.[0-9a-f]{64}\.([0-9a-f]{32})$/.exec(collectId)
  if (!match) return channel
  requireValue(match[1] === channel && match[2] !== channel, 'order_mismatch')
  return match[2]
}

export async function checkPayment(input, options = {}) {
  const { mode = 'hosted', verified = false, expiresAt } = input
  const client = transport(options, mode, selectMarket(input))
  const channel = channelFor({ ...input, mode })
  const access = options.policyAccess
  if (access) requireValue(mode === 'hosted' && client.market && input.channel === access.requestId &&
    channel !== input.channel && input.treasury === access.treasury, 'invalid_payment')
  else if (channel !== input.channel) requireValue(options.policyDigest &&
    [31391, 31393].includes(client.market?.chainId) && typeof options.fetch === 'function' &&
    options.fetch !== globalThis.fetch, 'invalid_payment')
  const requested = terms({ ...input, channel }, client, options, input.collectId)
  const collectId = client.market && typeof input.collectId === 'string'
    ? input.collectId.split('.', 1)[0]
    : input.collectId
  requireValue(
    (validId(collectId) || (mode !== 'hosted' && isIndependentId(collectId))) &&
      timestamp(expiresAt) &&
      expiresAt > requested.createdAt &&
      typeof verified === 'boolean',
    'invalid_payment',
  )
  const address = payoutAddress(input.address)
  let invoice = { ...requested, address, mode, collectId, expiresAt }
  const suffix = channel === input.channel ? '' : '.' + channel
  requireValue(!client.market || boundId(requested, mode, invoice) + suffix === input.collectId, 'invalid_payment')
  let order
  try {
    if (mode === 'hosted') {
      requireValue(!collectId.startsWith('local_'), 'order_mismatch')
      if (!verified || access) ({ invoice, order } = await hostedOrder(client, invoice, access))
    } else {
      const local = localInvoice(requested)
      requireValue(collectId === local.collectId && expiresAt === local.expiresAt, 'order_mismatch')
    }
    const hint = observed(order, client.now(), expiresAt)
    const latest = await evidence(client, invoice)
    const payment = await verify(client, invoice, latest, hint, order, verified)
    checkFreshness(client, latest)
    if (verified && access?.delivered) {
      if (!order.policy.released && payment.state === 'funded' && latest.received === invoice.due && !latest.swept) {
        requireValue(latest.block >= access.height && access.swept === '0' &&
          order.status === 'funded' && hint.amount === invoice.due &&
          order.live_balance === String(invoice.due), 'collect_unavailable')
        const released = await hostedOrder(client, invoice, access, true)
        order = released.order
      }
      payment.policyReleased = order.policy.released
      if (order.policy.superseded && !latest.swept) payment.policySuperseded = true
    }
    if (!client.market || !['funded', 'collected'].includes(payment.state)) return payment
    const { chainId, token, decimals } = invoice.market
    const { hub, treasury, path, channel } = invoice
    const verifiedFor = Object.freeze({ mode, chainId, token, decimals, hub, treasury, path, channel })
    return { ...payment, verifiedFor }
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
