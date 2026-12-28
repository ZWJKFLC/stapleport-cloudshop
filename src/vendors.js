import {
  all,
  amount,
  flag,
  id,
  integer,
  micro,
  retailPrice,
  nowOf,
  one,
  Problem,
  requireThat,
  run,
  safeId,
  seal,
  sql,
  tag,
  text,
  unseal,
} from './basic.js'
import * as dujiao from './supply/index.js'
import { units } from './supply/values.js'
import * as native from './peer-client.js'
import { peerCredentials } from './peer.js'

const options = (ctx) => ({ fetch: ctx.vendorFetch })
const toKeys = (p) => ({ productId: p.upstream, skuId: p.sku })
const stockInterval = 15 * 60000
const snapshot = (ctx, s, v) =>
  run(
    ctx.db,
    'UPDATE suppliers SET balance=?,currency=?,updated=? WHERE id=? AND generation=?',
    v.balance,
    v.currency,
    nowOf(ctx),
    s.id,
    s.generation,
  )
const unavailable = () => new Problem(502, 'supplier_unavailable')

async function get(ctx, supplierId) {
  const row = await one(ctx.db, 'SELECT * FROM suppliers WHERE id=?', safeId(supplierId))
  requireThat(row, 404, 'not_found')
  const credentials = JSON.parse(
    await unseal(ctx, 'supplier:' + row.id + ':' + row.origin + ':' + row.kind, row.credentials),
  )
  return { ...row, ...credentials }
}

async function list(ctx, s, page) {
  try {
    return s.kind === 'peer'
      ? await native.catalogue(ctx, s, page)
      : await dujiao.catalogue(s, { ...options(ctx), page })
  } catch {
    throw unavailable()
  }
}
async function quote(ctx, s, keys) {
  try {
    return s.kind === 'peer' ? await native.quote(ctx, s, keys) : await dujiao.quote(s, keys, options(ctx))
  } catch {
    throw unavailable()
  }
}

export async function connect(ctx, { name, kind, origin, key, secret }) {
  requireThat(kind === 'dujiao' || kind === 'peer')
  const display = text(name, 48, 1)
  requireThat(
    typeof key === 'string' &&
      /^[!-~]{1,256}$/.test(key) &&
      typeof secret === 'string' &&
      /^[!-~]{1,512}$/.test(secret) &&
      !/^(?:shop_|admin_)[0-9a-f]{64}$/.test(secret),
    400,
    'invalid_supplier_key',
  )
  if (kind === 'peer') requireThat(peerCredentials(key, secret), 400, 'invalid_supplier_key')
  let url
  try {
    url = dujiao.supplierOrigin(origin)
  } catch {
    throw new Problem(400, 'invalid_supplier_origin')
  }
  requireThat(url !== ctx.origin, 400, 'invalid_supplier_origin')
  const remote = await list(ctx, { kind, origin: url, key, secret }, 1)
  const sid = id('s_')
  const encrypted = await seal(
    ctx,
    'supplier:' + sid + ':' + url + ':' + kind,
    JSON.stringify({ key, secret }),
  )
  const fingerprint = await tag(ctx, 'supplier:' + kind + ':' + url, key)
  await run(
    ctx.db,
    `INSERT INTO suppliers(id,name,kind,origin,credentials,tag,currency,balance,updated)
    VALUES(?,?,?,?,?,?,?,?,?)`,
    sid,
    display,
    kind,
    url,
    encrypted,
    fingerprint,
    remote.currency,
    remote.balance,
    nowOf(ctx),
  )
  return { ok: true, id: sid }
}

export async function suppliers(ctx) {
  return all(ctx.db, `SELECT id,name,kind,origin,currency,balance FROM suppliers ORDER BY name LIMIT 50`)
}

export async function catalogue(ctx, sid, page) {
  const s = await get(ctx, sid)
  const data = await list(ctx, s, integer(page, 1, 100000))
  await snapshot(ctx, s, data)
  return data
}

async function reservations(ctx, s, keys) {
  const rows = await all(
    ctx.db,
    `SELECT upstream,sku,cost,currency FROM orders WHERE supplier=?
    AND (state IN ('creating','pending','partial','confirming','paid','procuring')
      OR (state='review' AND verified IS NULL)) LIMIT 201`,
    s.id,
  )
  requireThat(rows.length <= 200, 409, 'supplier_unavailable')
  return {
    count: rows.filter((r) => r.upstream === keys.productId && r.sku === keys.skuId).length,
    budget: rows.reduce((n, r) => n + units(r.cost), 0n),
    currencies: new Set(rows.map((r) => r.currency)),
  }
}

function inventory(remote, held, p) {
  const available = remote.stock === null ? null : remote.stock - held.count
  const stock = available === null ? null : Math.max(0, available)
  const deficit = available === null ? 0 : Math.max(0, -available)
  let issue = null
  if (p && (remote.currency !== p.currency || units(remote.price) !== units(p.cost))) issue = 'price_changed'
  else if (
    remote.balance === null ||
    held.currencies.size > 1 ||
    (held.currencies.size && !held.currencies.has(remote.currency))
  )
    issue = 'supplier_unavailable'
  else if (units(remote.balance) < units(remote.price) + held.budget) issue = 'insufficient_balance'
  return { stock, deficit, issue }
}

export async function loadItem(ctx, sid, data) {
  const price = retailPrice(ctx, data.price)
  const keys = { productId: safeId(data.productId), skuId: safeId(data.skuId) }
  const { productId, skuId } = keys
  const s = await get(ctx, sid)
  const row = await one(
    ctx.db,
    'SELECT * FROM products WHERE supplier=? AND upstream=? AND sku=?',
    s.id,
    productId,
    skuId,
  )
  if (Object.hasOwn(data, 'existingId')) {
    requireThat(
      row ? data.existingId === row.id && data.expectedUpdated === row.updated : data.existingId === null,
      409,
      'conflict',
    )
  }
  const remote = await quote(ctx, s, keys)
  requireThat(remote.currency === data.currency && remote.price === data.expectedCost, 409, 'price_changed')
  const held = await reservations(ctx, s, keys)
  const { stock, deficit, issue } = inventory(remote, held)
  const pid = row?.id ?? id('p_')
  const now = Math.max(nowOf(ctx), (row?.updated ?? 0) + 1)
  const update = sql(
    ctx.db,
    `INSERT INTO products(id,name,category,description,price,active,origin,supplier,upstream,
    sku,cost,currency,stock,held,stock_deficit,stock_checked,stock_issue,stock_due,created,updated)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM suppliers WHERE id=? AND generation=?)
    ON CONFLICT(id) DO UPDATE SET category=excluded.category,description=excluded.description,
      price=excluded.price,active=excluded.active,cost=excluded.cost,currency=excluded.currency,
      stock=excluded.stock,stock_deficit=excluded.stock_deficit,stock_checked=excluded.stock_checked,
      stock_issue=excluded.stock_issue,stock_due=excluded.stock_due,stock_attempts=0,stock_version=stock_version+1,
      updated=excluded.updated WHERE products.updated=?`,
    pid,
    text(row?.name ?? remote.name, 80, 1),
    text(data.category ?? row?.category, 32),
    text(data.description ?? row?.description, 800),
    price,
    flag(data.active, row?.active ?? true),
    s.kind,
    s.id,
    productId,
    skuId,
    remote.price,
    remote.currency,
    stock,
    held.count,
    deficit,
    now,
    issue,
    now + stockInterval,
    now,
    now,
    s.id,
    s.generation,
    row?.updated ?? 0,
  )
  const commit = sql(
    ctx.db,
    `UPDATE suppliers SET balance=?,currency=?,updated=?,generation=generation+1
    WHERE id=? AND generation=? AND changes()=1`,
    remote.balance,
    remote.currency,
    now,
    s.id,
    s.generation,
  )
  const saved = await ctx.db.batch([update, commit])
  requireThat(
    saved.every((r) => r.meta.changes > 0),
    409,
    'conflict',
  )
  return { ok: true, id: pid }
}

async function refreshStock(ctx, p) {
  const s = await get(ctx, p.supplier)
  const keys = toKeys(p)
  let remote, available
  try {
    requireThat(s.kind === p.origin, 409, 'supplier_unavailable')
    remote = await quote(ctx, s, keys)
    available = inventory(remote, await reservations(ctx, s, keys), p)
  } catch (error) {
    if (error.code !== 'supplier_unavailable') throw error
  }
  const now = nowOf(ctx)
  const issue = available ? available.issue : 'supplier_unavailable'
  const attempts = issue === 'supplier_unavailable' ? Math.min(4, p.stock_attempts + 1) : 0
  const due = now + stockInterval * 2 ** attempts
  const update = sql(
    ctx.db,
    `UPDATE products SET stock_checked=?,stock_issue=?,stock_attempts=?,stock_due=?
      ${available ? ',stock=?,stock_deficit=?' : ''}
    WHERE id=? AND stock_version=? AND EXISTS(SELECT 1 FROM suppliers WHERE id=? AND generation=?)
    RETURNING stock`,
    now,
    issue,
    attempts,
    due,
    ...(available ? [available.stock, available.deficit] : []),
    p.id,
    p.stock_version,
    s.id,
    s.generation,
  )
  const commit = sql(
    ctx.db,
    `UPDATE suppliers SET generation=generation+1 ${remote ? ',balance=?,currency=?,updated=?' : ''}
    WHERE id=? AND generation=? AND EXISTS(SELECT 1 FROM products WHERE id=? AND stock_version=?)`,
    ...(remote ? [remote.balance, remote.currency, now] : []),
    s.id,
    s.generation,
    p.id,
    p.stock_version,
  )
  const [product, supplier] = await ctx.db.batch([update, commit])
  if (!product.meta.changes || !supplier.meta.changes) return null
  return { ok: true, id: p.id, stock: product.results[0].stock, stockCheckedAt: now, stockIssue: issue }
}

export async function syncStock(ctx, productId) {
  const p = await one(
    ctx.db,
    `UPDATE products SET stock_version=stock_version+1,stock_due=?
    WHERE id=? AND origin<>'local' RETURNING *`,
    nowOf(ctx) + stockInterval,
    safeId(productId),
  )
  requireThat(p, 404, 'not_found')
  const result = await refreshStock(ctx, p)
  requireThat(result, 409, 'conflict')
  return result
}

export async function nextStock(ctx) {
  const now = nowOf(ctx)
  const p = await one(
    ctx.db,
    `UPDATE products SET stock_version=stock_version+1,stock_due=?
    WHERE id=(SELECT id FROM products WHERE active=1 AND origin<>'local' AND stock_due<=?
      AND EXISTS(SELECT 1 FROM shop WHERE id=1 AND open=1)
      ORDER BY stock_due,id LIMIT 1) RETURNING *`,
    now + stockInterval,
    now,
  )
  if (!p) return false
  await refreshStock(ctx, p)
  return true
}

export async function preflight(ctx, p) {
  const s = await get(ctx, p.supplier)
  const keys = toKeys(p)
  const sku = await quote(ctx, s, keys)
  requireThat(s.kind === p.origin, 409, 'supplier_unavailable')
  const held = await reservations(ctx, s, keys)
  const { issue, stock } = inventory(sku, held, p)
  requireThat(!issue || issue === 'insufficient_balance', 409, 'supplier_unavailable')
  requireThat(stock === null || stock > 0, 409, 'out_of_stock')
  requireThat(!issue, 409, 'supplier_unavailable')
  return s.generation
}

export async function procure(ctx, order, action) {
  const s = await get(ctx, order.supplier)
  const input = {
    ...toKeys(order),
    orderId: order.id,
    cost: order.cost,
    currency: order.currency,
    ...(order.remote ? { remoteId: order.remote } : {}),
  }
  requireThat(s.kind === order.origin && (action === 'lookup' || action === 'purchase'))
  if (s.kind === 'peer') return native.procure(ctx, s, input, action)
  return dujiao[action](s, input, options(ctx))
}

export function reference(value) {
  requireThat(typeof value === 'string' && /^[a-f0-9]{32}$/.test(value))
  return value
}

async function saveTopup(ctx, row, info) {
  const received = units(info.received)
  const net = info.net === null ? null : units(info.net).toString()
  const { state } = info
  if (['creating', 'pending', 'expired'].includes(state))
    requireThat(received === 0n, 502, 'supplier_unavailable')
  if (state === 'partial')
    requireThat(received > 0n && received < units(info.amount), 502, 'supplier_unavailable')
  requireThat(net === null || state === 'delivered', 502, 'supplier_unavailable')
  const raw = received.toString()
  const filter = `id=?
    AND (remote IS NULL OR remote=?) AND (address IS NULL OR (address=? AND expires=?))
    AND (length(received),received)<=(length(?),?) AND (net IS NULL OR net=?)
    AND (state IS NULL OR state=? OR state='creating'
      OR (state='pending' AND ?<>'creating')
      OR (state IN ('partial','confirming') AND (? IN ('delivered','expired','review')
        OR (? IN ('partial','confirming') AND (received<>? OR (state IS ? AND received=?)))))
      OR (state='review' AND ? IN ('delivered','expired')))`
  const values = [
    row.id,
    info.id,
    info.address,
    info.expiresAt,
    raw,
    raw,
    net,
    state,
    state,
    state,
    state,
    raw,
    row.state,
    row.received,
    state,
  ]
  const update = sql(
    ctx.db,
    `UPDATE topups SET remote=?,address=?,expires=?,state=?,received=?,net=? WHERE ${filter}
      AND (remote,address,expires,state,received,net) IS NOT (?,?,?,?,?,?)`,
    info.id,
    info.address,
    info.expiresAt,
    state,
    raw,
    net,
    ...values,
    info.id,
    info.address,
    info.expiresAt,
    state,
    raw,
    net,
  )
  let out
  if (state === 'delivered' && row.state !== 'delivered') {
    const wake = sql(
      ctx.db,
      `UPDATE products SET stock_due=min(stock_due,?),stock_version=stock_version+1
      WHERE supplier=? AND stock_issue='insufficient_balance'
      AND EXISTS(SELECT 1 FROM topups WHERE state IS NOT 'delivered' AND ${filter})`,
      nowOf(ctx),
      row.supplier,
      ...values,
    )
    out = (await ctx.db.batch([wake, update]))[1]
  } else out = await update.run()
  if (out.meta.changes) return info
  const current = await one(ctx.db, 'SELECT * FROM topups WHERE id=?', row.id)
  requireThat(
    current?.remote === info.id &&
      (!info.address || (current.address === info.address && current.expires === info.expiresAt)) &&
      (!['delivered', 'expired'].includes(state) || current.state === state) &&
      (!net || !current.net || current.net === net),
    409,
    'conflict',
  )
  return {
    id: current.remote,
    address: current.address,
    expiresAt: current.expires,
    state: current.state,
    amount: amount(current.amount),
    received: amount(current.received, 18),
    net: current.net === null ? null : amount(current.net, 18),
  }
}

export async function topup(ctx, sid, ref, input) {
  const s = await get(ctx, sid)
  requireThat(s.kind === 'peer')
  reference(ref)
  const creating = input != null
  if (creating) {
    await run(
      ctx.db,
      `INSERT INTO topups(id,supplier,reference,amount,created) VALUES(?,?,?,?,?)
      ON CONFLICT(supplier,reference) DO NOTHING`,
      id('t_'),
      s.id,
      ref,
      micro(input.amount),
      nowOf(ctx),
    )
  }
  const row = await one(ctx.db, 'SELECT * FROM topups WHERE supplier=? AND reference=?', s.id, ref)
  requireThat(row, 404, 'not_found')
  requireThat(!creating || row.amount === micro(input.amount), 409, 'conflict')
  let info
  try {
    info = await native.topup(ctx, s, row, creating)
  } catch {
    throw unavailable()
  }
  info = await saveTopup(ctx, row, info)
  if (info.state === 'delivered') {
    try {
      await snapshot(ctx, s, await list(ctx, s, 1))
    } catch {}
  }
  return { ok: true, ...info }
}
