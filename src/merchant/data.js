import { all, amount, DAY, one, run, sql } from '../basic.js'
import { defaultMarket, marketCatalog, supported } from '../markets.js'
import { HUB } from '../payment/market.js'
import { paymentHub } from '../payment/hub.js'

const kindColumn = "kind TEXT NOT NULL DEFAULT 'standalone' CHECK(kind IN ('standalone','embedded'))"
const schema = [
  `CREATE TABLE IF NOT EXISTS merchant_signer(
     id INTEGER PRIMARY KEY CHECK(id=1), address TEXT NOT NULL, treasury TEXT NOT NULL, seen INTEGER NOT NULL,
     ${kindColumn})`,
  `CREATE TABLE IF NOT EXISTS merchant_rules(
     market TEXT PRIMARY KEY, chain INTEGER NOT NULL, treasury TEXT NOT NULL, signer TEXT NOT NULL, hub TEXT NOT NULL,
     version INTEGER NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('manual','observe','auto')),
     minimum INTEGER NOT NULL, delay INTEGER NOT NULL, interval INTEGER NOT NULL, daily INTEGER NOT NULL,
     price TEXT NOT NULL, fee TEXT NOT NULL, checked INTEGER, reason TEXT, next_at INTEGER NOT NULL DEFAULT 0,
     lease TEXT UNIQUE, expires INTEGER NOT NULL DEFAULT 0, snapshot TEXT)`,
  `CREATE TABLE IF NOT EXISTS merchant_jobs(
     hash TEXT PRIMARY KEY, chain INTEGER NOT NULL, market TEXT NOT NULL, version INTEGER NOT NULL,
     treasury TEXT NOT NULL, signer TEXT NOT NULL, tx TEXT NOT NULL, snapshot TEXT NOT NULL,
     amount INTEGER NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
     state TEXT NOT NULL CHECK(state IN ('pending','review','reverted','confirmed')),
     lease TEXT UNIQUE, expires INTEGER NOT NULL, reason TEXT, actual TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS merchant_active ON merchant_jobs(chain) WHERE state IN ('pending','review')`,
  `CREATE INDEX IF NOT EXISTS merchant_day ON merchant_jobs(market,created DESC)`,
  `CREATE INDEX IF NOT EXISTS merchant_recent ON merchant_jobs(created DESC)`,
  `CREATE TABLE IF NOT EXISTS merchant_items(order_id TEXT PRIMARY KEY, hash TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS merchant_batch ON merchant_items(hash)`,
  `CREATE TRIGGER IF NOT EXISTS merchant_reserve AFTER INSERT ON merchant_jobs BEGIN
     INSERT OR REPLACE INTO merchant_items(order_id,hash)
       SELECT json_extract(value,'$.id'),NEW.hash FROM json_each(NEW.snapshot);
     UPDATE merchant_rules SET lease=NULL,expires=0,snapshot=NULL,checked=NEW.created,
       next_at=NEW.created+interval*60000,reason=NULL WHERE market=NEW.market AND lease=NEW.lease;
   END`,
  `CREATE TRIGGER IF NOT EXISTS merchant_stop AFTER UPDATE OF treasury ON shop WHEN OLD.treasury<>NEW.treasury BEGIN
     UPDATE merchant_rules SET mode='manual',version=version+1,lease=NULL,expires=0,snapshot=NULL,
       reason=NULL,next_at=0 WHERE treasury=OLD.treasury;
   END`,
  `CREATE TRIGGER IF NOT EXISTS merchant_revert AFTER UPDATE OF state ON merchant_jobs
   WHEN NEW.state='reverted' BEGIN
     UPDATE merchant_rules SET mode='manual',version=version+1,reason='manual_review',next_at=0,
       lease=NULL,expires=0,snapshot=NULL WHERE market=NEW.market AND version=NEW.version;
   END`,
]

const installed = (db) => one(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='merchant_rules'")

export async function ensureMerchant(db) {
  const columns = await one(db, `SELECT COUNT(*) AS n, MAX(name='kind') AS current
    FROM pragma_table_info('merchant_signer')`)
  if (!columns.n) await db.batch(schema.map((q) => sql(db, q)))
  else if (!columns.current) {
    try {
      await run(db, 'ALTER TABLE merchant_signer ADD COLUMN ' + kindColumn)
    } catch (error) {
      if (!/duplicate column name: kind/.test(error?.message)) throw error
    }
  }
}

export const dayStart = (now) => now - now % DAY
export const findMarket = (id) => marketCatalog.find((m) => m.id === id)
export function currentHub(market) {
  try {
    return market ? paymentHub('direct', market) : null
  } catch {
    return null
  }
}
export const routeKey = `CASE WHEN substr(o.collect_id,1,4)='own_' THEN '0x'||substr(o.collect_id,5,40)
  ELSE '${HUB}' END`
export const active = "state IN ('pending','review')"
export const available = `o.state='delivered' AND o.verified IS NOT NULL AND o.sweep_due IS NOT NULL
  AND o.payment_mode IN ('direct','delegated') AND o.address IS NOT NULL AND o.block>0
  AND o.swept='0' AND o.received=o.accepted AND o.received=CAST(o.amount AS TEXT)||'000000000000'
  AND NOT EXISTS(SELECT 1 FROM merchant_items i JOIN merchant_jobs j ON j.hash=i.hash
    WHERE i.order_id=o.id AND j.state<>'reverted')`
export const marketKey = (ctx) => ctx.marketSchema ? `COALESCE(o.market,'${defaultMarket.id}')` : `'${defaultMarket.id}'`

export async function stats(ctx, treasury) {
  const delegated = marketCatalog.filter((market) => supported(ctx, 'delegated', treasury, market)).map((m) => m.id)
  const byMode = delegated.length ? `OR ${marketKey(ctx)} IN (${delegated.map(() => '?').join(',')})` : ''
  const totals = await all(ctx.db, `SELECT ${marketKey(ctx)} AS market_id,${routeKey} AS hub,COUNT(*) AS n,
    SUM(o.amount) AS total FROM orders o WHERE o.treasury=? AND ${available}
    AND (o.payment_mode='direct' ${byMode}) GROUP BY market_id,hub`, treasury, ...delegated)
  return totals.filter((row) => currentHub(findMarket(row.market_id)) === row.hub)
}

export function jobDetails(row) {
  const { selfHub } = JSON.parse(row.snapshot)[0]
  return {
    marketId: row.market, state: row.state, hash: row.hash, created: row.created, updated: row.updated,
    reason: row.reason, amount: amount(row.amount), count: row.size, from: row.signer, treasury: row.treasury,
    ...(selfHub && { selfHub }),
    feeWei: JSON.parse(row.tx).feeWei, ...(row.actual && { actualFeeWei: row.actual }),
  }
}

export async function merchantLocks(ctx, rows) {
  if (!rows.length) return rows
  if (!(await installed(ctx.db))) return rows.map((row) => ({ ...row, merchantLocked: row.selfHub === null }))
  const locks = await all(ctx.db, `SELECT o.id FROM orders o WHERE o.id IN (${rows.map(() => '?').join(',')})
    AND (EXISTS(SELECT 1 FROM merchant_items i JOIN merchant_jobs j ON j.hash=i.hash
      WHERE i.order_id=o.id AND (j.state IN ('pending','review') OR
        (j.state='confirmed' AND o.swept='0' AND o.received=o.accepted))) OR
      (${available} AND EXISTS(SELECT 1 FROM merchant_rules r WHERE r.mode='auto'
        AND r.treasury=o.treasury AND r.market=${marketKey(ctx)} AND r.hub=${routeKey})))`,
  ...rows.map((row) => row.id))
  const ids = new Set(locks.map((item) => item.id))
  return rows.map((row) => ({ ...row, merchantLocked: row.selfHub === null || ids.has(row.id) }))
}
