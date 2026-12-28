import { all, flag, integer, requireThat, run, sql, Problem, text } from './basic.js'
import { content } from './articles.js'
import { brand, catalogMetadata, escapeHtml, guideCard, safeText } from './search-catalog.js'

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const columns = 'c.slug,c.category,c.title,c.en_title AS enTitle'
const fields = 'c.description,c.en_description AS enDescription'
const order = 'ORDER BY c.position DESC,c.slug LIMIT 50'

export const categoryIndex = `(SELECT json_group_array(json_object(
  'slug',i.slug,'category',i.category,'title',i.title,'description',i.description,
  'enTitle',i.enTitle,'enDescription',i.enDescription))
  FROM (SELECT ${columns},${fields} FROM category_pages c WHERE c.published=1 ${order}) i)`

function validate(data) {
  const check = (test) => requireThat(test, 400, 'invalid_category')
  try {
    check(Object.keys(data).length === 9 && typeof data.category === 'string')
    const slug = text(data.slug, 64, 1)
    const category = text(data.category, 32, 1)
    check(slugPattern.test(slug) && !/[\r\n\t\u2028\u2029]/u.test(category))
    const title = content(data.title, 80)
    const description = content(data.description, 800, true, true)
    check(typeof data.enTitle === 'string' && typeof data.enDescription === 'string')
    const enTitle = content(data.enTitle, 80, false)
    const enDescription = content(data.enDescription, 800, false, true)
    check(!!enTitle === !!enDescription && (!enTitle || /[a-z]/i.test(enDescription)))
    return {
      slug, category, version: integer(data.version, 0, Number.MAX_SAFE_INTEGER - 1),
      values: [title, description, enTitle, enDescription, integer(data.rank, 0, 9999), flag(data.published)],
    }
  } catch (error) {
    if (error instanceof Problem) check(false)
    throw error
  }
}

export async function categories(ctx, data) {
  requireThat(ctx.session, 401, 'unauthorized')
  if (!data) {
    if (ctx.demo) return { items: [], availability: [] }
    const [{ results: pages }, { results: availability }] = await ctx.db.batch([
      sql(ctx.db, `SELECT ${columns},${fields},c.position AS rank,c.published,c.revision AS version
        FROM category_pages c ${order}`),
      sql(ctx.db, `SELECT a.category,sum(a.active) AS count,count(e.product) AS englishCount
        FROM products a LEFT JOIN product_english e ON e.product=a.id AND a.active=1 AND e.enabled=1 AND e.stale=0
        WHERE a.category<>'' GROUP BY a.category ORDER BY a.category LIMIT 200`),
    ])
    const totals = new Map(availability.map((row) => [row.category, row]))
    const items = pages.map((page) => ({
      ...page, published: !!page.published,
      ...(totals.get(page.category) ?? { count: 0, englishCount: 0 }),
    }))
    return { items, availability }
  }
  const { slug, category, version, values } = validate(data)
  const available = 'EXISTS (SELECT 1 FROM products WHERE category=?)'
  const result = version === 0
    ? await run(ctx.db, `INSERT INTO category_pages(slug,category,title,description,en_title,en_description,
        position,published,revision) SELECT ?,?,?,?,?,?,?,?,1 WHERE ${available}
        ON CONFLICT DO NOTHING`, slug, category, ...values, category)
    : await run(ctx.db, `UPDATE category_pages SET category=?,title=?,description=?,en_title=?,en_description=?,
        position=?,published=?,revision=revision+1 WHERE slug=? AND revision=?
        AND NOT EXISTS (SELECT 1 FROM category_pages WHERE category=? AND slug<>?)
        AND (${available} OR (category=? AND ?=0))`,
      category, ...values, slug, version, category, slug, category, category, +data.published)
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true, slug, version: version + 1 }
}

export async function liveCategories(ctx, shop, source, english, { slug, category, compact = false, index } = {}) {
  if (ctx.demo || !shop?.open || category === '' || !source.some((p) => p.category)) return []
  const condition = slug ? 'AND c.slug=?' : category ? 'AND c.category=?' : ''
  const rows = index !== undefined ? JSON.parse(index) : await all(ctx.db, `SELECT ${columns}${compact ? '' : ',' + fields}
    FROM category_pages c WHERE c.published=1 ${condition} ${order}`, ...(condition ? [slug || category] : []))
  if (!rows.length) return []
  const translated = new Map(english.products.map((p) => [p.id, p]))
  const grouped = new Map()
  for (const p of source) {
    if (!grouped.has(p.category)) grouped.set(p.category, [])
    grouped.get(p.category).push(p)
  }
  const pages = []
  for (const row of rows) {
    const products = grouped.get(row.category)
    if (!products) continue
    const path = '/c/' + row.slug
    pages.push({ path, title: row.title, description: row.description, products, shop, kind: 'category' })
    if (!row.enTitle) continue
    const items = products.flatMap((p) => translated.get(p.id) ?? [])
    if (items.length) pages.push({
      path: '/en' + path, title: row.enTitle, description: row.enDescription, products: items,
      shop: english.shop, kind: 'en_category',
    })
  }
  return pages
}

export function categoryLinks(pages, english) {
  const selected = pages.filter((p) => p.kind === (english ? 'en_category' : 'category'))
  if (!selected.length) return ''
  const heading = english ? 'Buying guides' : '分类选购'
  const links = selected.map((p) =>
    `<a href="${p.path}"><bdi>${escapeHtml(p.title)}</bdi><span aria-hidden="true">↗</span></a>`)
  return `<nav id="store-categories" aria-label="${heading}"><strong>${heading}</strong>${links.join('')}</nav>`
}

export function categoryText(origin, pages) {
  if (!pages.length) return ''
  const lines = pages.map((p) =>
    `- [${safeText(p.title)}](${origin}${p.path}) · ${safeText(Array.from(p.description).slice(0, 180).join(''))}`)
  return '\n## 分类选购 / Buying guides\n\n' + lines.join('\n') + '\n'
}

export function categoryMetadata(origin, entry) {
  const { shop, products, path } = entry
  const en = entry.kind === 'en_category'
  const url = origin + path
  const root = en ? '/en/' : '/'
  const title = entry.title + ' · ' + shop.name
  const description = Array.from(entry.description.replace(/\s+/gu, ' ')).slice(0, 180).join('')
  const { itemListElement, mainEntityOfPage: { publisher } } = catalogMetadata(origin, shop, products).schema
  const schema = {
    '@context': 'https://schema.org', '@type': 'CollectionPage', url, name: entry.title, description,
    inLanguage: en ? 'en' : 'zh-Hans', publisher,
    breadcrumb: {
      '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: shop.name, item: origin + root },
        { '@type': 'ListItem', position: 2, name: entry.title, item: url },
      ],
    },
    mainEntity: { '@type': 'ItemList', numberOfItems: products.length, itemListElement },
  }
  return { title, description, schema }
}

export function categoryPage(origin, entry) {
  const { shop, products } = entry
  const en = entry.kind === 'en_category'
  const root = en ? '/en/' : '/'
  const count = products.length
  const payment = shop.markets?.length > 1
    ? (en ? 'Choose a network at checkout' : '下单时选择网络与币种')
    : 'BNB Smart Chain · USDT'
  const noun = en ? count === 1 ? 'item' : 'items' : '款商品'
  const artwork = Array.from({ length: 19 }, (_, i) =>
    `<rect x="-74" y="-45" width="148" height="90" rx="12" transform="translate(${i * 3 - 27} ${i - 9}) rotate(${i * 3 - 42})" opacity="${(0.22 + i * 0.04).toFixed(2)}"/>`,
  ).join('')
  return {
    ...categoryMetadata(origin, entry),
    body: (language) => `<header class="topbar category-top"><a class="brand" href="${root}">${brand(shop)}</a>
<nav>${language}<a class="accent" href="${root}">${en ? 'All products' : '全部商品'}</a></nav></header>
<main class="stack category-guide">
<section class="hero">
<div><span class="eyebrow"><span class="ruler"></span>${en ? 'Buying guide' : '分类选购'}</span>
<h1>${escapeHtml(entry.title)}</h1>
<p class="multiline description">${escapeHtml(entry.description)}</p></div>
<svg class="guide-stack" viewBox="-132 -110 264 220" fill="none" stroke="currentColor" aria-hidden="true">${artwork}</svg>
</section>
<div class="row guide-heading"><strong>${count} ${noun}</strong><span class="category">${payment}</span></div>
<div class="results"><div class="product-grid">${products.map((p) => guideCard(p, shop)).join('')}</div></div></main>`,
  }
}
