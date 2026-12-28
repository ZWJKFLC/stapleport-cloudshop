import { amount, integer, retailPrice, nowOf, one, requireThat, safeId, sql } from './basic.js'

export const saleFields = 's.price AS sale_price,s.starts AS sale_starts,s.ends AS sale_ends'
export const saleJoin = "LEFT JOIN product_sales s ON s.product=p.id AND s.active=1 AND p.origin='local' AND s.price<p.price"

export function salePrice(p, time) {
  return p.sale_price != null && p.sale_starts <= time && time < p.sale_ends ? p.sale_price : p.price
}

export function pricing(p, admin, time) {
  const price = amount(p.price)
  if (p.sale_price == null) return { price }
  if (admin) return { price, sale: { price: amount(p.sale_price), startsAt: p.sale_starts, endsAt: p.sale_ends } }
  const current = salePrice(p, time)
  return current === p.price ? { price } :
    { price: amount(current), sale: { regularPrice: price, endsAt: p.sale_ends } }
}

export async function saveSale(ctx, data) {
  const product = safeId(data.productId)
  const version = integer(data.version, 0, Number.MAX_SAFE_INTEGER - 1)
  const now = nowOf(ctx)
  const sale = data.sale
  const remove = sale === null
  requireThat(remove || (typeof sale === 'object' && !Array.isArray(sale)))
  const current = await one(ctx.db, "SELECT updated,price FROM products WHERE id=? AND origin='local'", product)
  requireThat(current, 404, 'not_found')
  requireThat(current.updated === version, 409, 'conflict')
  let change
  if (remove) {
    change = sql(ctx.db, 'UPDATE product_sales SET active=0 WHERE product=? AND active=1 AND changes()=1', product)
  } else {
    const price = retailPrice(ctx, sale.price)
    const starts = integer(sale.startsAt, 0, 253402300799998)
    const ends = integer(sale.endsAt, Math.max(starts, now) + 1, 253402300799999)
    requireThat(price < current.price)
    change = sql(ctx.db, `INSERT INTO product_sales(product,price,starts,ends,active)
       SELECT ?,?,?,?,1 WHERE changes()=1 ON CONFLICT(product) DO UPDATE SET price=excluded.price,
       starts=excluded.starts,ends=excluded.ends,active=1`, product, price, starts, ends)
  }
  const [result] = await ctx.db.batch([
    sql(ctx.db, "UPDATE products SET updated=max(updated+1,?) WHERE id=? AND updated=? AND origin='local'",
      now, product, version),
    change,
  ])
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true }
}
