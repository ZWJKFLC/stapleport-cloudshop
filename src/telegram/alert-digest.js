import { awaiting } from '../../migrations/alerts.js'
import { all, one } from '../basic.js'

const pageSize = 200
const overlapMs = 60_000

export async function baseline(db, settings, previous) {
  const seen = previous ? JSON.parse(previous.seen) : {}
  const start = await one(
    db,
    'SELECT delivered, COALESCE((SELECT max(seq) FROM messages),0) AS tickets FROM totals WHERE id=1',
  )
  return JSON.stringify({
    stock: settings.stock && settings.threshold === previous?.threshold ? seen.stock : {},
    paid: settings.paid && previous?.paid ? seen.paid : { after: [0, 0], counted: [] },
    delivered: settings.delivered && previous?.delivered ? seen.delivered : start.delivered,
    tickets: settings.tickets && previous?.tickets ? seen.tickets : start.tickets,
  })
}

async function inventory(db, threshold, seen, lines) {
  const rows = await all(
    db,
    `SELECT rowid AS item, stock=0 AS empty FROM products
     WHERE active=1 AND stock_issue IS NULL AND stock<=? ORDER BY rowid`,
    threshold,
  )
  const current = {}
  let low = 0
  let empty = 0
  for (const { item, empty: soldOut } of rows) {
    current[item] = soldOut
    if (soldOut && !seen.stock[item]) empty++
    else if (!soldOut && !Object.hasOwn(seen.stock, item)) low++
  }
  if (low) lines.push(`低库存 ${low} 款（剩 1 至 ${threshold} 件）`)
  if (empty) lines.push(`售罄 ${empty} 款`)
  seen.stock = current
}

async function pending(db, seen, lines) {
  const { after, counted } = seen.paid
  const rows = await all(
    db,
    `SELECT verified, rowid AS seq, origin='local' AND state='paid'
       AND NOT EXISTS (SELECT 1 FROM digital_orders WHERE order_id=orders.id) AS manual
     FROM orders WHERE ${awaiting}
     AND (verified,rowid)>(?,?) ORDER BY verified,rowid LIMIT ${pageSize}`,
    ...after,
  )
  const previous = new Set(counted)
  const added = rows.filter((row) => !previous.has(row.seq))
  if (!added.length) return
  const { verified, seq } = rows.at(-1)
  const overlap = verified - overlapMs
  seen.paid = rows.length === pageSize
    ? { after: [verified, seq], counted: [] }
    : {
        after: overlap > after[0] ? [overlap, 0] : after,
        counted: rows.filter((row) => row.verified >= overlap).map((row) => row.seq),
      }
  const manual = added.filter((row) => row.manual).length
  lines.push(`已付款待处理 ${added.length} 单` + (manual ? `（待人工交付 ${manual} 单）` : ''))
}

async function support(db, seen, lines) {
  const row = await one(
    db,
    `WITH recent AS (SELECT seq,role,order_id FROM messages WHERE seq>? ORDER BY seq LIMIT ${pageSize})
     SELECT max(seq) AS cursor, count(DISTINCT CASE WHEN role='buyer' AND ticket='open'
       THEN order_id END) AS total FROM recent JOIN orders ON orders.id=recent.order_id`,
    seen.tickets,
  )
  if (row.cursor) seen.tickets = row.cursor
  if (row.total) lines.push(`新工单或追问待回复 ${row.total} 单`)
}

export async function digest(db, settings) {
  const seen = JSON.parse(settings.seen)
  const lines = []
  if (settings.paid) await pending(db, seen, lines)
  if (settings.tickets) await support(db, seen, lines)
  if (settings.stock) await inventory(db, settings.threshold, seen, lines)
  if (settings.delivered) {
    const { delivered } = await one(db, 'SELECT delivered FROM totals WHERE id=1')
    const added = delivered - seen.delivered
    if (added > 0) lines.push(`已交付 ${added} 单`)
    seen.delivered = delivered
  }
  return { seen: JSON.stringify(seen), lines }
}
