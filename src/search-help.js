import { safeId } from './basic.js'
import { brand, card, digitalProperty, escapeHtml, safeText, shopEntity } from './search-catalog.js'

const chinese = {
  home: '/',
  language: 'zh-Hans',
  heading: '店铺帮助',
  labels: { notice: '店铺公告', guide: '购买指南', faq: '常见问题' },
  description: (name, kinds) => name + '的' + kinds.join('、') + '。',
  all: '全部文章',
  back: '返回店铺',
  related: '相关商品',
  updated: '更新于',
}
const english = {
  home: '/en/',
  language: 'en',
  heading: 'Store help',
  labels: { notice: 'Store announcements', guide: 'Buying guides', faq: 'Frequently asked questions' },
  description: (name, kinds) => [name, ...kinds].join(' · '),
  all: 'All articles',
  back: 'Back to store',
  related: 'Related product',
  updated: 'Updated',
}
const copyFor = (en) => en ? english : chinese
const pathOf = (copy, entry) => copy.home + 'help/' + (entry ? encodeURIComponent(entry.slug) : '')
const directoryLink = (copy) => `<a class="shop-help" href="${pathOf(copy)}">${copy.heading}</a>`

export function helpPaths(entries, en = false) {
  const copy = copyFor(en)
  return entries.length ? [pathOf(copy), ...entries.map((entry) => pathOf(copy, entry))] : []
}

export function helpText(origin, entries, en = false) {
  if (!entries.length) return ''
  const copy = copyFor(en)
  const items = entries.map((entry) =>
    `- [${safeText(entry.title)}](${origin}${pathOf(copy, entry)}) · ${copy.labels[entry.kind]} · ${safeText(entry.summary)}`,
  )
  return `

## ${copy.heading}

- [${copy.all}](${origin}${pathOf(copy)})
${items.join('\n')}`
}

function link(copy, entry) {
  return `<a class="accent" href="${pathOf(copy, entry)}">${escapeHtml(entry.title)}</a>`
}

export function helpLinks(entries, product, en = false) {
  if (!entries.length) return ''
  const copy = copyFor(en)
  const directory = directoryLink(copy)
  if (product) return directory
  const recent = entries.map((entry) => `<li>${copy.labels[entry.kind]} · ${link(copy, entry)}</li>`)
  return `<nav aria-label="${copy.heading}" class="sheet stack"><h2>${directory}</h2><ul>${recent.join('')}</ul></nav>`
}

function nav(shop, copy, detail = false) {
  const back = detail ? directoryLink(copy) : `<a href="${copy.home}">${copy.back}</a>`
  return `<header class="topbar"><a class="brand" href="${copy.home}">${brand(shop)}</a>
<nav>${back}</nav></header>`
}

function articleSchema(origin, copy, entry) {
  return {
    '@type': 'Article',
    headline: entry.title,
    articleSection: copy.labels[entry.kind],
    datePublished: new Date(entry.publishedAt).toISOString(),
    dateModified: new Date(entry.version).toISOString(),
    url: origin + pathOf(copy, entry),
    description: entry.summary.replace(/\s+/gu, ' ').trim(),
    inLanguage: copy.language,
  }
}

export function helpMetadata(origin, shop, entries) {
  const copy = copyFor(shop.locale === 'en')
  const title = copy.heading + ' · ' + shop.name
  const kinds = [...new Set(entries.map((entry) => copy.labels[entry.kind]))]
  const description = copy.description(shop.name, kinds)
  return {
    title,
    description,
    schema: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: title,
      description,
      url: origin + pathOf(copy),
      inLanguage: copy.language,
      publisher: shopEntity(origin, shop),
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: entries.length,
        itemListElement: entries.map((entry, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          item: articleSchema(origin, copy, entry),
        })),
      },
    },
  }
}

export function helpPage(origin, shop, entries) {
  const copy = copyFor(shop.locale === 'en')
  const list = entries.map((entry) => {
    const date = new Date(entry.version).toISOString()
    return `<article class="sheet stack">
<p class="muted">${copy.labels[entry.kind]} · <time datetime="${date}">${date.slice(0, 10)} UTC</time></p>
<h2>${link(copy, entry)}</h2><p>${escapeHtml(entry.summary)}</p></article>`
  })
  return {
    ...helpMetadata(origin, shop, entries),
    body: `${nav(shop, copy)}<main class="stack"><h1>${copy.heading}</h1>${list.join('')}</main>`,
  }
}

export function articleMetadata(origin, shop, entry, product) {
  const copy = copyFor(shop.locale === 'en')
  const schema = articleSchema(origin, copy, entry)
  if (product) {
    const method = digitalProperty(product, shop)
    schema.about = {
      '@type': 'Product',
      sku: product.id,
      name: product.name,
      url: origin + copy.home + 'p/' + safeId(product.id),
      ...(method && { additionalProperty: [method] }),
    }
  }
  return {
    title: entry.title + ' · ' + shop.name,
    description: schema.description,
    schema: {
      '@context': 'https://schema.org',
      ...schema,
      publisher: shopEntity(origin, shop),
      articleBody: entry.body,
      mainEntityOfPage: schema.url,
    },
  }
}

export function articlePage(origin, shop, entry, product) {
  const copy = copyFor(shop.locale === 'en')
  const { title, description, schema } = articleMetadata(origin, shop, entry, product)
  const related = product
    ? `<section class="stack"><h2>${copy.related}</h2><div class="product-grid">${card(product, shop)}</div></section>`
    : ''
  return {
    title,
    description,
    schema,
    body: `${nav(shop, copy, true)}<main class="stack">
<article class="sheet stack">
<p class="muted">${schema.articleSection} · ${copy.updated} <time datetime="${schema.dateModified}">${schema.dateModified.slice(0, 10)} UTC</time></p>
<h1>${escapeHtml(entry.title)}</h1>
${entry.summary && !entry.body.startsWith(entry.summary) ? `<p class="headline">${escapeHtml(entry.summary)}</p>` : ''}
<p class="multiline">${escapeHtml(entry.body)}</p>
</article>${related}</main>`,
  }
}
