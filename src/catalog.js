import {
  all,
  amount,
  flag,
  id,
  integer,
  micro,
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
import { payoutAddress, validateRpcUrl } from './payment/index.js'
import { confirm, missingDatabase } from './auth.js'

export async function getShop(ctx, admin = false) {
  let row
  try {
    row = await one(ctx.db, 'SELECT * FROM shop WHERE id=1')
  } catch (err) {
    if (!missingDatabase(err)) throw err
  }
  if (!row) return null
  const { name, headline, notice, support, open, treasury } = row
  return {
    name,
    headline,
    notice,
    support,
    open: !!open,
    ...(admin ? { treasury, paymentMode: row.payment_mode } : {}),
  }
}

export async function opened(ctx) {
  const shop = await getShop(ctx, true)
  requireThat(shop?.open, 409, 'shop_paused')
  return shop
}

export async function listProducts(ctx, admin = false, productId = null) {
  const columns = admin ? '*' : 'id,name,category,description,price,stock,origin,stock_issue'
  const rows =
    productId === null
      ? await all(
          ctx.db,
          `SELECT ${columns} FROM products ${admin ? '' : 'WHERE active=1'} ORDER BY created DESC,id DESC LIMIT 200`,
        )
      : await all(ctx.db, `SELECT ${columns} FROM products WHERE id=? AND active=1`, safeId(productId))
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    description: p.description,
    price: amount(p.price),
    stock: !admin && p.stock_issue ? 0 : p.stock,
    maxQuantity: p.origin === 'local' ? 10 : 1,
    ...(admin
      ? {
          active: !!p.active,
          source: p.origin,
          updatedAt: p.updated,
          ...(p.migration_sku ? { migrationSku: p.migration_sku } : {}),
          ...(p.supplier
            ? {
                upstreamId: p.upstream,
                skuId: p.sku,
                stockCheckedAt: p.stock_checked ?? null,
                stockIssue: p.stock_issue ?? null,
              }
            : {}),
          supplierId: p.supplier,
          cost: p.cost,
          currency: p.currency,
          wholesale: p.wholesale === null ? null : amount(p.wholesale),
          held: p.held,
          sold: p.sold,
        }
      : {}),
  }))
}

export async function storefront(ctx, productId = null) {
  const shop = await getShop(ctx)
  return { shop, products: shop ? await listProducts(ctx, false, productId) : [] }
}

export function checkedAddress(value) {
  try {
    return payoutAddress(value)
  } catch {
    throw new Problem(400, 'invalid_address')
  }
}

export function rpcConfigured(ctx) {
  try {
    return !!validateRpcUrl(ctx.env.SHOP_RPC_URL)
  } catch {
    return false
  }
}

export async function saveShop(ctx, data) {
  const existing = await getShop(ctx, true)
  const now = nowOf(ctx)
  const mode = data.paymentMode ?? existing?.paymentMode ?? 'hosted'
  requireThat(['hosted', 'direct', 'delegated'].includes(mode))
  requireThat(mode !== 'delegated' || rpcConfigured(ctx), 409, 'rpc_required')
  const fields = [
    text(data.name, 48, 1),
    text(data.headline, 80),
    text(data.notice, 400),
    text(data.support, 160),
    flag(data.open, true),
  ]
  if (existing) {
    requireThat(
      !data.firstProduct && (data.treasury == null || checkedAddress(data.treasury) === existing.treasury),
      409,
      'conflict',
    )
    const result = await run(
      ctx.db,
      `UPDATE shop SET name=?,headline=?,notice=?,support=?,open=?,payment_mode=?,updated=?
      WHERE id=1 AND treasury=?`,
      ...fields,
      mode,
      now,
      existing.treasury,
    )
    requireThat(result.meta.changes, 409, 'conflict')
    return { ok: true }
  }
  const create = sql(
    ctx.db,
    `INSERT INTO shop(id,name,headline,notice,support,open,payment_mode,treasury,created,updated)
    VALUES(1,?,?,?,?,?,?,?,?,?)`,
    ...fields,
    mode,
    checkedAddress(data.treasury),
    now,
    now,
  )
  if (data.firstProduct != null) {
    requireThat(!data.firstProduct.id)
    return product(ctx, data.firstProduct, create)
  }
  await create.run()
  return { ok: true }
}

export async function changeTreasury(ctx, data) {
  await confirm(ctx, data.key)
  const result = await run(
    ctx.db,
    'UPDATE shop SET treasury=?,updated=? WHERE id=1',
    checkedAddress(data.treasury),
    nowOf(ctx),
  )
  requireThat(result.meta.changes, 409, 'conflict')
  return { ok: true }
}

export async function packedCode(ctx, product, code) {
  const clean = text(code, 500, 1)
  requireThat(!/[\r\n\t\u0080-\u009f\u2028-\u2029]/.test(clean))
  const fp = await tag(ctx, 'stock', clean)
  return [fp, await seal(ctx, 'stock:' + product + ':' + fp, clean)]
}

export async function deliveredCodes(ctx, owner, product, qty) {
  const rows = await all(
    ctx.db,
    `SELECT fingerprint,sealed FROM codes WHERE owner=? AND product=? AND state='sent' ORDER BY seq LIMIT 11`,
    owner,
    product,
  )
  requireThat(rows.length === qty, 503, 'unavailable')
  return Promise.all(rows.map((c) => unseal(ctx, 'stock:' + product + ':' + c.fingerprint, c.sealed)))
}

async function writeStock(ctx, product, codes, before, expected = null) {
  requireThat(Array.isArray(codes) && codes.length <= 25)
  const writes = await Promise.all(
    [...new Set(codes)].map(async (code) => {
      const [fp, encrypted] = await packedCode(ctx, product, code)
      if (expected !== null)
        return sql(
          ctx.db,
          `INSERT INTO codes(product,fingerprint,sealed)
      SELECT id,?,? FROM products WHERE id=? AND updated=? AND origin='local'
      ON CONFLICT(fingerprint) DO NOTHING`,
          fp,
          encrypted,
          product,
          expected,
        )
      return sql(
        ctx.db,
        `INSERT INTO codes(product,fingerprint,sealed) VALUES(?,?,?)
      ON CONFLICT(fingerprint) DO NOTHING`,
        product,
        fp,
        encrypted,
      )
    }),
  )
  const result = await ctx.db.batch([...before, ...writes])
  if (expected !== null) requireThat(result[0].results.length === 1, 409, 'conflict')
  const added = result.slice(before.length).filter((r) => r.meta.changes > 0).length
  return { ok: true, id: product, added }
}

export async function migrateStock(ctx, data) {
  const { sku, codes } = data
  requireThat(Object.keys(data).length === 6 && typeof sku === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(sku))
  requireThat(typeof data.category === 'string' && typeof data.description === 'string')
  requireThat(Array.isArray(codes) && codes.length > 0 && codes.length <= 25)
  const name = text(data.name, 80, 1)
  const category = text(data.category, 32)
  const description = text(data.description, 800)
  const price = micro(data.price)
  const current = await one(ctx.db, 'SELECT * FROM products WHERE migration_sku=?', sku)
  if (current) {
    requireThat(
      current.origin === 'local' &&
        current.name === name &&
        current.category === category &&
        current.description === description &&
        current.price === price,
      409,
      'conflict',
    )
    const guard = sql(
      ctx.db,
      `SELECT id FROM products WHERE id=? AND updated=? AND origin='local'`,
      current.id,
      current.updated,
    )
    return { ...(await writeStock(ctx, current.id, codes, [guard], current.updated)), created: false }
  }
  const pid = id('p_')
  const now = nowOf(ctx)
  const create = sql(
    ctx.db,
    `INSERT INTO products(id,name,category,description,price,migration_sku,active,origin,created,updated)
    VALUES(?,?,?,?,?,?,0,'local',?,?)`,
    pid,
    name,
    category,
    description,
    price,
    sku,
    now,
    now,
  )
  return { ...(await writeStock(ctx, pid, codes, [create])), created: true }
}

export async function replenish(ctx, { id: pid, codes }) {
  const p = await one(ctx.db, `SELECT id FROM products WHERE id=? AND origin='local'`, safeId(pid))
  requireThat(p && codes?.length)
  return writeStock(ctx, pid, codes, [])
}

export async function product(ctx, data, setup = null) {
  const fields = [
    text(data.name, 80, 1),
    text(data.category, 32),
    text(data.description, 800),
    micro(data.price),
    flag(data.active, true),
  ]
  const wholesale = data.wholesale == null || data.wholesale === '' ? null : micro(data.wholesale, 1)
  const now = nowOf(ctx)
  const codes = data.codes ?? []
  if (data.id != null) {
    const pid = safeId(data.id)
    const p = await one(ctx.db, `SELECT origin FROM products WHERE id=?`, pid)
    requireThat(p, 404, 'not_found')
    requireThat(p.origin === 'local' || (wholesale === null && !codes.length))
    const change = sql(
      ctx.db,
      `UPDATE products SET name=?,category=?,description=?,price=?,active=?,wholesale=?,updated=max(updated+1,?)
      WHERE id=?`,
      ...fields,
      wholesale,
      now,
      pid,
    )
    return writeStock(ctx, pid, codes, [change])
  }
  const pid = id('p_')
  const create = sql(
    ctx.db,
    `INSERT INTO products(id,name,category,description,price,active,wholesale,origin,created,updated)
    VALUES(?,?,?,?,?,?,?,'local',?,?)`,
    pid,
    ...fields,
    wholesale,
    now,
    now,
  )
  return writeStock(ctx, pid, codes, setup ? [setup, create] : [create])
}

export function couponCode(raw) {
  const s = text(raw, 24).toUpperCase()
  requireThat(/^[A-Z0-9_-]{3,24}$/.test(s), 400, 'invalid_coupon')
  return s
}
export async function coupon(ctx, { code, discount, limit, active }) {
  const result = await run(
    ctx.db,
    `INSERT INTO coupons(code,discount,cap,active) VALUES(?,?,?,?)
     ON CONFLICT(code) DO UPDATE SET discount=excluded.discount,cap=excluded.cap,active=excluded.active
     WHERE coupons.used<=excluded.cap`,
    couponCode(code),
    micro(discount, 1),
    integer(limit, 1, 999999),
    flag(active, true),
  )
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true }
}
export async function coupons(ctx) {
  return (await all(ctx.db, 'SELECT code,discount,cap,used,active FROM coupons ORDER BY code LIMIT 500')).map(
    (c) => ({ code: c.code, discount: amount(c.discount), limit: c.cap, used: c.used, active: !!c.active }),
  )
}
