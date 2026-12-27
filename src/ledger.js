import { amount, requireThat, safeId, sql } from './basic.js'
import { parseCursor } from './settlement.js'

function entries(db, dealer, deposit, cursor, q) {
  const table = deposit ? 'orders' : 'wholesale_orders'
  const time = deposit ? 'verified' : 'created'
  const value = deposit ? 'amount' : 'cost'
  const posted = deposit ? "AND origin='deposit' AND verified IS NOT NULL" : ''
  const before = cursor.length ? `AND (${time},id)<(?,?)` : ''
  const select = `SELECT id,reference,${time} AS at,CAST(${value} AS TEXT) AS units
    FROM ${table} WHERE dealer=? ${posted} ${before}`
  const args = [dealer, ...cursor]
  if (q) return sql(db, `${select} AND id=? UNION ${select} AND reference=?`, ...args, q, ...args, q)
  return sql(db, `${select} ORDER BY ${time} DESC,id DESC LIMIT 21`, ...args)
}

function lines(result, kind, sign) {
  return result.results.map(({ id, reference, at, units }) => ({
    kind,
    id,
    reference,
    at,
    amount: sign + amount(units),
  }))
}

export async function dealerLedger(ctx, id, params = new URLSearchParams()) {
  const dealer = safeId(id)
  requireThat(params.getAll('q').length <= 1 && params.getAll('cursor').length <= 1)
  const q = params.get('q')
  if (q !== null) requireThat(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(q))
  const cursor = params.has('cursor') ? parseCursor(params.get('cursor')) : []
  const [account, credits, debits] = await ctx.db.batch([
    sql(ctx.db, 'SELECT CAST(balance AS TEXT) AS balance FROM dealers WHERE id=?', dealer),
    entries(ctx.db, dealer, true, cursor, q),
    entries(ctx.db, dealer, false, cursor, q),
  ])
  requireThat(account.results.length, 404, 'not_found')
  const merged = [...lines(credits, 'deposit', '+'), ...lines(debits, 'wholesale', '-')]
  merged.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  const rows = merged.slice(0, 20)
  return {
    balance: amount(account.results[0].balance),
    rows,
    next: merged.length > 20 ? rows[19].at + '.' + rows[19].id : null,
  }
}
