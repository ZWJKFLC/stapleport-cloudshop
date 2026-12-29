import { all, integer, nowOf, requireThat, sql } from './basic.js'

export const englishEligible = `NOT EXISTS (
  SELECT 1 FROM manual_products m LEFT JOIN digital_products d ON d.product=m.product
  WHERE m.product=p.id AND (d.product IS NULL OR m.prompt<>'' OR m.fields IS NOT NULL))`

const valid = (ok) => requireThat(ok, 400, 'invalid_translation')
function clean(value, max, required = false, multiline = false) {
  valid(typeof value === 'string')
  const s = value.trim().replace(/\r\n?/g, '\n')
  valid(s.length <= max && (!required || s))
  valid(!/[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(multiline ? s.replaceAll('\n', '') : s))
  return s
}

export async function english(ctx, data) {
  if (!data) {
    if (ctx.demo) return { items: [] }
    const rows = await all(ctx.db, `SELECT product AS id,revision AS version,p.updated AS productVersion,e.enabled,e.stale,e.body
      FROM product_english e JOIN products p ON p.id=e.product ORDER BY product LIMIT 200`)
    return { items: rows.map(({ id, version, productVersion, enabled, stale, body }) => ({
      id, version, productVersion, enabled: !!enabled, stale: !!stale, ...JSON.parse(body),
    })) }
  }
  const { id, enabled } = data
  valid(typeof id === 'string' && /^p_[0-9a-f]{32}$/.test(id) && typeof enabled === 'boolean')
  const version = integer(data.version, 0, Number.MAX_SAFE_INTEGER - 1)
  const productVersion = integer(data.productVersion, 0, Number.MAX_SAFE_INTEGER - 1)
  const body = {
    name: clean(data.name, 80, true),
    description: clean(data.description, 800, true, true),
    category: clean(data.category, 32),
    variant: clean(data.variant, 32),
    seoTitle: clean(data.seoTitle, 80),
    seoDescription: clean(data.seoDescription, 180),
  }
  valid(/[a-z]/i.test(body.description) && Object.keys(data).length === 10)
  const [revision, saved] = await ctx.db.batch([
    sql(ctx.db, `UPDATE products AS p SET updated=max(updated+1,?) WHERE id=? AND updated=?
      AND ${englishEligible}
      AND EXISTS(SELECT 1 FROM product_options WHERE product=? AND variant IS NOT NULL)=?
      AND coalesce((SELECT revision FROM product_english WHERE product=?),0)=?`,
      nowOf(ctx), id, productVersion, id, +!!body.variant, id, version),
    sql(ctx.db, `INSERT INTO product_english(product,revision,enabled,body)
      SELECT ?,?,?,? WHERE changes()=1
      ON CONFLICT(product) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,
        stale=0,body=excluded.body`, id, version + 1, +enabled, JSON.stringify(body)),
  ])
  requireThat(revision.meta.changes > 0 && saved.meta.changes > 0, 409, 'conflict')
  return { ok: true, version: version + 1 }
}

export function englishCatalog(shop, products) {
  const translated = []
  for (const { english, ...p } of products) {
    if (!english || p.fulfillment === 'manual' || p.prompt || p.fields?.length) continue
    const { variant, name, category, description, seoTitle, seoDescription } = english
    translated.push({
      ...p, name, description, category, seoTitle, seoDescription,
      ...(variant && { variant }), ...(p.image && { imageAlt: name }),
    })
  }
  return {
    shop: { ...shop, locale: 'en', headline: 'Digital store' },
    products: translated,
    paths: translated.length ? ['/en/', ...translated.map((p) => '/en/p/' + p.id)] : [],
  }
}
