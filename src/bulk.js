import { integer, retailPrice, nowOf, requireThat, safeId, sql, text } from './basic.js'
import { stockDisplayMode } from './retail.js'
import { apiReady, apiTarget } from './digital-api.js'

const operations = {
  publish: { condition: "p.active=0 AND (p.stock IS NULL OR p.stock>0) AND p.stock_issue IS NULL", change: 'active=1' },
  unpublish: { condition: 'p.active=1', change: 'active=0' },
  category: { condition: '1', change: 'category=?' },
  price: { condition: "p.origin='local'", change: 'price=next_price' },
  stockDisplay: { condition: '1' },
}

function stockOptions(db, mode, rows, count) {
  return sql(db, `INSERT INTO product_options(product,quantity_limit,stock_display,seo_title,seo_description)
    SELECT p.id,CASE WHEN p.origin='local' AND m.product IS NULL THEN 10 ELSE 1 END,?,'',''
    FROM json_each(?) j CROSS JOIN products p LEFT JOIN manual_products m ON m.product=p.id
    WHERE p.id=json_extract(j.value,'$[0]') AND changes()=?
    ON CONFLICT(product) DO UPDATE SET stock_display=excluded.stock_display
    RETURNING product`, stockDisplayMode(mode), rows, count)
}

export async function bulkProducts(ctx, data) {
  const { action, items } = data
  requireThat(typeof action === 'string' && Object.hasOwn(operations, action))
  requireThat(Object.keys(data).every((key) => ['items', 'action'].includes(key) ||
    (key === action && ['category', 'stockDisplay'].includes(key))))
  requireThat(Array.isArray(items) && items.length > 0 && items.length <= 50)
  const plan = items.map((item) => {
    const id = safeId(item?.id)
    requireThat(/^p_[0-9a-f]{32}$/.test(id))
    requireThat(Object.keys(item).every((key) => key === 'id' || key === 'version' || (key === 'price' && key === action)))
    const version = integer(item.version, 0, Number.MAX_SAFE_INTEGER - 1)
    return [id, version, action === 'price' ? retailPrice(ctx, item.price) : null]
  })
  requireThat(new Set(plan.map(([id]) => id)).size === items.length)
  const args = []
  if (action === 'category') {
    requireThat(typeof data.category === 'string')
    const category = text(data.category, 32)
    requireThat(!/[\r\n\t\u2028\u2029]/.test(category))
    args.push(category)
  }
  const { change, condition } = operations[action]
  const rows = JSON.stringify(plan)
  const publishing = action === 'publish'
  const allowed = publishing
    ? " AND NOT EXISTS(SELECT 1 FROM digital_products d WHERE d.product=p.id AND d.kind='api' AND d.api_target IS NOT ?)"
    : ''
  const update = sql(
    ctx.db,
    `WITH edits AS MATERIALIZED (
      SELECT p.id AS pid,json_extract(j.value,'$[2]') AS next_price
      FROM json_each(?) j CROSS JOIN products p
      WHERE p.id=json_extract(j.value,'$[0]') AND p.updated=json_extract(j.value,'$[1]') AND ${condition}${allowed}
    )
    UPDATE products SET ${change ? change + ',' : ''}updated=max(products.updated+1,?)
    FROM edits WHERE products.id=edits.pid AND (SELECT count(*) FROM edits)=?
    RETURNING id`,
    rows, ...(publishing ? [apiReady(ctx) ? await apiTarget(ctx) : null] : []), ...args, nowOf(ctx), plan.length,
  )
  const changed = action === 'stockDisplay'
    ? (await ctx.db.batch([update, stockOptions(ctx.db, data.stockDisplay, rows, plan.length)]))[1]
    : await update.all()
  requireThat(changed.results.length === plan.length, 409, 'conflict')
  return { ok: true, updated: changed.results.length }
}
