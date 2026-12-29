import { amount, id, nowOf, one, Problem, requireThat, run, sql, WEEK } from './basic.js'
import { confirm } from './auth.js'
import { deliverService } from './delivery.js'
import { runApi } from './digital-api.js'
import { packedCode } from './catalog.js'
import * as gateway from './payment/index.js'
import { gatewayOptions } from './markets.js'
import { retryTime, usesCollectProxy } from './payment/transport.js'
import { check, checkSweep, evidenceOK, invoiceMatches, initialSweep, paymentOptions, terms, validUnits } from './settlement.js'
import { procure } from './vendors.js'
import { byId, canDeliver } from './views.js'

const FOREVER = 86400000
const throttled = 12000
const lease = 90000
const backoff = (attempts) => Math.min(300000, 15000 * 2 ** Math.min(5, attempts))
const released = { lock_id: null, lock_until: 0 }
const fresh = { reason: null, attempts: 0 }

function changes(ctx, row, fields) {
  const update = { ...fields, updated: nowOf(ctx) }
  return sql(
    ctx.db,
    `UPDATE orders SET ${Object.keys(update)
      .map((k) => k + '=?')
      .join(',')}
    WHERE id=? AND lock_id=? AND state=?`,
    ...Object.values(update),
    row.id,
    row.lock_id,
    row.state,
  )
}
async function finish(ctx, row, fields) {
  const result = await changes(ctx, row, { ...released, ...fields }).run()
  requireThat(result.meta.changes, 409, 'conflict')
}
const review = (ctx, row, reason, fields = {}) =>
  finish(ctx, row, { ...fields, state: 'review', reason, due: null })

async function issue(ctx, row) {
  if (row.expires <= nowOf(ctx))
    return finish(ctx, row, { state: 'expired', due: null, reason: 'not_issued' })
  let created
  try {
    created = await (ctx.payments || gateway).issuePayment(terms(row), await paymentOptions(ctx, row))
    requireThat(invoiceMatches(row, created), 409, 'order_mismatch')
  } catch (error) {
    if (
      [
        'channel_conflict',
        'order_mismatch',
        'invalid_evidence',
        'invalid_payment',
        'invalid_address',
        'collect_rejected',
        'policy_rejected',
        'policy_changed',
        'policy_inactive',
      ].includes(error.code)
    ) {
      const reason = row.collection_policy && error.code.startsWith('policy_') ? error.code : 'payment_conflict'
      return finish(ctx, row, { state: 'expired', reason, due: null })
    }
    throw error
  }
  try {
    await finish(ctx, row, {
      ...fresh,
      state: 'pending',
      collect_id: created.collectId,
      address: created.address,
      expires: created.expiresAt,
      due: nowOf(ctx) + throttled,
    })
  } catch (error) {
    if (!/UNIQUE constraint failed/.test(error.message)) throw error
    await finish(ctx, row, { state: 'expired', reason: 'payment_conflict', due: null })
  }
}

async function verify(ctx, row) {
  const result = await check(ctx, row)
  const { received, state } = result
  const now = nowOf(ctx)
  const due = BigInt(row.amount) * 1000000000000n
  if (!validUnits(received) || BigInt(received) < BigInt(row.received))
    return review(ctx, row, 'receipt_conflict')
  const value = BigInt(received)
  if (state === 'review' || (value > due && result.deadlineReceived === undefined))
    return review(ctx, row, result.reason || 'payment_review', { received })
  if (row.state === 'review' && !['funded', 'collected', 'expired'].includes(state))
    return review(ctx, row, row.reason, { received })
  if (state === 'expired') {
    if (value !== 0n || now < row.expires) return review(ctx, row, 'expiry_conflict', { received })
    return finish(ctx, row, { ...fresh, state: 'expired', due: null })
  }
  if (state !== 'collected' && state !== 'funded') {
    if (!(
      (state === 'pending' && value === 0n) ||
      (state === 'partial' && value > 0n && value < due) ||
      state === 'confirming'
    )) {
      return review(ctx, row, 'receipt_conflict', { received })
    }
    if (now > row.expires + FOREVER) return review(ctx, row, 'confirmation_timeout', { received })
    const waiting = state === 'pending' && row.state === 'confirming' ? 'confirming' : state
    return finish(ctx, row, {
      ...fresh,
      received,
      state: waiting,
      reason: result.reason ?? null,
      due: now + (usesCollectProxy(row.payment_mode, gatewayOptions(ctx, row)?.rpcUrl) ? 90000 : throttled),
    })
  }
  if (!evidenceOK(row, result, true, now)) return review(ctx, row, 'receipt_conflict', { received })
  const supplier = row.origin === 'peer' || row.origin === 'dujiao'
  const manual = row.origin === 'local' && await one(ctx.db, 'SELECT 1 FROM manual_orders WHERE order_id=?', row.id)
  await finish(ctx, row, {
    ...fresh,
    state: supplier || manual ? 'paid' : 'delivered',
    received,
    verified: now,
    ...initialSweep(ctx, result, row),
    due: supplier ? now : null,
  })
}

async function bind(ctx, row, code, remote) {
  const [fingerprint, encrypted] = await packedCode(ctx, row.product, code)
  const insert = sql(
    ctx.db,
    `INSERT INTO codes(product,fingerprint,sealed,owner,state)
    SELECT product,?,?,id,'sent' FROM orders WHERE id=? AND lock_id=? AND state=? AND verified IS NOT NULL
    AND origin IN ('peer','dujiao')`,
    fingerprint,
    encrypted,
    row.id,
    row.lock_id,
    row.state,
  )
  const deliver = changes(ctx, row, { ...released, ...fresh, state: 'delivered', remote, due: null })
  const rows = await ctx.db.batch([insert, deliver])
  requireThat(
    rows.every((r) => r.meta.changes > 0),
    409,
    'conflict',
  )
}

async function purchase(ctx, row) {
  const first = row.state === 'paid'
  if (first) {
    const dispatch = id()
    const dispatched = nowOf(ctx)
    const out = await run(
      ctx.db,
      `UPDATE orders SET state='procuring',dispatch=?,dispatched=?,due=?
      WHERE id=? AND lock_id=? AND dispatch IS NULL AND state='paid' AND verified IS NOT NULL`,
      dispatch,
      dispatched,
      dispatched + lease,
      row.id,
      row.lock_id,
    )
    requireThat(out.meta.changes, 409, 'conflict')
    row = { ...row, state: 'procuring', dispatch, dispatched }
  } else if (!row.remote && row.origin !== 'peer') {
    return review(ctx, row, 'purchase_uncertain')
  }
  let result
  try {
    result = await procure(ctx, row, first ? 'purchase' : 'lookup')
  } catch {
    if (row.origin === 'peer' && row.attempts < 4) {
      return finish(ctx, row, {
        reason: 'supplier_lookup',
        due: nowOf(ctx) + backoff(row.attempts),
        attempts: row.attempts + 1,
      })
    }
    return review(ctx, row, 'purchase_uncertain')
  }
  const remote = result.remoteId || row.remote || null
  if (row.remote && row.remote !== remote) return review(ctx, row, 'supplier_mismatch')
  try {
    if (
      result.state === 'waiting' &&
      remote &&
      row.state !== 'review' &&
      nowOf(ctx) - row.dispatched < FOREVER
    ) {
      return await finish(ctx, row, {
        remote,
        reason: result.reason ?? null,
        attempts: row.attempts + 1,
        due: nowOf(ctx) + (first ? 0 : backoff(row.attempts)),
      })
    }
    if (result.state !== 'delivered' || !remote)
      return await review(ctx, row, result.reason || 'supplier_review', { remote })
    return await bind(ctx, row, result.code, remote)
  } catch (error) {
    if (/UNIQUE constraint failed: orders/.test(error.message)) return review(ctx, row, 'supplier_mismatch')
    if (/UNIQUE constraint failed: codes/.test(error.message))
      return review(ctx, row, 'duplicate_code', { remote })
    if (error instanceof Problem && error.status === 400)
      return review(ctx, row, 'invalid_delivery', { remote })
    throw error
  }
}

async function lock(ctx, row, manual) {
  const now = nowOf(ctx)
  if (row.origin === 'local' && row.verified != null) return
  if (row.lock_until > now || row.state === 'expired' || row.state === 'delivered') return
  if (row.state === 'review') {
    if (!manual || (row.verified ? !(row.remote || row.origin === 'peer') : !row.address)) return
  } else if (!manual && (row.due === null || row.due > now)) return
  const token = id()
  const result = await run(
    ctx.db,
    `UPDATE orders SET lock_id=?,lock_until=? WHERE id=? AND state=?
    AND lock_until<=? AND due IS ? AND updated=?`,
    token,
    now + lease,
    row.id,
    row.state,
    now,
    row.due,
    row.updated,
  )
  if (result.meta.changes > 0) return { ...row, lock_id: token }
}

export async function advance(ctx, row, manual = false) {
  for (let i = 0; i < 3; i++) {
    const owned = await lock(ctx, row, manual && i === 0)
    if (!owned) return i ? row : byId(ctx, row.id)
    try {
      if (owned.state === 'creating') await issue(ctx, owned)
      else if (owned.verified != null) await purchase(ctx, owned)
      else await verify(ctx, owned)
    } catch (error) {
      const saved = await byId(ctx, row.id)
      if (saved.lock_id === owned.lock_id) {
        const until = saved.verified == null ? retryTime(error, nowOf(ctx)) : 0
        if (saved.state === 'review') await finish(ctx, saved, { due: null, lock_until: until })
        else if (nowOf(ctx) > saved.expires + FOREVER) await review(ctx, saved, 'verification_unavailable')
        else
          await finish(ctx, saved, {
            attempts: saved.attempts + 1,
            lock_until: until,
            due: Math.max(until, nowOf(ctx) + backoff(saved.attempts)),
            reason: saved.verified ? 'supplier_lookup' : 'payment_unavailable',
          })
      }
    }
    row = await byId(ctx, row.id)
    if (row.digital_kind === 'api' && row.state === 'paid') {
      await runApi(ctx, row.id)
      row = await byId(ctx, row.id)
    }
    if (row.collection_policy && row.state === 'delivered') await checkSweep(ctx, row)
    if (row.due === null || (row.state !== 'paid' && row.state !== 'procuring') || row.due > nowOf(ctx)) return row
  }
  return row
}

export async function manualDelivery(ctx, row, data) {
  await confirm(ctx, data.key)
  requireThat(canDeliver(row), 409, 'conflict')
  requireThat(row.created + WEEK > nowOf(ctx), 409, 'delivery_expired')
  if (row.origin === 'local') {
    await deliverService(ctx, row, data.content)
    if (row.collection_policy) await checkSweep(ctx, await byId(ctx, row.id))
    return
  }
  const token = id()
  const r = await run(
    ctx.db,
    `UPDATE orders SET lock_id=?,lock_until=?
    WHERE id=? AND lock_until<=? AND state='review' AND verified IS NOT NULL AND updated=?`,
    token,
    nowOf(ctx) + lease,
    row.id,
    nowOf(ctx),
    row.updated,
  )
  requireThat(r.meta.changes > 0, 409, 'conflict')
  try {
    await bind(ctx, { ...row, lock_id: token }, data.code, row.remote)
  } catch (error) {
    await run(ctx.db, 'UPDATE orders SET lock_until=0,lock_id=NULL WHERE id=? AND lock_id=?', row.id, token)
    throw error
  }
  if (row.collection_policy) await checkSweep(ctx, await byId(ctx, row.id))
}

export async function nextDue(ctx) {
  const now = nowOf(ctx)
  const row = await one(
    ctx.db,
    `SELECT * FROM orders WHERE due<=? AND lock_until<=? ORDER BY due LIMIT 1`,
    now,
    now,
  )
  if (row) await advance(ctx, row)
  return !!row
}
