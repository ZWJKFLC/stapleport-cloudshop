import { manualFields } from './manual-fields.js'
import { deliveryMode, digitalSettings } from './digital-products.js'
import { apiReady, apiTarget } from './digital-api.js'
import { saleFields, saleJoin, pricing } from './sale.js'
import { all, amount, integer, nowOf, one, requireThat, safeId, seal, sql, text } from './basic.js'
import { mediaFields } from './media.js'
import { ready } from './auth.js'
import { withTiers } from './promotions.js'

const joins = `FROM products p
  LEFT JOIN product_options x ON x.product=p.id
  LEFT JOIN manual_products m ON m.product=p.id
  LEFT JOIN digital_products d ON d.product=p.id
  ${saleJoin}`

export function productRow(ctx, pid, active = false) {
  return one(
    ctx.db,
    `SELECT p.*,x.group_name,x.variant,x.position,x.quantity_limit,x.stock_display,
      x.seo_title,x.seo_description,m.prompt,m.fields,d.kind AS digital_kind,d.file_id,
      d.body AS digital_body,d.api_sku,d.api_target,${saleFields} ${joins}
      WHERE p.id=?${active ? ' AND p.active=1' : ''}`,
    safeId(pid),
  )
}

export function limitFor(row) {
  return row.origin === 'local' && row.prompt == null ? row.quantity_limit ?? 10 : 1
}

export function stockDisplayMode(value) {
  requireThat(['exact', 'status', 'range', 'hidden'].includes(value))
  return value
}

function stockFields(p, admin) {
  const mode = p.stock_display ?? 'exact'
  const fields = { stock: p.stock }
  if (mode !== 'exact') fields.stockDisplay = mode
  if (admin) return fields
  if (p.stock_issue != null || p.stock === 0 || p.api_unavailable) fields.stock = 0
  else if (mode !== 'exact') {
    fields.stock = null
    if (mode === 'range' && p.stock > 0)
      fields.stockBand = p.stock <= 5 ? 'low' : p.stock <= 20 ? 'medium' : 'high'
  }
  return fields
}

function display(ctx, p, admin, time) {
  const item = {
    id: p.id,
    name: p.name,
    category: p.category,
    description: p.description,
    ...pricing(p, admin, time),
    ...stockFields(p, admin),
    maxQuantity: limitFor(p),
    version: p.updated,
    ...mediaFields(ctx, p),
    ...(p.origin === 'local' && p.prompt == null && { basket: true }),
    ...(p.digital_kind && { fulfillment: p.digital_kind }),
    ...(p.digital_kind === 'api' && p.prompt && { prompt: p.prompt }),
    ...(!p.digital_kind && p.prompt != null && { fulfillment: 'manual', prompt: p.prompt }),
    ...(p.translation && { english: JSON.parse(p.translation) }),
    ...(p.fields && { fields: JSON.parse(p.fields) }),
    ...(p.group_name && { group: p.group_name, variant: p.variant }),
    ...(p.position && { rank: p.position }),
    ...(p.seo_title && { seoTitle: p.seo_title }),
    ...(p.seo_description && { seoDescription: p.seo_description }),
  }
  if (!admin) return item
  return {
    ...item,
    active: !!p.active,
    source: p.origin,
    updatedAt: p.updated,
    ...(p.has_instructions && { hasInstructions: true }),
    ...(p.file_id && { fileId: p.file_id }),
    ...(p.api_sku && { apiSku: p.api_sku }),
    ...(p.digital_kind === 'api' && { apiAvailable: !p.api_unavailable }),
    ...(p.migration_sku && { migrationSku: p.migration_sku }),
    ...(p.supplier && {
      upstreamId: p.upstream,
      skuId: p.sku,
      stockCheckedAt: p.stock_checked ?? null,
      stockIssue: p.stock_issue ?? null,
    }),
    supplierId: p.supplier,
    cost: p.cost,
    currency: p.currency,
    wholesale: p.wholesale === null ? null : amount(p.wholesale),
    held: p.held,
    sold: p.sold,
  }
}

export async function listProducts(ctx, admin = false, productId = null, translations = false) {
  const columns = admin ? 'p.*,d.file_id,d.api_sku,(x.instructions IS NOT NULL OR d.body IS NOT NULL) AS has_instructions' :
    'p.id,p.name,p.category,p.description,p.price,p.stock,p.origin,p.stock_issue,p.updated'
  const detail = productId !== null
  const where = detail
    ? `WHERE p.active IS TRUE AND p.id IN (SELECT ? UNION ALL
        SELECT product FROM product_options WHERE group_name=(
          SELECT y.group_name FROM product_options y JOIN products a ON a.id=y.product
          WHERE a.id=? AND a.active=1))`
    : admin ? '' : 'WHERE p.active=1'
  const english = translations ? 'e.body AS translation,' : ''
  const query = `SELECT ${columns},${english}x.group_name,x.variant,x.position,x.quantity_limit,
      x.stock_display,x.seo_title,x.seo_description,m.prompt,m.fields,d.kind AS digital_kind,d.api_target,${saleFields},
      img.version AS media_version,img.alt AS media_alt ${joins}
    ${translations ? 'LEFT JOIN product_english e ON e.product=p.id AND e.enabled=1 AND e.stale=0' : ''}
    LEFT JOIN shop_media img ON img.target=p.id AND img.enabled=1 AND p.active=1
    ${where} ${detail ? '' : 'ORDER BY p.created DESC,p.id DESC'} LIMIT 200`
  const read = () => all(ctx.db, query, ...(detail ? [safeId(productId), productId] : []))
  let rows
  try {
    rows = await read()
  } catch (error) {
    if (!/no such table: (?:main\.)?(?:product_options|product_english|digital_products)\b/.test(error?.message)) throw error
    await ready(ctx)
    rows = await read()
  }
  if (rows.some((p) => p.digital_kind === 'api')) {
    const target = apiReady(ctx) ? await apiTarget(ctx) : null
    for (const p of rows) if (p.digital_kind === 'api' && p.api_target !== target) p.api_unavailable = true
  }
  rows.sort((a, b) => (b.id === productId) - (a.id === productId) || (b.position || 0) - (a.position || 0))
  const time = nowOf(ctx)
  const products = rows.map((p) => display(ctx, p, admin, time))
  return withTiers(ctx, products)
}

const line = (value, max) => {
  const str = text(value, max)
  requireThat(!/[\r\n\t\u2028\u2029]/.test(str))
  return str
}
const stock = (value) => value === null ? null : integer(value, 0, 999999)

export async function productSettings(ctx, pid, data, current) {
  const { manual, kind } = deliveryMode(current, data)
  const local = !current || current.origin === 'local'
  requireThat(!manual || (local && !data.codes?.length && !data.wholesale), 400, 'invalid_manual')
  requireThat(manual || (data.capacity === undefined && !data.prompt && data.expectedStock === undefined))
  requireThat(manual || data.fields === undefined, 400, 'invalid_fields')
  const group = line(data.group ?? current?.group_name, 48)
  const variant = line(data.variant ?? current?.variant, 32)
  requireThat(!!group === !!variant, 400, 'invalid_variant')
  const rank = integer(data.rank ?? current?.position ?? 0, 0, 9999)
  const max = manual || !local ? 1 : 10
  const limit = integer(data.maxQuantity ?? current?.quantity_limit ?? max, 1, max)
  const mode = data.stockDisplay === undefined ? current?.stock_display ?? 'exact' : stockDisplayMode(data.stockDisplay)
  const guide = text(data.instructions, 2000)
  const instructions = guide ? await seal(ctx, 'instructions:' + pid, guide) : null
  const title = line(data.seoTitle ?? current?.seo_title, 80)
  const description = line(data.seoDescription ?? current?.seo_description, 180)
  const statements = []
  const adjust = manual && data.capacity !== undefined
  const capacity = manual ? (adjust ? stock(data.capacity) : null) : 0
  if (adjust && current) {
    requireThat(current.stock === stock(data.expectedStock), 409, 'conflict')
  }
  const prompt = manual ? line(data.prompt ?? current?.prompt, 80) : null
  if (manual) {
    const fields = manualFields(data.fields, current?.fields, prompt)
    statements.push(current
      ? sql(ctx.db, 'UPDATE manual_products SET prompt=?,fields=? WHERE product=? AND changes()=1', prompt, fields, pid)
      : sql(ctx.db, 'INSERT INTO manual_products(product,prompt,fields) VALUES(?,?,?)', pid, prompt, fields))
  }
  if (current?.quantity_limit != null || manual || group || rank || limit !== max ||
    mode !== 'exact' || instructions || title || description) {
    statements.push(sql(
      ctx.db,
      `INSERT INTO product_options(product,group_name,variant,position,quantity_limit,stock_display,
        instructions,seo_title,seo_description)
       SELECT ?,?,?,?,?,?,?,?,? WHERE changes()=1
       ON CONFLICT(product) DO UPDATE SET group_name=excluded.group_name,variant=excluded.variant,
       position=excluded.position,quantity_limit=excluded.quantity_limit,stock_display=excluded.stock_display,
       ${data.instructions === undefined ? '' : 'instructions=excluded.instructions,'}
       seo_title=excluded.seo_title,seo_description=excluded.seo_description`,
      pid, group || null, variant || null, rank, limit, mode, instructions, title, description,
    ))
  }
  if (kind) statements.push(...await digitalSettings(ctx, pid, kind, data, current))
  return { manual, statements, adjust, capacity }
}
