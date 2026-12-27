import { amount, one, requireThat, sql } from './basic.js'

const prefix = '/api/v1/upstream/'
const mapped = `p.origin='local' AND p.supplier IS NULL AND p.stock IS NOT NULL
  AND typeof(m.price)='integer' AND m.price>0 AND m.price%10000=0
  AND NOT EXISTS (SELECT 1 FROM manual_products WHERE product=p.id)`
const available = `p.active=1 AND p.wholesale=m.price AND EXISTS (SELECT 1 FROM shop WHERE id=1 AND open=1)`
export const upstreamOffer = `${mapped} AND ${available}`

const source = 'FROM dujiao_items m JOIN products p ON p.id=m.product JOIN shop s ON s.id=1'
const revision = 'max(p.updated,m.stock_updated,s.updated)'
const fields = `m.id,m.price,p.name,p.description,p.stock,p.created,${revision} AS updated`

function decimal(value) {
  const [whole, fraction = ''] = amount(value).split('.')
  return whole + '.' + fraction.padEnd(2, '0')
}

function product(row) {
  const price = decimal(row.price)
  return {
    id: row.id,
    slug: 'cloudshop-' + row.id,
    title: { 'zh-CN': row.name },
    description: row.description ? { 'zh-CN': row.description } : {},
    content: {},
    seo_meta: {},
    images: [],
    tags: [],
    price_amount: price,
    currency: 'USDT',
    fulfillment_type: 'auto',
    manual_form_schema: null,
    min_purchase_quantity: 1,
    max_purchase_quantity: 10,
    is_active: true,
    category_id: 1,
    skus: [{
      id: row.id,
      sku_code: 'DEFAULT',
      spec_values: {},
      price_amount: price,
      stock_status: row.stock === 0 ? 'out_of_stock' : row.stock <= 20 ? 'low_stock' : 'in_stock',
      stock_quantity: row.stock,
      is_active: true,
    }],
    created_at: new Date(row.created).toISOString(),
    updated_at: new Date(row.updated).toISOString(),
  }
}

function positive(raw, fallback, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(raw)
  return /^\d+$/.test(raw) && Number.isSafeInteger(n) && n >= 1 && n <= max ? n : fallback
}

function cursor(raw) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+ -]\d\d:\d\d)$/.test(raw)) return null
  const local = raw.slice(0, 19)
  const time = Date.parse(local + 'Z')
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== local) return null
  const ms = Date.parse(raw.replace(' ', '+'))
  return Number.isFinite(ms) ? ms : null
}

async function list(db, params) {
  const page = positive(params.get('page'), 1)
  const size = positive(params.get('page_size'), 50, 200)
  const category = positive(params.get('category_id'), null)
  const inactive = params.get('include_inactive') === 'true'
  const after = cursor(params.get('updated_after'))
  const result = { ok: true, items: [], total: 0, page, page_size: size, includes_inactive: inactive }
  if (params.has('category_id')) {
    requireThat(category, 400, 'invalid_argument')
    result.category_id = category
    if (category !== 1) return result
  }
  const since = after == null ? '' : ` AND ${revision}>?`
  const filter = `${source} WHERE ${inactive ? mapped : upstreamOffer}${since}`
  const args = after == null ? [] : [after]
  const offset = Math.min((page - 1) * size, Number.MAX_SAFE_INTEGER)
  const active = inactive ? `(${available})` : '1'
  const [count, rows] = await db.batch([
    sql(db, `SELECT count(*) AS total ${filter}`, ...args),
    sql(db, `SELECT ${fields},${active} AS active
      ${filter} ORDER BY p.created DESC,m.id DESC LIMIT ? OFFSET ?`, ...args, size, offset),
  ])
  result.total = count.results[0].total
  result.items = rows.results.map((row) => row.active ? product(row) : { id: row.id, is_active: false })
  return result
}

export async function upstreamCatalogue(ctx, dealer, method, url) {
  if (method === 'POST' && url.pathname === prefix + 'ping') {
    const shop = await one(ctx.db, 'SELECT name FROM shop WHERE id=1')
    requireThat(shop, 409, 'shop_paused')
    return {
      ok: true,
      site_name: shop.name,
      protocol_version: '1.0',
      user_id: dealer.user_id,
      balance: decimal(dealer.balance),
      currency: 'USDT',
      member_level: null,
    }
  }
  requireThat(method === 'GET', 404, 'not_found')
  if (url.pathname === prefix + 'categories') {
    return {
      ok: true,
      product_category_filter: true,
      product_updated_after_filter: true,
      categories: [{
        id: 1, parent_id: 0, slug: 'cloudshop', icon: '', sort_order: 0,
        name: { 'zh-CN': '自动发卡', 'zh-TW': '自動發卡', 'en-US': 'Digital codes' },
      }],
    }
  }
  if (url.pathname === prefix + 'products') return list(ctx.db, url.searchParams)
  requireThat(url.pathname.startsWith(prefix + 'products/'), 404, 'not_found')
  const raw = url.pathname.slice((prefix + 'products/').length)
  const id = positive(raw, null)
  requireThat(id && String(id) === raw, 404, 'product_not_found')
  const row = await one(ctx.db, `SELECT ${fields} ${source} WHERE m.id=? AND ${upstreamOffer}`, id)
  if (!row) {
    const known = await one(ctx.db, 'SELECT id FROM dujiao_items WHERE id=?', id)
    requireThat(false, 404, known ? 'product_unavailable' : 'product_not_found')
  }
  return { ok: true, product: product(row) }
}
