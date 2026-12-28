import { basisPoints, isMemberCard } from './loyalty.js'
import {
  all,
  amount,
  flag,
  integer,
  MAX_PRICE,
  micro,
  nowOf,
  one,
  requireThat,
  safeId,
  sql,
  text,
  retailMinimum,
  retailPrice,
} from './basic.js'

const couponQuery = `SELECT c.code,c.discount,c.cap,c.used,c.active,r.bps,r.minimum,r.product,r.starts_at,r.ends_at
  FROM coupons c LEFT JOIN coupon_rules r ON r.code=c.code`

export function couponCode(raw) {
  const value = text(raw, 24).toUpperCase()
  requireThat(/^[A-Z0-9_-]{3,24}$/.test(value), 400, 'invalid_coupon')
  return value
}

const dateLimit = (value) => (value == null ? null : integer(value, 0, 253402300799999))

export async function coupon(ctx, data) {
  const code = couponCode(data.code)
  if (isMemberCard(code)) requireThat(await one(ctx.db, 'SELECT 1 FROM coupons WHERE code=?', code), 400, 'invalid_coupon')
  const product = data.productId == null ? null : safeId(data.productId)
  const starts = dateLimit(data.startsAt)
  const ends = dateLimit(data.endsAt)
  requireThat(starts === null || ends === null || starts < ends)
  const limit = integer(data.limit, 1, 999999)
  const minimum = micro(data.minimum ?? '0', 0, MAX_PRICE * 10)
  const bps = data.percent == null ? null : basisPoints(data.percent)
  requireThat(!bps || data.discount == null)
  const discount = bps ? 0 : micro(data.discount, 1)
  const active = flag(data.active, true)
  if (product) requireThat(await one(ctx.db, 'SELECT 1 FROM products WHERE id=?', product), 404, 'not_found')
  const [result] = await ctx.db.batch([
    sql(
      ctx.db,
      `INSERT INTO coupons(code,discount,cap,active) VALUES(?,?,?,?)
       ON CONFLICT(code) DO UPDATE SET discount=excluded.discount,cap=excluded.cap,active=excluded.active
       WHERE coupons.used<=excluded.cap`,
      code,
      discount,
      limit,
      active,
    ),
    sql(
      ctx.db,
      `INSERT INTO coupon_rules(code,product,bps,minimum,starts_at,ends_at)
       SELECT code,?,?,?,?,? FROM coupons WHERE code=? AND used<=?
       ON CONFLICT(code) DO UPDATE SET product=excluded.product,bps=excluded.bps,minimum=excluded.minimum,
         starts_at=excluded.starts_at,ends_at=excluded.ends_at`,
      product,
      bps,
      minimum,
      starts,
      ends,
      code,
      limit,
    ),
  ])
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true }
}

export async function coupons(ctx) {
  const rows = await all(ctx.db, couponQuery + " WHERE c.code>='-' ORDER BY c.code LIMIT 500")
  return rows.map((c) => ({
    code: c.code,
    ...(c.bps ? { percent: amount(c.bps, 2) } : { discount: amount(c.discount) }),
    limit: c.cap,
    used: c.used,
    active: !!c.active,
    ...(c.product && { productId: c.product }),
    ...(c.minimum && { minimum: amount(c.minimum) }),
    ...(c.starts_at != null && { startsAt: c.starts_at }),
    ...(c.ends_at != null && { endsAt: c.ends_at }),
  }))
}

export async function saveTiers(ctx, { productId, tiers }) {
  const product = safeId(productId)
  requireThat(Array.isArray(tiers) && tiers.length <= 9)
  const current = await one(
    ctx.db,
    `SELECT p.price,coalesce(x.quantity_limit,10) AS max_quantity FROM products p
     LEFT JOIN product_options x ON x.product=p.id WHERE p.id=? AND p.origin='local'
     AND NOT EXISTS(SELECT 1 FROM manual_products m WHERE m.product=p.id)`,
    product,
  )
  requireThat(current, 404, 'not_found')
  let last = { price: current.price, quantity: 1 }
  const statements = [
    sql(ctx.db, 'UPDATE products SET updated=max(updated+1,?) WHERE id=?', nowOf(ctx), product),
    sql(ctx.db, 'UPDATE product_tiers SET active=0 WHERE product=? AND active=1', product),
  ]
  for (const entry of tiers) {
    const quantity = integer(entry?.quantity, 2, current.max_quantity)
    const price = micro(entry.price, 1)
    requireThat(quantity > last.quantity && price < last.price && quantity * price >= retailMinimum(ctx))
    statements.push(
      sql(
        ctx.db,
        `INSERT INTO product_tiers(product,quantity,price,active) VALUES(?,?,?,1)
         ON CONFLICT(product,quantity) DO UPDATE SET price=excluded.price,active=1`,
        product,
        quantity,
        price,
      ),
    )
    last = { quantity, price }
  }
  await ctx.db.batch(statements)
  return { ok: true }
}

export async function withTiers(ctx, products) {
  const eligible = products.filter((p) => p.maxQuantity > 1)
  if (!eligible.length) return products
  const single = eligible.length === 1
  const rows = await all(
    ctx.db,
    `SELECT product,quantity,price FROM product_tiers WHERE active=1${single ? ' AND product=?' : ''}
     ORDER BY product,quantity`,
    ...(single ? [eligible[0].id] : []),
  )
  const byProduct = new Map(eligible.map((p) => [p.id, { base: retailPrice(ctx, p.price), max: p.maxQuantity, tiers: [] }]))
  for (const { product, quantity, price } of rows) {
    const item = byProduct.get(product)
    if (item && quantity <= item.max && price < item.base) item.tiers.push({ quantity, price: amount(price) })
  }
  return products.map((p) => {
    const tiers = byProduct.get(p.id)?.tiers
    return tiers?.length ? { ...p, tiers } : p
  })
}

export async function quotePromotion(ctx, sku, qty, coupon) {
  integer(qty, 1, sku.origin === 'local' && sku.prompt == null ? sku.quantity_limit ?? 10 : 1)
  const tier = qty > 1 && await one(
    ctx.db,
    `SELECT price FROM product_tiers WHERE product=? AND active=1 AND quantity<=? AND price<?
     ORDER BY quantity DESC LIMIT 1`,
    sku.id,
    qty,
    sku.price,
  )
  const unitPrice = tier?.price ?? sku.price
  const subtotal = unitPrice * qty
  const tierDiscount = (sku.price - unitPrice) * qty
  return quoteSubtotal(ctx, sku.id, subtotal, tierDiscount, unitPrice, coupon, sku.origin)
}

export async function quoteSubtotal(ctx, product, subtotal, tierDiscount, unitPrice, coupon, origin = 'local') {
  let couponDiscount = 0
  if (coupon) {
    const c = coupon.startsWith('!')
      ? origin === 'local' && await one(ctx.db, 'SELECT bps FROM loyalty_rates WHERE code=? AND bps IS NOT NULL', coupon)
      : await one(ctx.db, couponQuery + ' WHERE c.code=? AND c.active=1 AND c.used<c.cap', couponCode(coupon))
    const now = nowOf(ctx)
    requireThat(
      c && (!c.product || c.product === product) && subtotal >= (c.minimum ?? 0) &&
        (c.starts_at == null || now >= c.starts_at) && (c.ends_at == null || now < c.ends_at),
      409,
      'invalid_coupon',
    )
    couponDiscount = c.bps ? Number((BigInt(subtotal) * BigInt(c.bps)) / 10000n) : c.discount
    requireThat(couponDiscount > 0, 409, 'invalid_coupon')
  }
  const due = subtotal - couponDiscount
  requireThat(due >= retailMinimum(ctx), 409, 'invalid_coupon')
  return { amount: due, discount: tierDiscount + couponDiscount, tierDiscount, couponDiscount, unitPrice }
}

export async function promotionDetails(ctx, row) {
  const saved = row.discount && await one(
    ctx.db,
    'SELECT tier_discount,coupon_discount FROM order_promotions WHERE order_id=?',
    row.id,
  )
  const tier = saved?.tier_discount ?? 0
  return {
    unitPrice: amount(row.price - tier / row.qty),
    tierDiscount: amount(tier),
    couponDiscount: amount(saved?.coupon_discount ?? row.discount),
  }
}
