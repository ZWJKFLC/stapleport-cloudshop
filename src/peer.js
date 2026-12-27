import {
  all,
  amount,
  flag,
  id,
  integer,
  micro,
  nowOf,
  one,
  requireThat,
  run,
  safeId,
  seal,
  sql,
  same,
  tag,
  text,
} from './basic.js'
import { deliveredCodes, opened } from './catalog.js'

export async function createDealer(ctx, data) {
  requireThat(data.kind === undefined || data.kind === 'peer' || data.kind === 'dujiao')
  const key = id('d_')
  if (data.kind === 'dujiao') {
    const apiKey = id('dj_')
    const secret = 'djs_' + id() + id()
    await ctx.db.batch([
      sql(ctx.db, "INSERT INTO dealers(id,name,tag,created) VALUES(?,?,'dujiao',?)",
        key, text(data.name, 48, 1), nowOf(ctx)),
      sql(ctx.db, 'INSERT INTO dujiao_dealers(dealer,key_tag,sealed) VALUES(?,?,?)',
        key, await tag(ctx, 'dujiao:key', apiKey), await seal(ctx, 'dujiao:' + key, secret)),
    ])
    return { ok: true, id: key, kind: 'dujiao', key: apiKey, secret }
  }
  const secret = 'dealer_' + id() + id()
  await run(
    ctx.db,
    'INSERT INTO dealers(id,name,tag,created) VALUES(?,?,?,?)',
    key,
    text(data.name, 48, 1),
    await tag(ctx, 'dealer:' + key, secret),
    nowOf(ctx),
  )
  return { ok: true, id: key, key, secret }
}
export async function dealers(ctx) {
  const rows = await all(ctx.db, `SELECT id,name,active,balance,tag='dujiao' AS dujiao
    FROM dealers ORDER BY created DESC LIMIT 200`)
  return rows.map(({ dujiao, ...d }) => ({
    ...d, active: !!d.active, balance: amount(d.balance), ...(dujiao && { kind: 'dujiao' }),
  }))
}
export async function dealerStatus(ctx, key, data) {
  const out = await run(ctx.db, `UPDATE dealers SET active=? WHERE id=?`, flag(data.active), safeId(key))
  requireThat(out.meta.changes, 404, 'not_found')
  return { ok: true }
}
export async function dealerDeposit(ctx, key, data, deposit) {
  requireThat(data.action === 'topup' || data.action === 'status')
  const dealer = await one(ctx.db, "SELECT id,name,active FROM dealers WHERE id=? AND tag='dujiao'", safeId(key))
  requireThat(dealer, 404, 'not_found')
  requireThat(dealer.active || data.action === 'status', 409, 'conflict')
  return { ok: true, ...await deposit(ctx, dealer, data) }
}
export function peerCredentials(key, secret) {
  return /^d_[a-f0-9]{32}$/.test(key) && /^dealer_[a-f0-9]{64}$/.test(secret)
}
async function authorize(ctx, request) {
  const key = request.headers.get('X-Dealer-Key')
  const secret = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1]
  requireThat(peerCredentials(key, secret), 403, 'forbidden')
  const dealer = await one(ctx.db, 'SELECT * FROM dealers WHERE id=?', key)
  requireThat(dealer?.active && same(dealer.tag, await tag(ctx, 'dealer:' + key, secret)), 403, 'forbidden')
  return dealer
}
const where = `origin='local' AND active=1 AND wholesale IS NOT NULL`
function offer(row) {
  return {
    productId: row.id,
    skuId: row.id,
    name: row.name,
    price: amount(row.wholesale),
    stock: row.stock,
    currency: 'USDT',
  }
}
async function catalogue(ctx, dealer, { page }) {
  await opened(ctx)
  const offset = (integer(page, 1, 100000) - 1) * 20
  const rows = await all(
    ctx.db,
    `SELECT * FROM products WHERE ${where} ORDER BY created DESC,id LIMIT 21 OFFSET ?`,
    offset,
  )
  return {
    currency: 'USDT',
    balance: amount(dealer.balance),
    items: rows.slice(0, 20).map(offer),
    page,
    hasMore: rows.length > 20,
  }
}
async function quote(ctx, dealer, { productId, skuId }) {
  await opened(ctx)
  requireThat(productId === skuId)
  const p = await one(ctx.db, `SELECT * FROM products WHERE id=? AND ${where}`, safeId(productId))
  requireThat(p, 404, 'not_found')
  return { ...offer(p), balance: amount(dealer.balance) }
}

async function fulfil(ctx, dealer, { action, orderId, productId, skuId, cost, currency }) {
  requireThat(productId === skuId && currency === 'USDT')
  const price = micro(cost, 1)
  const pid = safeId(productId)
  const reference = safeId(orderId)
  if (action === 'purchase') {
    await run(
      ctx.db,
      `INSERT INTO wholesale_orders(id,dealer,reference,product,cost,created)
      VALUES(?,?,?,?,?,?) ON CONFLICT(dealer,reference) DO NOTHING`,
      id('b_'),
      dealer.id,
      reference,
      pid,
      price,
      nowOf(ctx),
    )
  }
  const row = await one(
    ctx.db,
    'SELECT * FROM wholesale_orders WHERE dealer=? AND reference=?',
    dealer.id,
    reference,
  )
  requireThat(row, 404, 'not_found')
  requireThat(row.product === pid && row.cost === price, 409, 'conflict')
  const [code] = await deliveredCodes(ctx, row.id, row.product, 1)
  return {
    remoteId: row.id,
    state: 'delivered',
    orderId: row.reference,
    productId: pid,
    skuId: pid,
    cost: amount(price),
    currency: 'USDT',
    code,
  }
}

export async function peer(ctx, req, data, deposit) {
  const dealer = await authorize(ctx, req)
  switch (data.action) {
    case 'catalogue':
      return catalogue(ctx, dealer, data)
    case 'quote':
      return quote(ctx, dealer, data)
    case 'purchase':
    case 'lookup':
      return fulfil(ctx, dealer, data)
    case 'topup':
    case 'status':
      return deposit(ctx, dealer, data)
    default:
      requireThat(false)
  }
}
