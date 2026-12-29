import { all, nowOf, one, Problem, requireThat, run } from './basic.js'
import { content } from './articles.js'
import { englishEligible } from './english.js'

const validSlug = (slug) => typeof slug === 'string' && slug.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
const translatedProducts = (eligible = englishEligible) => `WITH translated AS NOT MATERIALIZED (
  SELECT e.product FROM product_english e JOIN products p ON p.id=e.product
  WHERE p.active=1 AND e.enabled=1 AND e.stale=0 AND ${eligible})`
const available = `a.published=1 AND EXISTS (SELECT 1 FROM shop WHERE id=1 AND open=1)
  AND CASE WHEN a.product IS NULL THEN EXISTS (SELECT 1 FROM translated)
    ELSE EXISTS (SELECT 1 FROM translated WHERE product=a.product) END`

export async function readArticleEnglish(ctx, slug) {
  requireThat(ctx.session, 401, 'unauthorized')
  requireThat(!ctx.demo, 404, 'not_found')
  requireThat(validSlug(slug), 400, 'invalid_article_slug')
  const row = await one(ctx.db, `${translatedProducts()}
    SELECT a.slug,a.kind,a.title,a.summary,a.body,a.product AS productId,
      a.published,a.published_at AS publishedAt,a.updated AS version,
      t.updated AS revision,t.enabled,t.stale,t.title AS enTitle,t.summary AS enSummary,t.body AS enBody,
      (${available}) AS available
    FROM shop_articles a LEFT JOIN article_english t ON t.slug=a.slug WHERE a.slug=?`, slug)
  requireThat(row, 404, 'not_found')
  const { revision, enabled, stale, enTitle, enSummary, enBody, available: visible, ...article } = row
  return {
    article: { ...article, published: !!article.published },
    translation: revision === null ? null : {
      slug, version: revision, articleVersion: article.version, enabled: !!enabled, stale: !!stale,
      title: enTitle, summary: enSummary, body: enBody,
    },
    available: !!visible,
  }
}

const fields = ['slug', 'articleVersion', 'version', 'enabled', 'title', 'summary', 'body']
const valid = (ok) => requireThat(ok, 400, 'invalid_translation')
const validVersion = (n) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER

function validate(data) {
  valid(data && Object.keys(data).length === fields.length && fields.every((key) => Object.hasOwn(data, key)))
  valid(validSlug(data.slug) && validVersion(data.articleVersion) && validVersion(data.version))
  valid(typeof data.enabled === 'boolean' && typeof data.summary === 'string')
  try {
    const title = content(data.title, 80)
    const summary = content(data.summary, 180, false)
    const body = content(data.body, 6000, true, true)
    valid(/[a-z]/i.test(title) && /[a-z]/i.test(body))
    return [title, summary, body]
  } catch (error) {
    if (error instanceof Problem && error.code === 'bad_request') valid(false)
    throw error
  }
}

export async function saveArticleEnglish(ctx, data) {
  requireThat(ctx.session, 401, 'unauthorized')
  requireThat(!ctx.demo, 403, 'demo_only')
  const values = validate(data)
  const { slug, articleVersion, enabled } = data
  const version = Math.max(nowOf(ctx), articleVersion, data.version + 1)
  const result = await run(ctx.db, `INSERT INTO article_english(slug,title,summary,body,enabled,published_at,updated)
    SELECT a.slug,?,?,?,?,?,? FROM shop_articles a LEFT JOIN article_english t ON t.slug=a.slug
    WHERE a.slug=? AND a.updated=? AND (a.published=1 OR ?=0) AND coalesce(t.updated,0)=?
    ON CONFLICT(slug) DO UPDATE SET title=excluded.title,summary=excluded.summary,body=excluded.body,
      enabled=excluded.enabled,stale=0,published_at=coalesce(article_english.published_at,excluded.published_at),
      updated=excluded.updated`,
    ...values, +enabled, enabled ? version : null, version, slug, articleVersion, +enabled, data.version)
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true, version }
}

export async function publicEnglishArticles(ctx, shop, { slug = null, limit = 200 } = {}) {
  if (ctx.demo || !shop?.open) return []
  const detail = slug !== null
  if (detail ? !validSlug(slug) : !Number.isSafeInteger(limit) || limit < 1) return []
  const read = (eligible) => all(ctx.db, `${translatedProducts(eligible)}
    SELECT t.slug,a.kind,t.title,coalesce(nullif(t.summary,''),substr(t.body,1,180)) AS summary,
      a.product AS productId,t.published_at AS publishedAt,t.updated AS version${detail ? ',t.body' : ''}
    FROM article_english t JOIN shop_articles a ON a.slug=t.slug
    WHERE t.enabled=1 AND t.stale=0 AND ${available}${detail ? ' AND t.slug=?' : ''}
    ORDER BY t.updated DESC,t.slug LIMIT ?`, ...(detail ? [slug, 1] : [Math.min(limit, 200)]))
  try {
    return await read()
  } catch (error) {
    if (/no such table: (?:main\.)?digital_products\b/.test(error?.message))
      return read('NOT EXISTS (SELECT 1 FROM manual_products WHERE product=p.id)')
    if (/no such table: (?:main\.)?(?:article_english|shop_articles|product_english|manual_products)\b/.test(error?.message)) return []
    throw error
  }
}
