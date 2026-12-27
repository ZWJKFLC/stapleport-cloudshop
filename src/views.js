import { all, amount, nowOf, one, requireThat, run, safeId, seal, text, unseal, WEEK } from './basic.js'
import { coupons, deliveredCodes, getShop, listProducts, rpcConfigured } from './catalog.js'
import { suppliers } from './vendors.js'
import { settlement, parseCursor } from './settlement.js'
import { dealers } from './peer.js'

export function canDeliver(row) {
  return (
    row.state === 'review' &&
    row.verified !== null &&
    (row.origin === 'peer' || row.origin === 'dujiao') &&
    row.qty === 1
  )
}
async function conversation(ctx, row) {
  if (!row.ticket) return null
  const rows = await all(
    ctx.db,
    'SELECT role,body,created FROM messages WHERE order_id=? ORDER BY seq LIMIT 80',
    row.id,
  )
  const messages = await Promise.all(
    rows.map(async (m) => ({
      role: m.role,
      body: await unseal(ctx, 'message:' + row.id + ':' + m.role, m.body),
      createdAt: m.created,
    })),
  )
  return { status: row.ticket, messages }
}
export async function reply(ctx, row, data, merchant = false) {
  if (merchant && data.close === true) {
    const out = await run(
      ctx.db,
      `UPDATE orders SET ticket='closed' WHERE id=? AND ticket IS NOT NULL`,
      row.id,
    )
    requireThat(out.meta.changes, 409, 'conflict')
    return
  }
  const role = merchant ? 'merchant' : 'buyer'
  const msg = await seal(ctx, 'message:' + row.id + ':' + role, text(data.body, 800, 1))
  await run(
    ctx.db,
    'INSERT INTO messages(order_id,role,body,created) VALUES(?,?,?,?)',
    row.id,
    role,
    msg,
    nowOf(ctx),
  )
}

function summary(row) {
  return {
    id: row.id,
    name: row.name,
    quantity: row.qty,
    amount: amount(row.amount),
    received: amount(row.received, 18),
    state: row.state,
    createdAt: row.created,
    ticketStatus: row.ticket,
    source: row.origin,
    settlement: settlement(row),
  }
}
export const paymentInfo = (row) => ({
  address: row.address,
  expiresAt: row.expires,
  received: amount(row.received, 18),
  accepted: row.accepted ? amount(row.accepted, 18) : null,
  net: row.net == null ? null : amount(row.net, 18),
})

export async function buyerOrder(ctx, hash) {
  const row = await one(
    ctx.db,
    `SELECT * FROM orders WHERE proof=? AND origin<>'deposit' AND created>?`,
    hash,
    nowOf(ctx) - WEEK,
  )
  requireThat(row, 404, 'not_found')
  return row
}

export async function buyerView(ctx, row) {
  const now = nowOf(ctx)
  requireThat(row.origin !== 'deposit' && row.created + WEEK > now, 404, 'not_found')
  const shop = await getShop(ctx)
  const codes = row.state === 'delivered' ? await deliveredCodes(ctx, row.id, row.product, row.qty) : []
  return {
    order: {
      id: row.id,
      name: row.name,
      productId: row.product,
      quantity: row.qty,
      price: amount(row.price),
      discount: amount(row.discount),
      state: row.state,
      createdAt: row.created,
      accessUntil: row.created + WEEK,
      expiresAt: row.expires,
      amount: amount(row.amount),
      received: amount(row.received, 18),
      tx: row.tx,
      address: row.state === 'pending' && row.expires > now && row.received === '0' ? row.address : null,
      support: shop?.support ?? '',
      codes,
      ticket: await conversation(ctx, row),
    },
  }
}

const filters = new Map([
  ['all', '1'],
  ['review', `state='review'`],
  ['tickets', `ticket IS NOT NULL`],
  ['pending', `state IN ('creating','pending','partial','confirming','paid','procuring')`],
])
export async function orders(ctx, params = new URLSearchParams()) {
  const condition = filters.get(params.get('filter') || 'all')
  requireThat(condition)
  const args = []
  const where = [condition]
  const q = params.get('q')
  const cursor = params.get('cursor')
  if (q) {
    where.push('id=?')
    args.push(safeId(q))
  }
  if (cursor) {
    where.push('(created,id)<(?,?)')
    args.push(...parseCursor(cursor))
  }
  const rows = await all(
    ctx.db,
    `SELECT id,name,qty,amount,received,state,created,ticket,origin,verified,swept FROM orders
    WHERE ${where.join(' AND ')} ORDER BY created DESC,id DESC LIMIT 61`,
    ...args,
  )
  return {
    orders: rows.slice(0, 60).map(summary),
    next: rows.length > 60 ? rows[59].created + '.' + rows[59].id : null,
  }
}

export async function byId(ctx, id) {
  const row = await one(ctx.db, 'SELECT * FROM orders WHERE id=?', safeId(id))
  requireThat(row, 404, 'not_found')
  return row
}
export async function detail(ctx, row) {
  return {
    order: {
      ...summary(row),
      ...paymentInfo(row),
      treasury: row.treasury,
      tx: row.tx,
      paymentMode: row.payment_mode,
      block: row.block,
      blockHash: row.block_hash,
      swept: amount(row.swept, 18),
      reason: row.reason ?? row.sweep_issue,
      ticket: await conversation(ctx, row),
      remoteId: row.remote,
      cost: row.cost,
      currency: row.currency,
      canDeliver: canDeliver(row),
      supplierId: row.supplier,
      dealerId: row.dealer,
    },
  }
}

export async function dashboard(ctx) {
  const totals = await one(
    ctx.db,
    `SELECT CAST(sales AS TEXT) AS sales,CAST(unswept AS TEXT) AS us,dust,review,delivered,pending,tickets FROM totals WHERE id=1`,
  )
  return {
    rpcConfigured: rpcConfigured(ctx),
    shop: await getShop(ctx, true),
    products: await listProducts(ctx, true),
    suppliers: await suppliers(ctx),
    dealers: await dealers(ctx),
    coupons: await coupons(ctx),
    stats: {
      unswept: amount(BigInt(totals.us) * 1000000000000n + BigInt(totals.dust), 18),
      sales: amount(totals.sales),
      delivered: totals.delivered,
      pending: totals.pending,
      review: totals.review,
      openTickets: totals.tickets,
    },
    orders: (await orders(ctx)).orders,
  }
}
