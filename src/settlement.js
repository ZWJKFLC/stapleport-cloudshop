import { all, amount, id, nowOf, one, requireThat, run, WEEK } from './basic.js'
import * as gateway from './payment/index.js'
import { orderAccess } from './payment/policy-access.js'
import { retryTime } from './payment/transport.js'
import { defaultMarket, gatewayOptions, marketColumn, marketInfo } from './markets.js'
import { HUB, isHash, pathFor } from './payment/evm.js'
import { paymentHub } from './payment/hub.js'
import { merchantLocks } from './merchant/data.js'

export const validUnits = (s) => typeof s === 'string' && /^(0|[1-9]\d{0,77})$/.test(s)
export function settlement(row) {
  if (row.verified == null) return 'unpaid'
  return row.swept === row.received ? 'swept' : row.swept === '0' ? 'unswept' : 'partial'
}
const orderMarket = (row) => row.market == null && row.collection_policy ? defaultMarket : marketInfo(row).market
function selectedTerms(row) {
  const chosen = orderMarket(row)
  if (!chosen) return {}
  const { chainId, token, decimals } = chosen
  return { market: { chainId, token, decimals } }
}
export async function paymentOptions(ctx, row) {
  const options = gatewayOptions(ctx, row)
  if (!row.collection_policy) return options
  return { ...options, enableMarkets: true, policyAccess: await orderAccess(ctx, orderMarket(row), row) }
}
export function terms(row) {
  return {
    ...selectedTerms(row),
    mode: row.payment_mode,
    treasury: row.treasury,
    channel: row.channel,
    amount: amount(row.amount),
    createdAt: row.created,
  }
}
function sameMarket(market, other) {
  return market.chainId === other?.chainId && market.token === other.token && market.decimals === other.decimals
}
export function invoiceMatches(row, invoice) {
  const market = orderMarket(row)
  return market ? sameMarket(market, invoice.market) : invoice.market === undefined
}

function channelOf(row) {
  return gateway.channelFor({ ...selectedTerms(row), mode: row.payment_mode, channel: row.channel, collectId: row.collect_id })
}

export function collectionHold(ctx, row) {
  if (!row.collection_policy || !row.collect_id || row.state === 'delivered') return {}
  const unverified = row.verified == null
  if (unverified && !['review', 'expired'].includes(row.state)) return {}
  const channel = channelOf(row)
  const expired = row.created + WEEK <= nowOf(ctx)
  return { collectionHold: {
    channel, path: pathFor(channel), treasury: row.treasury, expired, ...(unverified && { verified: false }),
  } }
}

const eligible = (ctx) => ctx.policySchema ? "AND (collection_policy IS NULL OR state='delivered')" : ''

function ledgerPayment(row, result) {
  const market = orderMarket(row)
  if (!market) return result
  const proof = result?.verifiedFor
  const conflict = { state: 'review', reason: 'receipt_conflict', received: row.received }
  if (!result || (['funded', 'collected'].includes(result.state) || proof != null) &&
    (!sameMarket(market, proof) || proof.mode !== row.payment_mode || proof.treasury !== row.treasury ||
      proof.channel !== channelOf(row) || proof.hub !== paymentHub(row.payment_mode, market, row.collect_id) ||
      proof.path !== pathFor(channelOf(row)))) return conflict
  const converted = { ...result }
  const factor = 10n ** BigInt(18 - market.decimals)
  for (const field of ['received', 'deadlineReceived', 'swept', 'net']) {
    const raw = result[field]
    if (raw === undefined || (field === 'net' && raw === null)) continue
    if (!validUnits(raw)) return conflict
    const value = (BigInt(raw) * factor).toString()
    if (value.length > 30) return conflict
    converted[field] = value
  }
  return converted
}
export async function check(ctx, row, verified = false) {
  const input = {
    ...terms(row),
    collectId: row.collect_id,
    address: row.address,
    expiresAt: row.expires,
    verified,
  }
  return ledgerPayment(row, await (ctx.payments || gateway).checkPayment(input, await paymentOptions(ctx, row)))
}
export function evidenceOK(row, result, initial, now) {
  const { state, block, blockHash, time, swept, received, net, tx } = result
  if (
    !['funded', 'collected'].includes(state) ||
    !validUnits(swept) ||
    !validUnits(received) ||
    !isHash(blockHash) ||
    !Number.isSafeInteger(block) ||
    block < 1 ||
    !Number.isSafeInteger(time)
  )
    return false
  const due = BigInt(row.amount) * 1000000000000n
  const sum = BigInt(received),
    sent = BigInt(swept)
  if (time > now + 15000 || sum < due || received.length > 30) return false
  if (initial) {
    if (
      time + 999 < row.created ||
      time >= row.expires ||
      (result.deadlineReceived ?? received) !== due.toString()
    )
      return false
    if (sum > due && (now < row.expires || result.reason !== 'additional_payment')) return false
  } else if (block < row.block || sent < BigInt(row.swept) || sum < BigInt(row.received)) return false
  if (sum > due && (tx != null || net != null)) return false
  if (sent > sum || (state === 'collected') !== sent >= due) return false
  if (tx != null && !isHash(tx)) return false
  return (
    net == null ||
    (state === 'collected' && !!tx && validUnits(net) && BigInt(net) > 0n && BigInt(net) <= due)
  )
}
const delay = (attempts) => Math.min(86400000, 60000 * 3 ** Math.min(7, attempts))

function receiptSchedule(ctx, row, result, misses) {
  const now = nowOf(ctx)
  const retry = result.receiptRetryAt
  const until = Number.isSafeInteger(retry) && retry > now ? Math.min(retry, now + 86400000) : 0
  if (row.payment_mode !== 'hosted' || result.tx != null || result.reason === 'additional_payment' ||
    result.swept !== result.received) return { issue: null, until: 0 }
  const automatic = (ctx.marketSchema || row.collection_policy) && misses < 5
  return {
    issue: automatic ? 'receipt_pending' : 'receipt_missing',
    until: Math.max(until, now + (automatic ? delay(misses) : 60000)),
  }
}

export function initialSweep(ctx, result, row) {
  const { block, blockHash, time, swept, received, tx, net } = result
  const receipt = receiptSchedule(ctx, row, result, 0)
  return {
    block,
    block_hash: blockHash,
    block_time: time,
    swept,
    sweep_height: block,
    accepted: result.deadlineReceived ?? received,
    sweep_issue: result.reason === 'additional_payment' ? result.reason : receipt.issue,
    sweep_until: receipt.until,
    sweep_due: swept === received ? null : nowOf(ctx) + delay(0),
    tx: tx ?? null,
    net: net ?? null,
  }
}

export async function checkSweep(ctx, row) {
  const now = nowOf(ctx)
  const receiptOnly = row.sweep_due === null
  if (row.verified === null || row.sweep_until > now) return
  if (row.collection_policy && row.state !== 'delivered') return
  if (receiptOnly && (row.payment_mode !== 'hosted' || row.tx != null ||
    row.received !== row.swept || row.received !== row.accepted)) return
  const token = id()
  const lock = await run(
    ctx.db,
    `UPDATE orders SET sweep_lock=?,sweep_until=? WHERE id=?
    AND sweep_due IS ? AND sweep_until<=? AND swept=? AND tx IS ? AND sweep_attempts=?`,
    token,
    now + 90000,
    row.id,
    row.sweep_due,
    now,
    row.swept,
    row.tx,
    row.sweep_attempts,
  )
  if (!lock.meta.changes) return
  const attempts = row.sweep_attempts + 1
  const due = now + delay(attempts)
  try {
    const r = await check(ctx, row, true)
    requireThat(evidenceOK(row, r, false, now) && r.block >= row.sweep_height)
    const extra = r.received !== row.accepted
    const done = r.swept === r.received
    const misses = receiptOnly ? attempts : 0
    const receipt = receiptSchedule(ctx, row, r, misses)
    await run(
      ctx.db,
      `UPDATE orders SET received=?,swept=?,sweep_height=?,tx=?,net=?,sweep_due=?,sweep_lock=NULL,
      sweep_until=?,sweep_attempts=?,sweep_issue=?${r.policyReleased ? ',policy_released=1' : ''}
      WHERE id=? AND sweep_lock=?`,
      r.received,
      r.swept,
      r.block,
      extra ? null : (r.tx ?? null),
      extra ? null : (r.net ?? null),
      done ? null : due,
      extra ? 0 : receipt.until,
      done ? misses : attempts,
      extra ? 'additional_payment' : r.policySuperseded ? 'policy_superseded' : receipt.issue,
      row.id,
      token,
    )
  } catch (error) {
    const until = retryTime(error, nowOf(ctx))
    const receipt = receiptOnly ? receiptSchedule(ctx, row, { ...row, receiptRetryAt: until }, attempts) : null
    await run(
      ctx.db,
      `UPDATE orders SET sweep_lock=NULL,sweep_until=?,sweep_due=?,sweep_attempts=?,
      sweep_issue=CASE WHEN received<>accepted THEN 'additional_payment'
        WHEN sweep_issue='policy_superseded' THEN sweep_issue ELSE ? END WHERE id=? AND sweep_lock=?`,
      receipt?.until ?? until,
      receiptOnly ? null : Math.max(row.collection_policy && !row.policy_released ? now + delay(attempts - 1) : due, until),
      attempts,
      receipt?.issue ?? 'sweep_unavailable',
      row.id,
      token,
    )
  }
}
export async function nextSweep(ctx, minDelay = 0) {
  const now = nowOf(ctx)
  const row = await one(
    ctx.db,
    `SELECT * FROM orders WHERE sweep_due<=? AND sweep_until<=? ${eligible(ctx)}
       AND sweep_issue IS NOT 'policy_superseded' ORDER BY sweep_due LIMIT 1`,
    now - minDelay,
    now,
  )
  const next = row || ((ctx.marketSchema || ctx.policySchema) && await one(
    ctx.db,
    `SELECT * FROM orders WHERE sweep_issue='receipt_pending' AND sweep_due IS NULL AND sweep_until<=?
      ${eligible(ctx)} ORDER BY sweep_until LIMIT 1`,
    now - minDelay,
  ))
  if (next) await checkSweep(ctx, next)
  return !!next
}

export function parseCursor(cursor) {
  const match = /^([0-9]{1,15})\.([0-9a-z_]{1,64})$/.exec(cursor)
  requireThat(match)
  return [Number(match[1]), match[2]]
}
export function sweepRow(row, displayOnly = false) {
  const channel = channelOf(row)
  const market = orderMarket(row)
  let hub
  try {
    hub = paymentHub(row.payment_mode, market, row.collect_id)
  } catch (error) {
    // Show an untrusted historical route as a blocked row. Never fall back to the public Hub.
    if (!displayOnly || !row.collect_id?.startsWith('own_')) throw error
    hub = null
  }
  return {
    ...marketInfo(row),
    ...(hub !== HUB && { selfHub: hub }),
    id: row.id,
    ...(row.name !== undefined && { name: row.name }),
    treasury: row.treasury,
    channel,
    address: row.address,
    path: pathFor(channel),
    paymentMode: row.payment_mode,
    createdAt: row.created,
    block: row.block,
    blockHash: row.block_hash,
    received: amount(row.received, 18),
    swept: amount(row.swept, 18),
    balance: amount(BigInt(row.received) - BigInt(row.swept), 18),
  }
}
export async function listSweep(ctx, cursor) {
  const args = cursor ? parseCursor(cursor) : []
  const rows = await all(
    ctx.db,
    `SELECT id,name,treasury,channel,collect_id,address,received,swept,created,payment_mode,block,block_hash,${marketColumn(ctx)}
    FROM orders WHERE sweep_due IS NOT NULL ${eligible(ctx)} ${cursor ? 'AND (created,id)<(?,?)' : ''}
    ORDER BY created DESC,id DESC LIMIT 41`,
    ...args,
  )
  return {
    rows: await merchantLocks(ctx, rows.slice(0, 40).map((row) => sweepRow(row, true))),
    next: rows.length > 40 ? rows[39].created + '.' + rows[39].id : null,
  }
}
