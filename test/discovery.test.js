import test from 'node:test'
import assert from 'node:assert/strict'
import { discovery } from '../src/discovery.js'
import { escapeHtml } from '../src/search-catalog.js'
import { error, local, merchant, store, treasury } from './shop-fixture.js'

const path = '/api/admin/discovery'
const article = (s, values = {}) => s.admin('articles', {
  slug: 'order-guide', kind: 'guide', title: '如何购买', summary: '确认商品规格，再付款。',
  body: '付款后请保留订单。', published: true, ...values,
})

async function comparePages(s) {
  const report = await s.admin('discovery')
  const xml = await (await s.request('/sitemap.xml')).text()
  const links = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1])
  assert.deepEqual(report.pages.map((page) => page.canonical), links)
  assert.equal(report.counts.sitemap, links.length)
  for (const page of report.pages) {
    const response = await s.request(page.path)
    assert.equal(response.status, 200)
    assert(!response.headers.has('x-robots-tag'))
    const html = await response.text()
    assert.equal(page.canonical, s.origin + page.path)
    assert(html.includes('<link rel="canonical" href="' + page.canonical + '">'))
    assert(html.includes('<title>' + escapeHtml(page.title) + '</title>'))
    assert(html.includes('name="description" content="' + escapeHtml(page.description) + '"'))
    const schema = JSON.parse(html.match(/application\/ld\+json">(.+?)<\/script>/s)[1])
    assert.equal(schema.url, page.canonical)
    assert.partialDeepStrictEqual(schema, page.schema)
    if (page.image) {
      assert(html.includes('property="og:image" content="' + s.origin + page.image.url + '"'))
      assert(html.includes('property="og:image:alt" content="' + escapeHtml(page.image.alt) + '"'))
    } else assert(!html.includes('property="og:image"'))
  }
  return report
}

test('only authenticated, unparameterized GET exposes the private, uncached discovery report', async (t) => {
  const s = await store(t)
  await error(s.request(path), 401, 'unauthorized')
  await assert.rejects(discovery({}, s.origin), { code: 'unauthorized' })
  await s.login()
  await error(s.request(path + '?url=other', undefined, 'admin'), 400, 'bad_request')
  await error(s.request(path, {}, 'admin'), 405, 'method_not_allowed')
  const response = await s.request(path, undefined, 'admin')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('x-robots-tag'), /noindex/)
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.deepEqual(await response.json(), {
    open: false, demo: false, counts: { products: 0, articles: 0, sitemap: 0 }, pages: [],
    checks: [{ code: 'unconfigured', level: 'blocker' }],
  })
})

test('previews match each public page and exclude private fields, unpublished content and hidden stock', async (t) => {
  const s = await store(t, { origin: 'https://books.example:8443' })
  const { id } = await s.open(merchant({
    headline: '绘画 & 构图', support: 'PRIVATE-SUPPORT',
    firstProduct: local({
      rank: 8, name: '构图手册', group: '图书', variant: '电子版', stockDisplay: 'status',
      seoTitle: '构图手册 "电子版"', seoDescription: '适用于 <初学者> & 设计师',
      wholesale: '3.123456', instructions: 'PRIVATE-GUIDE',
    }),
  }))
  const second = await s.admin('product', local({
    name: '构图手册', group: '图书', variant: '纸质版', codes: [], description: '适用于美术院校\n练习',
  }))
  const hidden = await s.admin('product', local({ name: '隐藏商品', active: false, codes: [] }))
  await article(s, { productId: id })
  await article(s, { slug: 'faq', title: '使用条件', summary: '', body: '首行\n第二行' })
  await article(s, { slug: 'draft', title: '草稿内容', published: false })
  const seed = s.env.DB.prepare(
    'INSERT INTO shop_media(target,product,version,alt,width,height,png) VALUES(?,?,?,?,?,?,zeroblob(64))',
  )
  await seed.bind('logo', null, 'a'.repeat(32), '图书店标', 128, 128).run()
  await seed.bind(id, id, 'b'.repeat(32), '电子版 & 封面', 128, 96).run()
  const report = await comparePages(s)
  assert.deepEqual(report.counts, { products: 2, articles: 2, sitemap: 6 })
  assert.deepEqual(report.checks, [])
  const [home, product, sold, help, faq, guide] = report.pages
  assert.deepEqual(home.suggestions, [])
  assert.deepEqual(product.suggestions, [])
  assert.equal(product.schema.offers.priceCurrency, 'USDT')
  assert.equal(product.image.alt, '电子版 & 封面')
  assert.equal(sold.path, '/p/' + second.id)
  assert.match(sold.schema.offers.availability, /OutOfStock$/)
  assert.deepEqual(sold.image, home.image)
  assert.deepEqual(sold.suggestions, ['cover'])
  assert.equal(help.schema.mainEntity.numberOfItems, 2)
  assert.equal(faq.description, '首行 第二行')
  assert.equal(guide.schema.about.url, product.canonical)
  const text = JSON.stringify(report)
  for (const value of [
    hidden.id, '隐藏商品', '草稿内容', '付款后请保留订单', '库存 1 件', 'SEA-LICENSE-01', '3.123456',
    'PRIVATE-SUPPORT', 'PRIVATE-GUIDE', treasury, s.key, s.env.SHOP_KEY,
  ]) assert(!text.includes(value))
})

test('pause, no listings, linked product visibility and demo follow public directory rules', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const empty = await comparePages(s)
  assert.deepEqual(empty.checks, [{ code: 'no_products', level: 'blocker' }])
  const { id } = await s.admin('product', local())
  await s.admin('product', local({ name: '在售商品', codes: [] }))
  await article(s, { productId: id })
  await s.admin('product', local({ id, active: false, codes: [] }))
  const hidden = await comparePages(s)
  assert.deepEqual(hidden.checks, [{ code: 'no_help', level: 'suggestion' }])
  assert.deepEqual(hidden.counts, { products: 1, articles: 0, sitemap: 2 })
  await s.admin('product', local({ id, active: true, codes: [] }))
  await s.admin('shop', merchant({ open: false }))
  const paused = await comparePages(s)
  assert.equal(paused.open, false)
  assert.deepEqual(paused.counts, { products: 2, articles: 0, sitemap: 3 })
  assert.deepEqual(paused.checks, [{ code: 'paused', level: 'blocker' }])
  assert(paused.pages.every((page) => page.description.includes('暂停接单')))
  await s.admin('shop', merchant())
  assert.equal((await comparePages(s)).counts.articles, 1)
  s.options.demo = true
  const demo = await comparePages(s)
  assert.equal(demo.demo, true)
  assert.deepEqual(demo.checks, [{ code: 'demo', level: 'blocker' }])
  assert.deepEqual(demo.pages, [])
})

test('suggestions compare rendered titles across page kinds and use effective custom descriptions', async (t) => {
  const s = await store(t)
  await s.open(merchant({ name: '书店', firstProduct: local({
    name: '纸书', rank: 6, seoTitle: 'Ｂook  ·  书店', description: '纸书！',
  }) }))
  await s.admin('product', local({
    name: '电子书', codes: [], seoTitle: 'book · 书店', seoDescription: '支持平板阅读',
  }))
  await article(s, { title: 'Book', summary: 'Book' })
  const { pages } = await comparePages(s)
  assert.deepEqual(pages.map((page) => page.suggestions), [
    ['headline', 'logo'], ['duplicate_title', 'description', 'cover'],
    ['duplicate_title', 'cover'], [], ['duplicate_title', 'description'],
  ])
})

test('a full storefront uses bounded public reads without per-page queries or article bodies', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  for (let i = 0; i < 200; i++) {
    const { id } = await s.admin('product', local({ name: '书册 ' + i, codes: [] }))
    await article(s, { slug: 'guide-' + i, title: '说明 ' + i, body: '文'.repeat(6000), productId: id })
  }
  const queries = []
  const db = {
    prepare(sql) {
      queries.push(sql)
      assert.match(sql, /^SELECT\b/i)
      assert.doesNotMatch(sql, /\*|\b(codes|orders|sessions|treasury|support|instructions|suppliers|png|wholesale)\b/i)
      return s.env.DB.prepare(sql)
    },
  }
  const report = await discovery({ db, session: true }, s.origin)
  assert(queries.length <= 4)
  assert.deepEqual(report.counts, { products: 200, articles: 200, sitemap: 402 })
  assert.equal(new Set(report.pages.map((page) => page.canonical)).size, 402)
  assert.equal(report.pages.filter((page) => page.schema.about).length, 200)
  assert(!JSON.stringify(report).includes('文'.repeat(20)))
})
