import { all, DAY, id, one, run } from '../basic.js'
import { marketColumn, supported } from '../markets.js'
import { sweepRow } from '../settlement.js'
import { active, available, currentHub, dayStart, findMarket, marketKey, routeKey } from './data.js'

const minute = 60000
const waiting = (reason) => ({ state: 'waiting', reason })

function candidateSQL(ctx, mode) {
  return `SELECT * FROM (SELECT id,treasury,channel,collect_id,address,received,swept,created,
    payment_mode,block,block_hash,verified,amount,${marketColumn(ctx)} FROM orders o
    WHERE ${available} AND payment_mode='${mode}' AND treasury=? AND ${marketKey(ctx)}=? AND ${routeKey}=?
    ORDER BY verified,id LIMIT 10)`
}

async function selection(ctx, rule, now) {
  const params = [rule.treasury, rule.market, rule.hub]
  const market = findMarket(rule.market)
  const delegated = supported(ctx, 'delegated', rule.treasury, market)
  const rows = delegated ? await all(ctx.db,
    candidateSQL(ctx, 'direct') + ' UNION ALL ' + candidateSQL(ctx, 'delegated'), ...params, ...params)
    : await all(ctx.db, candidateSQL(ctx, 'direct'), ...params)
  if (rows.length === 0) return { reason: 'idle' }
  if (rule.used >= rule.daily) return { reason: 'daily_limit', next: dayStart(now) + DAY }
  const next = rule.last + rule.interval * minute
  if (rule.last != null && next > now) return { reason: 'interval', next }
  const delay = rule.delay * minute
  const mature = rows.filter((o) => o.verified + delay <= now)
  const groups = ['direct','delegated'].map((mode) => mature.filter((o) => o.payment_mode === mode))
    .filter((items) => items.reduce((sum, o) => sum + o.amount, 0) >= rule.minimum)
    .sort((a, b) => a[0].verified - b[0].verified)
  if (groups.length) return { rows: groups[0].map((o) => ({ ...sweepRow(o), market })) }
  const first = Math.min(...rows.filter((o) => o.verified + delay > now).map((o) => o.verified + delay))
  return Number.isFinite(first) ? { reason: 'delay', next: first } : { reason: 'minimum' }
}

async function reservation(ctx, rule, batch, now) {
  const lease = id()
  const acquired = await one(ctx.db, `UPDATE merchant_rules SET lease=?,expires=?,snapshot=?,
    checked=?,reason=NULL,next_at=0 WHERE market=? AND version=? AND mode IN ('observe','auto')
    AND treasury=(SELECT treasury FROM shop WHERE id=1) AND expires<=? AND next_at<=?
    AND NOT EXISTS(SELECT 1 FROM merchant_jobs WHERE chain=? AND ${active})
    AND NOT EXISTS(SELECT 1 FROM merchant_rules WHERE chain=? AND expires>?)
    RETURNING market`, lease, now + 180000, JSON.stringify(batch), now, rule.market, rule.version,
  now, now, rule.chain, rule.chain, now)
  if (!acquired) return waiting('busy')
  return {
    state: 'prepare', marketId: rule.market, chainId: rule.chain, treasury: rule.treasury,
    mode: rule.mode, rows: batch, maxGasPriceWei: rule.price, maxFeeWei: rule.fee, lease,
  }
}

async function receipt(db, address, treasury, now, hash) {
  const lease = id()
  const job = await one(db, `UPDATE merchant_jobs SET lease=?,expires=? WHERE hash=? AND ${active}
    AND signer=? AND treasury=? AND expires<=? RETURNING *`,
  lease, now + 180000, hash, address, treasury, now)
  if (!job) return waiting('busy')
  return {
    state: 'receipt', lease, chainId: job.chain, marketId: job.market, treasury,
    rows: JSON.parse(job.snapshot), ...JSON.parse(job.tx),
  }
}

export async function pull(ctx, shop, { address, treasury }, now) {
  const { db, executorKind } = ctx
  await run(db, `INSERT INTO merchant_signer(id,address,treasury,seen,kind) VALUES(1,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET address=excluded.address,treasury=excluded.treasury,
      seen=excluded.seen,kind=excluded.kind
    WHERE (kind=excluded.kind AND (seen<=excluded.seen-120000 OR address<>excluded.address OR treasury<>excluded.treasury))
       OR (kind<>excluded.kind AND seen<excluded.seen-600000 AND excluded.treasury=(SELECT treasury FROM shop WHERE id=1)
         AND NOT EXISTS(SELECT 1 FROM merchant_rules WHERE mode<>'manual' OR expires>?)
         AND NOT EXISTS(SELECT 1 FROM merchant_jobs WHERE ${active}))`,
  address, treasury, now, executorKind, now)
  if (!await one(db, 'SELECT 1 FROM merchant_signer WHERE id=1 AND kind=? AND address=? AND treasury=?',
    executorKind, address, treasury)) return waiting('executor_conflict')
  // One task per wake. Interleave receipts and rules so a stalled chain cannot starve another.
  const due = await one(db, `SELECT hash,updated FROM merchant_jobs WHERE ${active} AND signer=?
    AND treasury=? AND expires<=? ORDER BY updated,created LIMIT 1`, address, treasury, now)
  const resume = () => receipt(db, address, treasury, now, due.hash)
  if (treasury !== shop.treasury) return due ? resume() : waiting('treasury_changed')
  const rules = await all(db, `SELECT r.*,
    (SELECT MAX(created) FROM merchant_jobs WHERE market=r.market) AS last,
    (SELECT COUNT(*) FROM merchant_jobs WHERE market=r.market AND created>=?) AS used,
    (SELECT state FROM merchant_jobs WHERE chain=r.chain AND ${active}) AS busy
    FROM merchant_rules r WHERE r.mode IN ('auto','observe') AND r.treasury=? ORDER BY r.checked,r.market`,
  dayStart(now), treasury)
  let wait
  for (const rule of rules) {
    if (due && rule.checked != null && rule.checked >= due.updated) return resume()
    if (currentHub(findMarket(rule.market)) !== rule.hub) {
      wait ??= waiting('merchant_changed')
      continue
    }
    if (rule.signer !== address || rule.busy || rule.expires > now || rule.next_at > now) {
      wait ??= waiting(rule.signer !== address ? 'signer_changed' : rule.busy ||
        (rule.expires > now ? 'busy' : rule.reason ?? 'interval'))
      continue
    }
    const batch = await selection(ctx, rule, now)
    if (batch.rows) return reservation(ctx, rule, batch.rows, now)
    if (batch.reason !== 'idle') wait ??= waiting(batch.reason)
    if (rule.reason !== batch.reason || now - rule.checked >= 300000 || rule.lease)
      await run(db, `UPDATE merchant_rules SET checked=?,reason=?,next_at=?,lease=NULL,expires=0,snapshot=NULL
        WHERE market=? AND version=? AND expires<=? AND next_at<=?`,
      now, batch.reason, batch.next ?? 0, rule.market, rule.version, now, now)
  }
  return due ? resume() : wait ?? { state: 'idle' }
}
