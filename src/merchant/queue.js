import { missingDatabase, ready } from '../auth.js'
import { nowOf, one, run } from '../basic.js'
import { getShop } from '../catalog.js'
import { gatewayOptions, supported } from '../markets.js'
import { isHash, payoutAddress } from '../payment/evm.js'
import { validateIndependentRpcUrl } from '../payment/transport.js'
import { checkSweep } from '../settlement.js'
import { active, available, currentHub, dayStart, ensureMerchant, findMarket, marketKey, routeKey } from './data.js'
import { pull } from './schedule.js'

const decline = () => ({ ok: false, reason: 'merchant_changed' })
const reasons = new Set([
  'simulated','gas_key','gas_wallet','invalid_treasury','invalid_rows','invalid_limits','invalid_record',
  'rpc','chain_changed','chain_stale','contract','permission','balance_changed','gas_price','fee_cap',
  'insufficient_gas','pending_nonce','simulation','base_fee','signing',
])
const numeric = (value) => typeof value === 'string' && /^(0|[1-9]\d{0,19})$/.test(value)
const txFields = ['gas','nonce','gasPriceWei','feeWei','extraWei']

function identity({ address, treasury }) {
  try {
    return address !== treasury && address === payoutAddress(address) && treasury === payoutAddress(treasury)
  } catch {
    return false
  }
}

async function stop(db, { lease, address, treasury, reason }, now) {
  if (!reasons.has(reason)) return decline()
  const stopped = await one(db, `UPDATE merchant_rules SET lease=NULL,snapshot=NULL,expires=0,
    checked=?,reason=?,next_at=? WHERE lease=? AND signer=? AND treasury=? RETURNING market`,
  now, reason, now + 60000, lease, address, treasury)
  return { ok: !!stopped }
}

function validRecord(tx, address) {
  return tx?.from === address && isHash(tx.hash) && tx.hash === tx.hash.toLowerCase() &&
    Object.keys(tx).length === txFields.length + 2 && txFields.every((field) => numeric(tx[field])) &&
    BigInt(tx.nonce) <= BigInt(Number.MAX_SAFE_INTEGER) && BigInt(tx.gas) >= 21000n &&
    BigInt(tx.gas) <= 30000000n && BigInt(tx.gasPriceWei) > 0n &&
    BigInt(tx.feeWei) === BigInt(tx.gas) * BigInt(tx.gasPriceWei) + BigInt(tx.extraWei)
}

async function commit(ctx, { lease, address, treasury, tx }, now) {
  if (!validRecord(tx, address)) return decline()
  const rule = await one(ctx.db, `SELECT market,hub,json_extract(snapshot,'$[0].paymentMode') AS payment
    FROM merchant_rules WHERE lease=? AND signer=?`, lease, address)
  if (!rule || currentHub(findMarket(rule.market)) !== rule.hub ||
    !supported(ctx, rule.payment, treasury, findMarket(rule.market))) return decline()
  const ids = `FROM json_each(r.snapshot) item JOIN orders o ON o.id=json_extract(item.value,'$.id')`
  const inserted = await one(ctx.db, `INSERT INTO merchant_jobs
    (hash,chain,market,version,treasury,signer,tx,snapshot,amount,size,created,updated,state,lease,expires,reason)
    SELECT ?,chain,market,version,treasury,signer,?,snapshot,(SELECT SUM(o.amount) ${ids}),
      json_array_length(snapshot),?,?,'pending',lease,?,'broadcast_unknown'
    FROM merchant_rules r WHERE lease=? AND mode='auto' AND expires>? AND signer=? AND treasury=?
      AND treasury=(SELECT treasury FROM shop WHERE id=1)
      AND EXISTS(SELECT 1 FROM merchant_signer s WHERE s.address=r.signer AND s.treasury=r.treasury AND s.kind=? AND s.seen>=?)
      AND CAST(price AS INTEGER)>=CAST(? AS INTEGER) AND CAST(fee AS INTEGER)>=CAST(? AS INTEGER)
      AND NOT EXISTS(SELECT 1 FROM merchant_jobs WHERE chain=r.chain AND ${active})
      AND NOT EXISTS(SELECT 1 FROM merchant_jobs WHERE hash=?)
      AND (SELECT COUNT(*) FROM merchant_jobs WHERE market=r.market AND created>=?) < daily
      AND NOT EXISTS(SELECT 1 FROM merchant_jobs WHERE market=r.market AND created>?-r.interval*60000)
      AND json_array_length(snapshot) BETWEEN 1 AND 10
      AND (SELECT SUM(o.amount) ${ids})>=r.minimum
      AND (SELECT COUNT(*) ${ids} WHERE ${available} AND ${marketKey(ctx)}=r.market AND o.treasury=r.treasury
        AND ${routeKey}=r.hub
        AND json_extract(item.value,'$.received')=rtrim(rtrim(printf('%d.%06d',o.amount/1000000,o.amount%1000000),'0'),'.')
        AND o.verified+r.delay*60000<=? AND o.channel=json_extract(item.value,'$.channel')
        AND o.address=json_extract(item.value,'$.address') AND o.block=json_extract(item.value,'$.block')
        AND o.block_hash=json_extract(item.value,'$.blockHash') AND o.created=json_extract(item.value,'$.createdAt')
        AND o.payment_mode=json_extract(item.value,'$.paymentMode'))=json_array_length(snapshot)
    RETURNING hash`, tx.hash, JSON.stringify(tx), now, now, now + 90000, lease, now, address, treasury,
  ctx.executorKind, now - 600000, tx.gasPriceWei, tx.feeWei, tx.hash, dayStart(now), now, now)
  return inserted ? { ok: true } : decline()
}

async function reconcile(ctx, hash, now) {
  await run(ctx.db, `UPDATE orders SET sweep_due=? WHERE id IN
    (SELECT order_id FROM merchant_items WHERE hash=?) AND sweep_due IS NOT NULL`, now, hash)
  const row = await one(ctx.db, `SELECT o.* FROM orders o JOIN merchant_items i ON o.id=i.order_id
    WHERE i.hash=? AND o.sweep_due IS NOT NULL AND o.sweep_until<=? LIMIT 1`, hash, now)
  if (!row) return
  if (row.payment_mode === 'delegated') {
    try {
      validateIndependentRpcUrl(gatewayOptions(ctx, row).rpcUrl)
    } catch {
      return
    }
  }
  await checkSweep(ctx, row)
}

async function finish(ctx, input, now) {
  const { lease, hash, address, treasury, state, reason, actualFeeWei } = input
  if (!isHash(hash) || !['pending','confirmed','review','reverted'].includes(state)) return decline()
  const final = ['confirmed','reverted'].includes(state)
  if (final && (!numeric(actualFeeWei) || BigInt(actualFeeWei) === 0n)) return decline()
  const message = state === 'review' || state === 'reverted' ? 'manual_review' :
    reasons.has(reason) || ['submitted','broadcast_unknown'].includes(reason) ? reason : null
  const job = await one(ctx.db, `UPDATE merchant_jobs SET state=?,reason=CASE
      WHEN ?='pending' AND reason='broadcast_unknown' AND ? IS NOT 'submitted' THEN reason ELSE ? END,
      actual=?,updated=?,lease=NULL,expires=? WHERE hash=? AND lease=? AND signer=? AND treasury=?
      AND ${active} AND (? IS NULL OR CAST(? AS INTEGER)<=CAST(json_extract(tx,'$.feeWei') AS INTEGER))
    RETURNING hash`, state, state, message, message, final ? actualFeeWei : null, now,
  now + (state === 'review' ? 1800000 : 30000), hash, lease, address, treasury,
  final ? actualFeeWei : null, final ? actualFeeWei : null)
  if (!job) return decline()
  if (state === 'confirmed') await reconcile(ctx, hash, now)
  return { ok: true }
}

export async function merchantExchange(env, input, options = {}) {
  if (options.demo || !input || !identity(input)) return decline()
  const embedded = options.executorKind === 'embedded'
  if ((embedded && !options.executor?.embedded) || embedded !== !!options.executor?.configured)
    return input.op === 'pull' ? { state: 'waiting', reason: 'executor_conflict' } : decline()
  const ctx = {
    executorKind: embedded ? 'embedded' : 'standalone',
    env, db: env.DB, quick: !!options.quick, demo: false, clock: options.clock ?? options.payment?.now,
    payment: { ...options.payment, rpcUrl: env.SHOP_RPC_URL }, payments: options.payments,
  }
  try {
    await ready(ctx)
  } catch (error) {
    if (missingDatabase(error)) return { state: 'idle' }
    throw error
  }
  const shop = await getShop(ctx, true)
  if (!shop?.paymentMode) return { state: 'idle' }
  await ensureMerchant(ctx.db)
  const now = nowOf(ctx)
  if (input.op === 'pull') return pull(ctx, shop, input, now)
  if (typeof input.lease !== 'string' || !/^[a-f0-9]{32}$/.test(input.lease)) return decline()
  if (!await one(ctx.db, 'SELECT 1 FROM merchant_signer WHERE id=1 AND kind=?', ctx.executorKind)) return decline()
  if (input.op === 'wait') return stop(ctx.db, input, now)
  if (input.op === 'commit') return commit(ctx, input, now)
  if (input.op === 'finish') return finish(ctx, input, now)
  return decline()
}
