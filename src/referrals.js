import { all, amount, flag, id, integer, nowOf, one, requireThat, run, sql, text } from './basic.js'
import { basisPoints } from './loyalty.js'
import { csvCell, csvHeaders, csvSize, states, timestamp } from './reports.js'

export const validReferral = (value) => typeof value === 'string' && /^r_[a-f0-9]{32}$/.test(value)

export function referralStatement(ctx, order, source) {
  return sql(ctx.db, `INSERT INTO referral_orders(order_id,source,bps)
    SELECT o.id,r.id,r.bps FROM orders o JOIN referral_sources r ON r.id=? AND r.active=1
    WHERE o.id=? AND o.origin<>'deposit' AND o.state='creating'`, source, order)
}

export async function referrals(ctx, data) {
  if (!data) {
    const rows = await all(ctx.db, `SELECT id,name,active,bps,version,created,orders,delivered,
      CAST(amount AS TEXT) AS gross,CAST(estimate AS TEXT) AS estimate
      FROM referral_sources ORDER BY created DESC,rowid DESC LIMIT 100`)
    return { sources: rows.map((row) => ({
      id: row.id, name: row.name, active: !!row.active, percent: amount(row.bps, 2), version: row.version,
      createdAt: row.created, orders: row.orders, delivered: row.delivered,
      amount: amount(row.gross), estimate: amount(row.estimate),
    })) }
  }
  const name = text(data.name, 48, 1)
  requireThat(!/[\r\n\t\u2028\u2029]/.test(data.name))
  const active = flag(data.active)
  const bps = typeof data.percent === 'string' && /^0(?:\.0{1,2})?$/.test(data.percent)
    ? 0 : basisPoints(data.percent)
  if (data.id === undefined) {
    requireThat(data.version === undefined)
    const source = id('r_')
    await run(ctx.db, 'INSERT INTO referral_sources(id,name,active,bps,created) VALUES(?,?,?,?,?)',
      source, name, active, bps, nowOf(ctx))
    return { ok: true, id: source, version: 1 }
  }
  requireThat(validReferral(data.id))
  const version = integer(data.version, 1, Number.MAX_SAFE_INTEGER - 1)
  const result = await run(ctx.db, `UPDATE referral_sources SET name=?,active=?,bps=?,version=version+1
    WHERE id=? AND version=?`, name, active, bps, data.id, version)
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true, id: data.id, version: version + 1 }
}

export async function referralOrders(ctx, source, params) {
  const cursor = params.get('cursor')
  requireThat(params.size === 0 || (params.size === 1 && /^[1-9]\d{0,15}$/.test(cursor)
    && Number.isSafeInteger(Number(cursor))))
  requireThat(await one(ctx.db, 'SELECT 1 FROM referral_sources WHERE id=?', source), 404, 'not_found')
  const rows = await all(ctx.db, `SELECT r.seq,r.bps,o.id,o.created,o.state,o.amount,
      CASE WHEN o.state='delivered' AND o.verified IS NOT NULL THEN o.amount*r.bps/10000 ELSE 0 END AS estimate
    FROM referral_orders r CROSS JOIN orders o ON o.id=r.order_id
    WHERE r.source=? AND r.seq<? ORDER BY r.seq DESC LIMIT ?`,
    source, cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER, csvSize + 1)
  const page = rows.slice(0, csvSize)
  const headers = csvHeaders('referrals-' + source, page.length)
  if (rows.length > csvSize) headers.set('x-report-next', String(page.at(-1).seq))
  const due = ctx.marketSchema ? '应付标价 (USDT)' : '应付 (USDT)'
  const title = `订单号,下单时间 (UTC+8),状态,${due},下单佣金比例 (%),预计佣金 (USDT)`
  const lines = page.map((row) => [
    row.id, timestamp(row.created), states.get(row.state), amount(row.amount),
    amount(row.bps, 2), amount(row.estimate),
  ].map(csvCell).join(','))
  return new Response('\ufeff' + [title, ...lines].join('\r\n') + '\r\n', { headers })
}
