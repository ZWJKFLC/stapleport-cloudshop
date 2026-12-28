import { confirm } from '../auth.js'
import { all, amount, micro, nowOf, one, Problem, requireThat } from '../basic.js'
import { getShop } from '../catalog.js'
import { defaultMarket, marketCatalog } from '../markets.js'
import { HUB } from '../payment/market.js'
import { active, currentHub, dayStart, ensureMerchant, findMarket, jobDetails, stats } from './data.js'

const changed = (condition) => requireThat(condition, 409, 'merchant_changed')
const valid = (condition) => requireThat(condition, 400, 'merchant_rule')
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max
const positive = (value, max) => typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value) && BigInt(value) <= max
const signerOf = (db) => one(db, 'SELECT address,treasury,seen AS lastSeen,kind FROM merchant_signer WHERE id=1')
const fields = new Set(['key', 'treasury', 'marketId', 'version', 'mode', 'signer', 'acknowledged', 'minimum',
  'delayMinutes', 'intervalMinutes', 'dailyLimit', 'maxGasPriceWei', 'maxFeeWei', 'selfHub'])

function limits(data) {
  valid(data.acknowledged === true && integer(data.delayMinutes, 0, 43200) &&
    integer(data.intervalMinutes, 0, 43200) && integer(data.dailyLimit, 1, 1440) &&
    positive(data.maxGasPriceWei, 1000000000000n) && positive(data.maxFeeWei, 100000000000000000n))
  try {
    return micro(data.minimum, 1, 10000000000000)
  } catch {
    throw new Problem(400, 'merchant_rule')
  }
}

async function executorState(ctx, shop, signer) {
  const embedded = !!ctx.executor?.embedded
  const configured = !!ctx.executor?.configured
  const kind = signer?.kind ?? null
  const status = (issue = null) => ({ embedded, configured, kind, issue })
  if (!configured) return status()
  if (!embedded || kind === 'standalone') return status('executor_conflict')
  try {
    const identity = await ctx.executor.inspect()
    if (['gas_key', 'gas_wallet', 'invalid_treasury'].includes(identity?.issue)) return status(identity.issue)
    if (identity?.treasury !== shop.treasury) return status('treasury_changed')
    if (signer && signer.address !== identity.address) return status('executor_conflict')
    return status()
  } catch {
    return status('executor_conflict')
  }
}

async function settings(ctx, shop, now) {
  const { db } = ctx
  const [signer, rules, totals, daily, recent, pending] = await Promise.all([
    signerOf(db), all(db, 'SELECT * FROM merchant_rules'), stats(ctx, shop.treasury),
    all(db, 'SELECT market,COUNT(*) AS n FROM merchant_jobs WHERE created>=? GROUP BY market', dayStart(now)),
    all(db, 'SELECT * FROM merchant_jobs ORDER BY created DESC LIMIT 20'),
    all(db, 'SELECT * FROM merchant_jobs WHERE ' + active),
  ])
  const enabled = new Set((shop.markets ?? [defaultMarket]).map((m) => m.id))
  totals.forEach((item) => enabled.add(item.market_id))
  rules.forEach((rule) => enabled.add(rule.market))
  const jobs = new Map([...pending, ...recent].map((row) => [row.hash, jobDetails(row)]))
  return {
    treasury: shop.treasury, now, executor: await executorState(ctx, shop, signer),
    signer: signer && { address: signer.address, treasury: signer.treasury, lastSeen: signer.lastSeen },
    jobs: [...jobs.values()],
    rules: marketCatalog.filter((m) => enabled.has(m.id)).map((market) => {
      const stored = rules.find((r) => r.market === market.id)
      const row = stored?.treasury === shop.treasury ? stored : null
      const hub = currentHub(market)
      const tally = totals.find((r) => r.market_id === market.id)
      return {
        marketId: market.id, market, mode: row?.mode ?? 'manual', version: stored?.version ?? 0,
        ...(hub && hub !== HUB && { selfHub: hub }),
        ...(!hub && { hubUnavailable: true }),
        ...(row && row.mode !== 'manual' && row.hub !== hub && { hubChanged: true }),
        minimum: row ? amount(row.minimum) : '1', delayMinutes: row?.delay ?? 0,
        intervalMinutes: row?.interval ?? 0, maxGasPriceWei: row?.price ?? '', maxFeeWei: row?.fee ?? '',
        dailyLimit: row?.daily ?? 1, signer: row?.signer ?? null, reason: row?.reason ?? null,
        lastCheck: row?.checked ?? null, eligible: tally?.n ?? 0, total: amount(tally?.total ?? 0),
        nextAt: row?.next_at > now ? row.next_at : null, usedToday: daily.find((r) => r.market === market.id)?.n ?? 0,
      }
    }),
  }
}

async function save(ctx, shop, data, now) {
  const { db } = ctx
  const { marketId, mode, version, treasury } = data
  const market = findMarket(marketId)
  valid(Object.keys(data).every((key) => fields.has(key)) && market && ['auto','observe','manual'].includes(mode) &&
    integer(version, 0, Number.MAX_SAFE_INTEGER - 1))
  changed(treasury === shop.treasury)
  if (mode === 'manual') {
    const paused = await one(db, `UPDATE merchant_rules SET mode='manual',version=version+1,lease=NULL,
      expires=0,snapshot=NULL,next_at=0,reason=NULL WHERE market=? AND version=? AND treasury=?
      AND treasury=(SELECT treasury FROM shop WHERE id=1) RETURNING version`, marketId, version, treasury)
    changed(paused)
    return { ok: true, version: paused.version }
  }
  const minimum = limits(data)
  const hub = currentHub(market)
  changed(hub && hub !== treasury && (hub === HUB ? !Object.hasOwn(data, 'selfHub') : hub === data.selfHub))
  const signed = await signerOf(db)
  requireThat(signed && signed.lastSeen <= now && signed.lastSeen >= now - 600000, 409, 'merchant_not_ready')
  const executor = await executorState(ctx, shop, signed)
  requireThat(!executor.issue && executor.configured === (signed.kind === 'embedded'), 409, 'merchant_not_ready')
  requireThat(signed.address === data.signer && signed.treasury === treasury && signed.address !== treasury,
    409, 'merchant_signer')
  if (!(shop.markets ?? [defaultMarket]).includes(market))
    changed((await stats(ctx, treasury)).some((r) => r.market_id === marketId))
  requireThat(!(await one(db, `SELECT 1 FROM merchant_jobs WHERE market=? AND ${active}`, marketId)),
    409, 'merchant_pending')
  const saved = await one(db, `INSERT INTO merchant_rules
    (market,chain,treasury,signer,version,mode,minimum,delay,interval,daily,price,fee,hub)
    SELECT ?,?,?,?,?+1,?,?,?,?,?,?,?,?
      WHERE (SELECT treasury FROM shop WHERE id=1)=?
        AND COALESCE((SELECT version FROM merchant_rules WHERE market=?),0)=?
        AND EXISTS(SELECT 1 FROM merchant_signer WHERE id=1 AND address=? AND treasury=? AND kind=? AND seen>=?)
        AND NOT EXISTS(SELECT 1 FROM merchant_jobs WHERE market=? AND ${active})
    ON CONFLICT(market) DO UPDATE SET treasury=excluded.treasury,signer=excluded.signer,hub=excluded.hub,
      mode=excluded.mode,minimum=excluded.minimum,delay=excluded.delay,interval=excluded.interval,
      version=excluded.version,daily=excluded.daily,price=excluded.price,fee=excluded.fee,
      lease=NULL,expires=0,snapshot=NULL,next_at=0,checked=NULL,reason=NULL
    RETURNING version`, marketId, market.chainId, treasury, signed.address, version, mode, minimum, data.delayMinutes,
  data.intervalMinutes, data.dailyLimit, data.maxGasPriceWei, data.maxFeeWei, hub, treasury, marketId, version,
  signed.address, treasury, signed.kind, now - 600000, marketId)
  changed(saved)
  return { ok: true, version: saved.version }
}

export async function merchantSettings(ctx, data) {
  if (data !== undefined) await confirm(ctx, data.key)
  const shop = await getShop(ctx, true)
  requireThat(shop?.paymentMode, 409, 'shop_required')
  await ensureMerchant(ctx.db)
  return data === undefined ? settings(ctx, shop, nowOf(ctx)) : save(ctx, shop, data, nowOf(ctx))
}
