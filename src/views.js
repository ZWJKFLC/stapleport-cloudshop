import { marketColumn, marketInfo, marketSettings } from './markets.js'
import { canClaim } from './loyalty.js'
import { all, amount, nowOf, one, requireThat, run, safeId, seal, text, unseal, WEEK } from './basic.js'
import { coupons, deliveredCodes, getShop, listProducts, rpcConfigured } from './catalog.js'
import { suppliers } from './vendors.js'
import { collectionHold, settlement, parseCursor } from './settlement.js'
import { dealers } from './peer.js'
import { BASKET, basketItems, isBasket } from './basket.js'
import { orderOptions } from './delivery.js'
import { readPrivateText } from './digital-products.js'
import { apiReady } from './digital-api.js'
import { promotionDetails } from './promotions.js'

export function canDeliver(row) {
  if (row.digital_kind) return false
  if (row.origin === 'local') return !isBasket(row) && row.state === 'paid' && row.verified != null && row.qty === 1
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
  if (merchant) requireThat(row.created + WEEK > nowOf(ctx), 409, 'ticket_expired')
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

function summary(ctx, row) {
  return {
    ...marketInfo(row),
    id: row.id,
    name: row.name,
    quantity: row.units ?? row.qty,
    amount: amount(row.amount),
    received: amount(row.received, 18),
    state: row.state,
    createdAt: row.created,
    ticketStatus: row.ticket,
    source: row.origin,
    ...(row.manual && { fulfillment: row.digital_kind ?? 'manual' }),
    ...(row.api_status && { apiStatus: row.api_status }),
    ...((row.digital_kind || canDeliver(row)) && row.created + WEEK <= nowOf(ctx) && { deliveryExpired: true }),
    ...(row.variant && { variant: row.variant }),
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
  const items = isBasket(row) ? await basketItems(ctx, row, true) : null
  const options = items ? { items } : await orderOptions(ctx, row, true)
  const codes = items ? items.flatMap((line) => line.codes)
    : row.state === 'delivered' && !options.fulfillment ? await deliveredCodes(ctx, row.id, row.product, row.qty) : []
  return {
    order: {
      ...marketInfo(row),
      id: row.id,
      name: row.name,
      productId: items ? BASKET : row.product,
      quantity: row.qty,
      price: amount(row.price),
      discount: amount(row.discount),
      ...options,
      ...(await canClaim(ctx, row) ? { loyalty: true } : {}),
      ...(row.discount || items ? await promotionDetails(ctx, row) : {}),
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
  ['manual', `origin='local' AND state='paid' AND verified IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM digital_orders WHERE order_id=orders.id)`],
  ['api', `origin='local' AND state='paid' AND verified IS NOT NULL
    AND EXISTS (SELECT 1 FROM digital_api_jobs WHERE order_id=orders.id)`],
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
    `SELECT id,name,qty,amount,received,state,created,ticket,origin,verified,swept,${marketColumn(ctx)},
      CASE WHEN origin='local' AND product IS NULL THEN
        (SELECT sum(qty) FROM cart_lines c WHERE c.order_id=orders.id) END AS units,
      EXISTS (SELECT 1 FROM manual_orders m WHERE m.order_id=orders.id) AS manual,
      (SELECT kind FROM digital_orders d WHERE d.order_id=orders.id) AS digital_kind,
      (SELECT status FROM digital_api_jobs j WHERE j.order_id=orders.id) AS api_status,
      (SELECT x.variant FROM order_options x WHERE x.order_id=orders.id) AS variant
    FROM orders
    WHERE ${where.join(' AND ')} ORDER BY created DESC,id DESC LIMIT 61`,
    ...args,
  )
  return {
    orders: rows.slice(0, 60).map((row) => summary(ctx, row)),
    next: rows.length > 60 ? rows[59].created + '.' + rows[59].id : null,
  }
}

export async function byId(ctx, id) {
  const row = await one(ctx.db,
    'SELECT *, (SELECT kind FROM digital_orders WHERE order_id=orders.id) AS digital_kind FROM orders WHERE id=?',
    safeId(id))
  requireThat(row, 404, 'not_found')
  return row
}
export async function detail(ctx, row) {
  const items = isBasket(row) ? await basketItems(ctx, row) : null
  return {
    order: {
      ...summary(ctx, row),
      ...paymentInfo(row),
      ...collectionHold(ctx, row),
      ...(row.collection_policy && { fee: row.net == null ? null : amount(BigInt(row.accepted) - BigInt(row.net), 18) }),
      ...(items ? { items, quantity: items.reduce((n, i) => n + i.quantity, 0) } : await orderOptions(ctx, row)),
      price: amount(row.price),
      discount: amount(row.discount),
      ...(row.discount || items ? await promotionDetails(ctx, row) : {}),
      treasury: row.treasury,
      tx: row.tx,
      paymentMode: row.payment_mode,
      block: row.block,
      blockHash: row.block_hash,
      swept: amount(row.swept, 18),
      reason: row.reason ?? row.sweep_issue,
      ticket: await conversation(ctx, row),
      ...(row.ticket && row.created + WEEK <= nowOf(ctx) && { ticketExpired: true }),
      remoteId: row.remote,
      cost: row.cost,
      currency: row.currency,
      canDeliver: canDeliver(row) && row.created + WEEK > nowOf(ctx),
      supplierId: row.supplier,
      dealerId: row.dealer,
    },
  }
}

export async function productInstructions(ctx, id) {
  const row = await one(
    ctx.db,
    `SELECT p.updated AS version,x.instructions,d.body FROM products p
     LEFT JOIN product_options x ON x.product=p.id LEFT JOIN digital_products d ON d.product=p.id WHERE p.id=?`,
    safeId(id),
  )
  requireThat(row, 404, 'not_found')
  return {
    version: row.version,
    ...(row.body && { content: await readPrivateText(ctx, id, row.body) }),
    instructions: row.instructions === null ? '' : await unseal(ctx, 'instructions:' + id, row.instructions),
  }
}

export async function dashboard(ctx) {
  const totals = await one(
    ctx.db,
    `SELECT CAST(sales AS TEXT) AS sales,CAST(unswept AS TEXT) AS us,dust,review,delivered,pending,tickets,
      (SELECT count(*) FROM orders WHERE origin='local' AND state='paid' AND verified IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM digital_orders WHERE order_id=orders.id)) AS manual,
      (SELECT count(*) FROM orders WHERE origin='local' AND state='paid' AND verified IS NOT NULL
       AND EXISTS (SELECT 1 FROM digital_api_jobs WHERE order_id=orders.id)) AS api
      FROM totals WHERE id=1`,
  )
  const shop = await getShop(ctx, true)
  return {
    ...marketSettings(ctx, shop),
    retailMinimum: amount(ctx.minRetail),
    deliveryApiReady: apiReady(ctx),
    rpcConfigured: rpcConfigured(ctx),
    shop,
    products: await listProducts(ctx, true),
    suppliers: await suppliers(ctx),
    dealers: await dealers(ctx),
    coupons: await coupons(ctx),
    stats: {
      unswept: amount(BigInt(totals.us) * 1000000000000n + BigInt(totals.dust), 18),
      sales: amount(totals.sales),
      delivered: totals.delivered,
      pending: totals.pending,
      manual: totals.manual,
      api: totals.api,
      review: totals.review,
      openTickets: totals.tickets,
    },
    orders: (await orders(ctx)).orders,
  }
}
