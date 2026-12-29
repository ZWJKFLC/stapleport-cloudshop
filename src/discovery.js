import { categoryIndex, categoryMetadata, liveCategories } from './categories.js'
import { englishCatalog } from './english.js'
import { one, requireThat } from './basic.js'
import { publicArticles } from './articles.js'
import { publicEnglishArticles } from './article-english.js'
import { mediaFields } from './media.js'
import { listProducts } from './retail.js'
import { catalogMetadata, imageOf, productLabel, productMetadata, sitemapPaths } from './search-catalog.js'
import { articleMetadata, helpMetadata, helpPaths } from './search-help.js'

const normalize = (value) => (value || '').normalize('NFKC').replace(/\p{Cf}/gu, '').trim()
  .replace(/\s+/gu, ' ').toLowerCase()
const words = (value) => normalize(value).replace(/[^\p{L}\p{N}]/gu, '')

function useful(value, ...titles) {
  const text = words(value)
  return !!text && !titles.some((title) => words(title) === text)
}

async function publicShop(ctx) {
  const row = await one(ctx.db,
    `SELECT s.name,s.headline,s.notice,s.open,m.version AS media_version,m.alt AS media_alt,
       ${categoryIndex} AS category_index
     FROM shop s LEFT JOIN shop_media m ON m.target='logo' AND m.enabled=1 WHERE s.id=1`,
  )
  if (!row) return {}
  const { category_index: index, ...shop } = row
  return { shop: { ...shop, open: !!shop.open, ...mediaFields(ctx, shop, true) }, index }
}

function excerpt(schema) {
  const type = schema['@type']
  if (schema.offers) {
    const { price, priceCurrency, availability } = schema.offers
    return {
      '@type': type,
      name: schema.name,
      additionalProperty: schema.additionalProperty,
      offers: { '@type': schema.offers['@type'], price, priceCurrency, availability },
    }
  }
  if (schema.headline) {
    const { headline, articleSection, dateModified, about } = schema
    return { '@type': type, headline, articleSection, dateModified, about }
  }
  if (schema.mainEntity) {
    const { numberOfItems } = schema.mainEntity
    return { '@type': type, mainEntity: { '@type': schema.mainEntity['@type'], numberOfItems } }
  }
  return { '@type': type, numberOfItems: schema.numberOfItems }
}

function previews(origin, shop, products, articles, paths, english, englishHelp, categories) {
  if (!paths.length) return []
  const pages = []
  const titles = new Map()
  const logo = imageOf(shop, true)
  function add(kind, name, { title, description, schema }, image = logo) {
    const path = paths[pages.length]
    requireThat(schema.url === origin + path, 503, 'unavailable')
    const page = {
      kind, name, path, canonical: schema.url, title, description,
      schema: excerpt(schema), image, suggestions: [],
    }
    pages.push(page)
    const key = normalize(title)
    titles.set(key, (titles.get(key) || 0) + 1)
    return page
  }

  const home = add('home', shop.name, catalogMetadata(origin, shop, products))
  if (!useful(shop.headline, shop.name)) home.suggestions.push('headline')
  if (!logo) home.suggestions.push('logo')
  for (const product of products) {
    const cover = imageOf(product)
    const name = productLabel(product)
    const page = add('product', name, productMetadata(origin, shop, product), cover)
    if (!useful(product.seoDescription || product.description, product.name, name, page.title))
      page.suggestions.push('description')
    if (!cover) page.suggestions.push('cover')
  }
  function addHelp(store, items, entries, en = false) {
    if (!entries.length) return
    const byId = new Map(items.map((product) => [product.id, product]))
    add(en ? 'en_help' : 'help', en ? 'Store help' : '店铺帮助', helpMetadata(origin, store, entries))
    for (const entry of entries) {
      const metadata = articleMetadata(origin, store, entry, byId.get(entry.productId))
      const page = add(en ? 'en_article' : 'article', entry.title, metadata)
      if (!useful(page.description, entry.title, page.title)) page.suggestions.push('description')
    }
  }
  addHelp(shop, products, articles)
  if (english.products.length) {
    add('en_home', english.shop.name, catalogMetadata(origin, english.shop, english.products))
    for (const p of english.products) {
      const cover = imageOf(p)
      const page = add('en_product', productLabel(p), productMetadata(origin, english.shop, p), cover)
      if (!cover) page.suggestions.push('cover')
    }
  }
  addHelp(english.shop, english.products, englishHelp, true)
  for (const p of categories) {
    const result = add(p.kind, p.title, categoryMetadata(origin, p))
    if (!useful(result.description, p.title, result.title)) result.suggestions.push('description')
  }
  for (const page of pages) {
    if (titles.get(normalize(page.title)) > 1) page.suggestions.unshift('duplicate_title')
  }
  return pages
}

export async function discovery(ctx, origin) {
  requireThat(ctx.session, 401, 'unauthorized')
  const demo = !!ctx.demo
  const { shop, index } = demo ? {} : await publicShop(ctx)
  const open = !!shop?.open
  const products = shop ? await listProducts(ctx, false, null, true) : []
  const english = englishCatalog(shop, products)
  const articles = products.length ? await publicArticles(ctx, shop, { listed: true }) : []
  const englishHelp = english.products.length && articles.length ? await publicEnglishArticles(ctx, shop) : []
  const categories = await liveCategories(ctx, shop, products, english, { index })
  const paths = sitemapPaths(products, [
    ...helpPaths(articles), ...english.paths, ...helpPaths(englishHelp, true), ...categories.map((p) => p.path),
  ])
  const checks = []
  if (demo || !shop) checks.push({ code: demo ? 'demo' : 'unconfigured', level: 'blocker' })
  else {
    if (!open) checks.push({ code: 'paused', level: 'blocker' })
    if (!products.length) checks.push({ code: 'no_products', level: 'blocker' })
    else if (open && !articles.length) checks.push({ code: 'no_help', level: 'suggestion' })
  }
  return {
    open, demo,
    counts: {
      products: products.length, articles: articles.length, sitemap: paths.length,
      ...(english.products.length && { english: english.products.length }),
      ...(englishHelp.length && { englishArticles: englishHelp.length }),
      ...(categories.length && { categories: categories.length }),
    },
    checks,
    pages: previews(origin, shop, products, articles, paths, english, englishHelp, categories),
  }
}
