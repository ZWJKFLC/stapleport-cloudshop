import test from 'node:test'
import assert from 'node:assert/strict'
import { pricing } from '../src/sale.js'
import { marketCatalog } from '../src/markets.js'
import {
  catalogMetadata, catalogPage, englishSummary, llms, productMetadata, productPage, sitemap, sitemapPaths,
} from '../src/search-catalog.js'

const origin = 'https://atlas.example:8443'
const home = origin + '/en/'
const version = 'a'.repeat(32)
const shop = {
  locale: 'en', open: true, name: '北极星 & Co.', headline: 'Digital store', notice: '查看 <使用条款>',
  logo: '/media/logo/' + version + '.png',
}
const first = {
  id: 'p_' + 'b'.repeat(32), name: 'Atlas', variant: 'Basic', group: '云图 & Atlas',
  description: 'A printable map.', category: 'Maps', stock: 4, maxQuantity: 6, price: '5.25', basket: true,
}
const second = {
  id: 'p_' + 'c'.repeat(32), name: 'Atlas', variant: 'Pro', group: '云图 & atlas',
  description: 'Full map set.', category: 'Maps', stock: 0, maxQuantity: 1, price: '7',
}
const url = (p) => home + 'p/' + p.id
const hrefs = (body) => Array.from(body.matchAll(/href="([^"]+)"/g), (m) => new URL(m[1], origin).href)
const links = (summary) => Array.from(summary.matchAll(/\]\(([^)]+)\)/g), (m) => m[1])

test('long payment lists keep complete checkout instructions in both search descriptions', () => {
  const store = { ...shop, markets: marketCatalog }
  const products = [{ ...first, category: 'Accessories' }]
  const en = catalogPage(origin, store, products)
  assert.match(en.description, /Choose a network and token \(USDT, USDC, USD₮0\).*exact amount before expiry\./)
  assert.match(en.description, /Accessories/)
  assert.match(en.body, /Base USDC.*Arbitrum One USD₮0/)
  assert.match(englishSummary(origin, store, products), /Base USDC.*Arbitrum One USD₮0/)
  const zh = catalogPage(origin, { ...store, locale: 'zh', headline: '图'.repeat(80) }, products)
  assert.match(zh.description, /选择网络与币种（USDT、USDC、USD₮0）.*截止前.*足额付款。/)
  assert.match(zh.body, /Base USDC.*Arbitrum One USD₮0/)
  for (const page of [en, zh]) {
    assert.ok(Array.from(page.description).length <= 180)
    assert.equal(page.schema.mainEntityOfPage.description, page.description)
  }
  const small = { ...store, markets: marketCatalog.filter((m) => m.chainId === 56) }
  assert.match(catalogMetadata(origin, small, products).description, /BSC USDT, BSC USDC/)
  assert.doesNotMatch(catalogMetadata(origin, { ...store, open: false }, products).description, /USDC/)
})

test('English cards, offers, variants and breadcrumbs share the translated URLs and original SKU', () => {
  const image = '/media/' + first.id + '/' + version + '.png'
  const p = { ...first, image, imageAlt: 'Map "A" <preview>' }
  const products = [p, second]
  const { body, ...catalog } = catalogPage(origin, shop, products)
  assert.deepEqual(catalog, catalogMetadata(origin, shop, products))
  assert.equal(catalog.title, '北极星 & Co. · Digital store')
  assert.equal(catalog.description.match(/Maps/g).length, 1)
  assert.match(catalog.description, /USDT on BNB Smart Chain \(BSC\)/)
  assert.deepEqual(hrefs(body), products.map(url))
  assert.match(body, /alt="Map &quot;A&quot; &lt;preview&gt;"/)
  const { schema: list } = catalog
  assert.equal(list['@type'], 'ItemList')
  assert.equal(list.url, home)
  assert.equal(list.mainEntityOfPage.url, home)
  assert.equal(list.mainEntityOfPage.inLanguage, 'en')
  assert.equal(list.mainEntityOfPage.publisher.url, home)
  assert.equal(list.mainEntityOfPage.publisher.logo, origin + shop.logo)
  const items = list.itemListElement.map(({ item }) => item)
  for (const [i, item] of items.entries()) {
    assert.equal(item.sku, products[i].id)
    assert.equal(item.url, url(products[i]))
    assert.equal(item['@id'], item.url + '#product')
    assert.equal(item.offers.url, item.url)
    assert.equal(item.offers.seller.url, home)
    assert.equal(item.offers.priceCurrency, 'USDT')
    assert.equal(item.offers.price, products[i].price)
    assert.equal(item.additionalProperty[1].value, products[i].variant)
  }
  const { body: detail, ...product } = productPage(origin, shop, products)
  assert.deepEqual(product, productMetadata(origin, shop, p, [second]))
  assert.equal(product.title, 'Atlas · Basic · 北极星 & Co.')
  assert.deepEqual(hrefs(detail), [home, url(second)])
  for (const page of [body, detail]) {
    assert.match(page, /北极星 &amp; Co\./)
    assert.match(page, /查看 &lt;使用条款&gt;/)
    assert.match(page, /云图 &amp; Atlas/)
    assert.match(page, /4 in stock/)
    assert.match(page, /Sold out/)
    assert.doesNotMatch(page, /库存|售罄|交付|规格|购买|\/admin|\/order/)
  }
  assert.match(detail, /Purchase details/)
  assert.match(detail, /Limit of 6 per order/)
  assert.match(detail, /original product name/)
  assert.match(detail, /Automatic delivery starts after final on-chain confirmation/)
  const { schema } = product
  assert.equal(schema.image, origin + image)
  assert.equal(schema.isVariantOf['@type'], 'ProductGroup')
  assert.equal(schema.isVariantOf.name, first.group)
  assert.equal(schema.isVariantOf.productGroupID, items[1].inProductGroupWithID)
  assert.deepEqual(schema.isVariantOf.hasVariant, [items[1]])
  assert.equal(schema.mainEntityOfPage.inLanguage, 'en')
  assert.deepEqual(schema.mainEntityOfPage.breadcrumb.itemListElement.map((v) => v.item), [home, url(p)])
  assert.deepEqual(schema.additionalProperty.map((v) => [v.name, v.value]), [
    ['Delivery method', 'Automatic delivery'], ['Variant', 'Basic'],
  ])
  assert.equal(items[1].offers.availability, 'https://schema.org/OutOfStock')
})

test('active sales and available volume prices match in visible text, offers and the English catalogue', () => {
  const end = Date.UTC(2031, 0, 1, 0, 0, 0, 125)
  const row = { price: 5250000, sale_price: 4000001, sale_starts: end - 2000, sale_ends: end }
  const tiers = [{ quantity: 3, price: '3.5' }, { quantity: 5, price: '2.99' }]
  const p = { ...first, ...pricing(row, false, end - 1), tiers }
  const detail = productPage(origin, shop, [p])
  const { offers } = detail.schema
  assert.equal(offers.validThrough, '2031-01-01T00:00:00.125Z')
  assert.equal(offers.price, '4.000001')
  assert.deepEqual(offers.priceSpecification.map(({ price, eligibleQuantity: q }) =>
    [q.minValue, q.maxValue, q.unitText, price]), [[1, 2, 'item', '4.000001'], [3, 4, 'item', '3.5']])
  assert.match(detail.description, /Volume pricing available/)
  assert.match(detail.body, /<del translate="no">5\.25 USDT<\/del>/)
  assert.match(detail.body, /<time datetime="2031-01-01T00:00:00\.125Z"/)
  for (const text of [
    detail.body, catalogPage(origin, shop, [p]).body,
    productPage(origin, shop, [second, p]).body, englishSummary(origin, shop, [p]),
  ]) {
    assert.match(text, /Buy 1–2 at 4\.000001 USDT each.*Buy 3–4 at 3\.5 USDT each/)
    assert.match(text, /Limited-time sale/)
    assert.match(text, /2031-01-01 00:00:00\.125 UTC/)
    assert.doesNotMatch(text, /2\.99|限时|原价|截止/)
  }
  for (const time of [row.sale_starts - 1, end]) {
    const regular = { ...first, ...pricing(row, false, time), tiers, maxQuantity: 2 }
    const result = productPage(origin, shop, [regular])
    assert.equal(result.schema.offers.price, '5.25')
    assert.equal(result.schema.offers.priceSpecification, undefined)
    assert.doesNotMatch(JSON.stringify(result) + englishSummary(origin, shop, [regular]),
      /4\.000001|Limited-time sale|validThrough|2031-01-01|Volume pricing|3\.5 USDT|2\.99/)
  }
})

test('the catalogue respects status-only stock, paused orders and empty listings', () => {
  const supplied = { ...second, stock: null, stockDisplay: 'status' }
  const active = productPage(origin, shop, [supplied])
  assert.match(active.body, /In stock/)
  assert.match(active.body, /orders this item from its supplier/)
  assert.equal(active.schema.offers.availability, 'https://schema.org/InStock')
  const paused = { ...shop, open: false }
  const products = [supplied, first]
  const { body, schema } = productPage(origin, paused, products)
  assert.equal(schema.offers.availability, 'https://schema.org/OutOfStock')
  for (const text of [body, catalogPage(origin, paused, products).body, englishSummary(origin, paused, products)]) {
    assert.match(text, /Sales paused/)
    assert.doesNotMatch(text, /in stock|Pay the exact|库存|null|undefined/i)
  }
  assert.equal(englishSummary(origin, shop, []), '')
  assert.match(catalogPage(origin, shop, []).body, /No items for sale/)
})

test('merchant text stays escaped, SEO overrides stay distinct and private fields stay out of the English summary', () => {
  const p = {
    ...first, name: 'Atlas [fake](other) <map>', group: 'Set\n## [extra](bad)', description: '<img src=x>',
    seoTitle: '  Custom\n title ', seoDescription: '🗺'.repeat(180) + 'end',
    instructions: 'PRIVATE-INSTRUCTIONS', codes: ['PRIVATE-CODE'], supplierId: 'PRIVATE-SUPPLIER',
  }
  const detail = productPage(origin, shop, [p])
  assert.equal(detail.title, 'Custom title')
  assert.equal(detail.description, '🗺'.repeat(180))
  assert.equal(detail.schema.description, p.description)
  assert.equal(detail.schema.mainEntityOfPage.description, detail.description)
  assert.match(detail.body, /&lt;img src=x&gt;/)
  assert.match(detail.body, /&lt;map&gt;/)
  const summary = englishSummary(origin, shop, [p, second])
  assert.ok(summary.startsWith('\n## English catalogue\n'))
  assert.match(summary, /Pay the exact amount in USDT on BNB Smart Chain \(BSC\)/)
  assert.match(summary, /final on-chain confirmation/)
  assert.match(summary, /Atlas ［fake］\(other\) ＜map＞/)
  assert.match(summary, /Full map set\./)
  assert.deepEqual(links(summary), [home, url(p), url(second)])
  assert.doesNotMatch(summary, /\n## \[extra|<|map>|🗺end|\/admin|\/orders|\/api\//)
  assert.doesNotMatch(JSON.stringify(detail) + summary, /PRIVATE-/)
  assert.throws(() => englishSummary(origin, shop, [{ ...first, id: '/orders' }]))
})

test('a secondary language never changes the default storefront, base summary or sitemap paths', () => {
  const base = { name: '店铺', open: true, headline: '正版地图' }
  const p = { ...first, name: '地图', variant: '基础', english: { name: 'UNUSED' } }
  const products = [p]
  const paths = ['/', '/p/' + p.id]
  const detail = productPage(origin, base, products)
  assert.match(detail.body, /购买信息/)
  assert.equal(detail.schema.mainEntityOfPage.inLanguage, 'zh-Hans')
  assert.deepEqual(sitemapPaths(products), paths)
  assert.deepEqual(links(llms(origin, base, products)), paths.map((path) => origin + path))
  const output = JSON.stringify(detail) + JSON.stringify(catalogPage(origin, base, products))
    + llms(origin, base, products) + sitemap(origin, products)
  assert.doesNotMatch(output, /UNUSED|\/en\/|English catalogue/)
})
