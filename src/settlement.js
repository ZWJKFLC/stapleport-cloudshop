import { all, amount, id, nowOf, one, requireThat, run } from './basic.js'
import * as gateway from './payment/index.js'
import { isHash, pathFor } from './payment/evm.js'

export const validUnits = (s) => typeof s === 'string' && /^(0|[1-9]\d{0,77})$/.test(s)
export function settlement(row) {
  if (row.verified == null) return 'unpaid'
  return row.swept === row.received ? 'swept' : row.swept === '0' ? 'unswept' : 'partial'
}
export function terms(row) {
  return {
    mode: row.payment_mode,
    treasury: row.treasury,
    channel: row.channel,
    amount: amount(row.amount),
    createdAt: row.created,
  }
}
export function check(ctx, row, verified = false) {
  const input = {
    ...terms(row),
    collectId: row.collect_id,
    address: row.address,
    expiresAt: row.expires,
    verified,
  }
  return (ctx.payments || gateway).checkPayment(input, ctx.payment)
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

export function initialSweep(ctx, result) {
  const { block, blockHash, time, swept, received, tx, net } = result
  return {
    block,
    block_hash: blockHash,
    block_time: time,
    swept,
    sweep_height: block,
    accepted: result.deadlineReceived ?? received,
    sweep_issue: result.reason === 'additional_payment' ? result.reason : null,
    sweep_due: swept === received ? null : nowOf(ctx) + delay(0),
    tx: tx ?? null,
    net: net ?? null,
  }
}

export async function checkSweep(ctx, row) {
  const now = nowOf(ctx)
  if (row.verified === null || row.sweep_due === null || row.sweep_until > now) return
  const token = id()
  const lock = await run(
    ctx.db,
    `UPDATE orders SET sweep_lock=?,sweep_until=? WHERE id=?
    AND sweep_due=? AND sweep_until<=? AND swept=?`,
    token,
    now + 90000,
    row.id,
    row.sweep_due,
    now,
    row.swept,
  )
  if (!lock.meta.changes) return
  const attempts = row.sweep_attempts + 1
  const due = now + delay(attempts)
  try {
    const r = await check(ctx, row, true)
    requireThat(evidenceOK(row, r, false, now) && r.block >= row.sweep_height)
    const extra = r.received !== row.accepted
    const done = r.swept === r.received
    await run(
      ctx.db,
      `UPDATE orders SET received=?,swept=?,sweep_height=?,tx=?,net=?,sweep_due=?,sweep_lock=NULL,
      sweep_until=0,sweep_attempts=?,sweep_issue=? WHERE id=? AND sweep_lock=?`,
      r.received,
      r.swept,
      r.block,
      extra ? null : (r.tx ?? null),
      extra ? null : (r.net ?? null),
      done ? null : due,
      attempts,
      extra ? 'additional_payment' : null,
      row.id,
      token,
    )
  } catch {
    await run(
      ctx.db,
      `UPDATE orders SET sweep_lock=NULL,sweep_until=0,sweep_due=?,sweep_attempts=?,
      sweep_issue=CASE WHEN received<>accepted THEN 'additional_payment' ELSE 'sweep_unavailable' END WHERE id=? AND sweep_lock=?`,
      due,
      attempts,
      row.id,
      token,
    )
  }
}
export async function nextSweep(ctx, minDelay = 0) {
  const now = nowOf(ctx)
  const row = await one(
    ctx.db,
    `SELECT * FROM orders WHERE sweep_due<=? AND sweep_until<=? ORDER BY sweep_due LIMIT 1`,
    now - minDelay,
    now,
  )
  if (row) await checkSweep(ctx, row)
  return !!row
}

export function parseCursor(cursor) {
  const match = /^([0-9]{1,15})\.([0-9a-z_]{1,64})$/.exec(cursor)
  requireThat(match)
  return [Number(match[1]), match[2]]
}
export async function listSweep(ctx, cursor) {
  const args = cursor ? parseCursor(cursor) : []
  const rows = await all(
    ctx.db,
    `SELECT id,name,treasury,channel,address,received,swept,created,payment_mode,block,block_hash
    FROM orders WHERE sweep_due IS NOT NULL ${cursor ? 'AND (created,id)<(?,?)' : ''}
    ORDER BY created DESC,id DESC LIMIT 41`,
    ...args,
  )
  return {
    rows: rows
      .slice(0, 40)
      .map((row) => ({
        id: row.id,
        name: row.name,
        treasury: row.treasury,
        channel: row.channel,
        address: row.address,
        path: pathFor(row.channel),
        paymentMode: row.payment_mode,
        createdAt: row.created,
        block: row.block,
        blockHash: row.block_hash,
        received: amount(row.received, 18),
        swept: amount(row.swept, 18),
        balance: amount(BigInt(row.received) - BigInt(row.swept), 18),
      })),
    next: rows.length > 40 ? rows[39].created + '.' + rows[39].id : null,
  }
}
