import { all, flag, id, integer, nowOf, one, requireThat, run, safeId, text } from './basic.js'

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const kinds = ['notice', 'guide', 'faq']
const columns = 'slug,kind,title,summary,product AS productId,published,published_at AS publishedAt,updated AS version'
const display = (row) => ({ ...row, published: !!row.published })

function slugOf(value) {
  const slug = text(value, 64, 1)
  requireThat(slugPattern.test(slug), 400, 'invalid_article_slug')
  return slug
}

export function content(value, max, required = true, multiline = false) {
  const str = text(value, max, required ? 1 : 0).replace(/\r\n?/g, '\n')
  const check = str.normalize('NFKC').replace(/[\u200B-\u200F\uFEFF]/gu, '')
  const link = /[<>]|(?:https?|ftp|file|javascript|mailto|data):|\/\/|www\.|\]\s*\(|\b[a-z0-9-]+\.[a-z]{2,}\b/i
  const privateData = /(?:admin|shop|wc|claim|dealer|staff|djs)_[a-f0-9]{64}|dj_[a-f0-9]{32}|VIP-[a-f0-9]{20}|o_[a-f0-9]{32}|\/(?:admin|basket|orders?|api)\b/i
  requireThat(
    (!required || check.trim()) &&
      (multiline || !/[\n\t\u2028\u2029]/.test(str)) &&
      !link.test(check) &&
      !privateData.test(check),
    400,
    'invalid_article_text',
  )
  return str
}

export async function readArticles(ctx, slug = null) {
  requireThat(ctx.session, 401, 'unauthorized')
  if (slug !== null) {
    const row = ctx.demo
      ? null
      : await one(ctx.db, `SELECT ${columns},body FROM shop_articles WHERE slug=?`, slugOf(slug))
    requireThat(row, 404, 'not_found')
    return { article: display(row) }
  }
  const rows = ctx.demo
    ? []
    : await all(ctx.db, `SELECT ${columns} FROM shop_articles ORDER BY updated DESC,slug LIMIT 200`)
  return { articles: rows.map(display) }
}

export async function saveArticle(ctx, data) {
  requireThat(ctx.session, 401, 'unauthorized')
  requireThat(!ctx.demo, 403, 'demo_only')
  const create = data.version === undefined
  const slug = create && (data.slug === undefined || data.slug === '') ? id('post-') : slugOf(data.slug)
  requireThat(kinds.includes(data.kind))
  const title = content(data.title, 80)
  const summary = content(data.summary, 180, false)
  const body = content(data.body, 6000, true, true)
  const product = data.productId == null || data.productId === '' ? null : safeId(data.productId)
  const published = flag(data.published, false)
  const fields = [data.kind, title, summary, body, product, published]
  const now = nowOf(ctx)
  const version = create ? now : Math.max(now, integer(data.version, 0, Number.MAX_SAFE_INTEGER - 1) + 1)
  const active = '(? IS NULL OR EXISTS (SELECT 1 FROM products WHERE id=? AND active=1))'
  const values = [...fields, published ? version : null, version]
  const result = create
    ? await run(
        ctx.db,
        `INSERT INTO shop_articles(slug,kind,title,summary,body,product,published,published_at,updated)
         SELECT ?,?,?,?,?,?,?,?,? WHERE ${active} AND (SELECT count(*) FROM shop_articles)<200
         ON CONFLICT(slug) DO NOTHING`,
        slug,
        ...values,
        product,
        product,
      )
    : await run(
        ctx.db,
        `UPDATE shop_articles SET kind=?,title=?,summary=?,body=?,product=?,published=?,
           published_at=coalesce(published_at,?),updated=?
         WHERE slug=? AND updated=? AND (${active} OR (product=? AND ?=0))`,
        ...values,
        slug,
        data.version,
        product,
        product,
        product,
        published,
      )
  if (!result.meta.changes) {
    if (product) {
      const current = await one(ctx.db, 'SELECT active FROM products WHERE id=?', product)
      requireThat(current?.active, 409, 'sku_unavailable')
    }
    requireThat(false, 409, 'conflict')
  }
  return { ok: true, slug, version }
}

export async function publicArticles(ctx, shop, { slug = null, limit = 200, listed = false } = {}) {
  if (ctx.demo || !shop?.open) return []
  const detail = slug !== null
  if (detail && (!slugPattern.test(slug) || slug.length > 64)) return []
  const available = listed ? '' : ' AND EXISTS (SELECT 1 FROM products WHERE active=1)'
  try {
    return await all(
      ctx.db,
      `SELECT a.slug,a.kind,a.title,coalesce(nullif(a.summary,''),substr(a.body,1,180)) AS summary,
        a.product AS productId,a.published_at AS publishedAt,a.updated AS version${detail ? ',a.body' : ''}
       FROM shop_articles a LEFT JOIN products p ON p.id=a.product
       WHERE a.published=1 AND (a.product IS NULL OR p.active=1)${available}${detail ? ' AND a.slug=?' : ''}
       ORDER BY a.updated DESC,a.slug LIMIT ?`,
      ...(detail ? [slug, 1] : [limit]),
    )
  } catch (error) {
    if (/no such table: (?:main\.)?shop_articles\b/.test(error?.message)) return []
    throw error
  }
}
