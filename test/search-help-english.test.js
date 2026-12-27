import test from 'node:test'
import assert from 'node:assert/strict'
import { card, productMetadata, sitemap } from '../src/search-catalog.js'
import {
  articleMetadata, articlePage, helpLinks, helpMetadata, helpPage, helpPaths, helpText,
} from '../src/search-help.js'

const origin = 'https://atlas.example:8443'
const shop = {
  name: 'Atlas & Co.', locale: 'en', open: true, logo: '/media/logo/' + 'a'.repeat(32) + '.png',
  support: 'PRIVATE-SUPPORT',
}
const product = {
  id: 'p_' + 'b'.repeat(32), name: 'Atlas', variant: 'Basic', category: 'Maps', price: '4.50',
  basket: true, stock: 5, maxQuantity: 3, description: 'A printable map.',
  codes: ['PRIVATE-CODE'], instructions: 'PRIVATE-INSTRUCTIONS', wholesale: 'PRIVATE-COST',
}
const guide = {
  slug: 'choose-map', kind: 'guide', title: 'Maps & sizes', summary: 'Compare paper sizes.',
  body: 'Select a size.\nCheck the edition before ordering.', productId: product.id,
  publishedAt: Date.UTC(2026, 11, 1), version: Date.UTC(2026, 11, 2), draft: 'PRIVATE-DRAFT',
}
const entries = [
  guide,
  { ...guide, kind: 'notice', slug: 'edition', title: 'New edition' },
  { ...guide, kind: 'faq', slug: 'sizes', title: 'Which sizes can I print?' },
]
const paths = ['/en/help/', '/en/help/choose-map', '/en/help/edition', '/en/help/sizes']
const hrefs = (html) => Array.from(html.matchAll(/href="([^"]+)"/g), (match) => match[1])
const englishOnly = (value) =>
  assert.doesNotMatch(JSON.stringify(value), /\p{Script=Han}|PRIVATE-|\/admin|\/orders?|\/api\/|store-language/u)

test('English directory links and public metadata describe the same articles in the same order', () => {
  const { body, ...metadata } = helpPage(origin, shop, entries)
  assert.deepEqual(metadata, helpMetadata(origin, shop, entries))
  assert.equal(metadata.title, 'Store help · Atlas & Co.')
  assert.match(body, /<h1>Store help<\/h1>/)
  assert.match(body, /Back to store/)
  assert.match(body, /Maps &amp; sizes/)
  assert.deepEqual(hrefs(body), ['/en/', '/en/', ...paths.slice(1)])
  const { schema } = metadata
  assert.equal(schema['@type'], 'CollectionPage')
  assert.equal(schema.url, origin + paths[0])
  assert.equal(schema.inLanguage, 'en')
  assert.equal(schema.publisher.url, origin + '/en/')
  assert.equal(schema.publisher.logo, origin + shop.logo)
  assert.equal(schema.mainEntity.numberOfItems, entries.length)
  const sections = ['Buying guides', 'Store announcements', 'Frequently asked questions']
  for (const [i, { position, item }] of schema.mainEntity.itemListElement.entries()) {
    assert.equal(position, i + 1)
    assert.equal(item['@type'], 'Article')
    assert.equal(item.inLanguage, 'en')
    assert.equal(item.url, origin + paths[position])
    assert.equal(item.headline, entries[i].title)
    assert.equal(item.articleSection, sections[i])
    assert.ok(body.includes(item.articleSection) && metadata.description.includes(item.articleSection))
  }
  assert.doesNotMatch(body + JSON.stringify(schema), /Select a size|articleBody/)
  englishOnly({ body, metadata })
})

test('English articles link to the translated product and reuse its public card and identity', () => {
  const { body, ...metadata } = articlePage(origin, shop, guide, product)
  assert.deepEqual(metadata, articleMetadata(origin, shop, guide, product))
  assert.equal(metadata.title, 'Maps & sizes · Atlas & Co.')
  assert.equal(metadata.description, guide.summary)
  const { schema } = metadata
  assert.equal(schema['@type'], 'Article')
  assert.equal(schema.articleBody, guide.body)
  assert.equal(schema.datePublished, new Date(guide.publishedAt).toISOString())
  assert.equal(schema.dateModified, new Date(guide.version).toISOString())
  assert.equal(schema.url, origin + paths[1])
  assert.equal(schema.inLanguage, 'en')
  assert.equal(schema.mainEntityOfPage, schema.url)
  assert.equal(schema.publisher.url, origin + '/en/')
  const { sku, name, url } = productMetadata(origin, shop, product).schema
  assert.deepEqual(schema.about, { '@type': 'Product', sku, name, url })
  assert.deepEqual(hrefs(body), ['/en/', paths[0], '/en/p/' + product.id])
  assert.match(body, /Buying guides · Updated <time/)
  assert.match(body, /<h1>Maps &amp; sizes<\/h1>/)
  assert.match(body, /Related product/)
  assert.ok(body.includes(card(product, shop)))
  englishOnly({ body, metadata })
})

test('English navigation, sitemap and text index use identical paths and escape merchant text', () => {
  const edited = { ...guide, title: 'Map [sizes](extra) <A>', summary: 'A4\n## [extra](other)' }
  const articles = [edited, ...entries.slice(1)]
  const routes = helpPaths(articles, true)
  const home = helpLinks(articles, null, true)
  const detail = helpLinks(articles, product.id, true)
  const text = helpText(origin, articles, true)
  const xml = sitemap(origin, [product], routes)
  assert.deepEqual(routes, paths)
  assert.deepEqual(hrefs(home), paths)
  assert.deepEqual(hrefs(detail), [paths[0]])
  assert.match(home, /aria-label="Store help"/)
  assert.match(home, /&lt;A&gt;/)
  assert.match(text, /## Store help\n\n- \[All articles\]/)
  assert.match(text, /Map ［sizes］\(extra\) ＜A＞/)
  assert.doesNotMatch(text, /\n## \[extra|Select a size/)
  assert.deepEqual(Array.from(text.matchAll(/\]\(([^)]+)\)/g), (m) => m[1]), paths.map((p) => origin + p))
  for (const path of paths) assert.ok(xml.includes('<loc>' + origin + path + '</loc>'))
  englishOnly({ home, detail, text })
})

test('unlinked articles keep the summary once and empty lists produce no links in either language', () => {
  const entry = { ...guide, productId: null, body: 'Choose A & B.\nPrint <one> copy.', summary: 'Choose A & B.' }
  const { body, schema } = articlePage(origin, shop, entry)
  assert.deepEqual(hrefs(body), ['/en/', paths[0]])
  assert.equal(schema.about, undefined)
  assert.equal(body.match(/Choose A &amp; B/g).length, 1)
  assert.match(body, /Print &lt;one&gt; copy/)
  assert.doesNotMatch(body, /Related product|product-grid/)
  for (const en of [false, true]) {
    assert.deepEqual(helpPaths([], en), [])
    assert.equal(helpText(origin, [], en), '')
    assert.equal(helpLinks([], null, en), '')
    assert.equal(helpLinks([], product.id, en), '')
  }
})

test('the default storefront retains its Chinese copy, article URLs and product references', () => {
  const zh = { open: true, name: '图集' }
  const entries = [{ ...guide, title: '如何选购', summary: '比较尺寸', body: '确认尺寸。' }]
  const directory = helpPage(origin, zh, entries)
  const page = articlePage(origin, zh, entries[0], product)
  assert.equal(directory.title, '店铺帮助 · 图集')
  assert.equal(directory.description, '图集的购买指南。')
  assert.equal(directory.schema.inLanguage, 'zh-Hans')
  assert.equal(page.schema.inLanguage, 'zh-Hans')
  assert.equal(page.schema.about.url, origin + '/p/' + product.id)
  assert.match(page.body, /购买指南 · 更新于/)
  assert.match(page.body, /相关商品/)
  assert.deepEqual(helpPaths(entries), ['/help/', '/help/choose-map'])
  assert.deepEqual(hrefs(helpLinks(entries)), helpPaths(entries, false))
  const text = helpText(origin, entries)
  assert.match(text, /## 店铺帮助\n\n- \[全部文章\]/)
  assert.doesNotMatch(JSON.stringify({ directory, page, text }), /\/en\/|Store help|PRIVATE-/)
})
