import test from 'node:test'
import assert from 'node:assert/strict'
import { error, local, merchant, proof, store, treasury } from './shop-fixture.js'

const draft = (values = {}) => ({
  slug: 'how-to-order',
  kind: 'guide',
  title: '如何购买手册 & 图集？',
  summary: '选好规格，按订单提示完成支付。',
  body: '先确认所选规格。\n\n记录订单中的金额和截止时间。',
  ...values,
})

async function read(s, path, status = 200) {
  const response = await s.request(path)
  assert.equal(response.status, status, path)
  const text = await response.text()
  if (status === 404) {
    assert.match(response.headers.get('x-robots-tag'), /noindex/)
    assert.match(response.headers.get('cache-control'), /no-store/)
    assert.doesNotMatch(text, /store-schema|rel="canonical"|data-help|href="\/help\//)
  }
  return text
}

const schema = (html) => JSON.parse(html.match(/application\/ld\+json">(.+?)<\/script>/s)[1])
const post = (s, values) => s.request('/api/admin/articles', values, 'admin')
const article = (s, values) => s.admin('articles', draft(values))

test('drafts default to private, remain editable only by the merchant and never appear on public pages', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const created = await article(s)
  assert.equal(created.slug, 'how-to-order')
  const { articles } = await s.admin('articles')
  assert.equal(articles.length, 1)
  assert.equal(articles[0].published, false)
  assert.equal(articles[0].publishedAt, null)
  assert(!('body' in articles[0]))
  const route = '/api/admin/articles/' + created.slug
  const merchantPage = await s.request(route, undefined, 'admin')
  assert.match(merchantPage.headers.get('x-robots-tag'), /noindex/)
  assert.match(merchantPage.headers.get('cache-control'), /no-store/)
  assert.equal((await merchantPage.json()).article.body, draft().body)
  await error(s.request('/api/admin/articles'), 401, 'unauthorized')
  await error(s.request(route), 401, 'unauthorized')
  await error(s.request('/api/admin/articles', draft()), 401, 'unauthorized')
  for (const path of ['/', '/p/' + id, '/sitemap.xml', '/llms.txt', '/api/shop', '/api/shop?summary=1']) {
    assert.doesNotMatch(await read(s, path), /data-help|\/help\/|如何购买|订单提示|所选规格/)
  }
  for (const path of ['/help/', '/help/how-to-order', '/help/how-to-order/', '/help/bad--slug']) {
    assert.doesNotMatch(await read(s, path, 404), /如何购买|订单提示|所选规格/)
  }
})

test('published guides, announcements and FAQs are reachable without scripts and share the same URLs', async (t) => {
  const s = await store(t)
  const { id } = await s.open(
    merchant({
      support: 'SUPPORT-ONLY',
      firstProduct: local({ group: '图集', variant: '标准', instructions: 'PAID-GUIDE', wholesale: '3.111111' }),
    }),
  )
  const { version } = await article(s, { published: true, productId: id })
  const { slug } = await article(s, {
    slug: '',
    kind: 'faq',
    title: '支持哪些规格？',
    summary: '',
    body: '请以商品页展示的规格为准。',
    published: true,
  })
  assert.match(slug, /^post-[a-f0-9]{32}$/)
  await article(s, { slug: 'news', kind: 'notice', title: '图集已上架', published: true })
  await article(s, { slug: 'not-public', title: '内部便签' })
  const routes = ['/help/', '/help/how-to-order', '/help/news', '/help/' + slug]
  const home = await read(s, '/')
  const product = await read(s, '/p/' + id)
  for (const page of [home, product]) {
    assert.match(page, /data-help="1"/)
    assert.match(page, /href="\/help\/"/)
  }
  const xml = await read(s, '/sitemap.xml')
  const llms = await read(s, '/llms.txt')
  const directory = await read(s, '/help/')
  const help = schema(directory)
  assert.equal(help['@type'], 'CollectionPage')
  assert.equal(help.mainEntity.numberOfItems, 3)
  assert.match(directory, /常见问题/)
  assert.match(directory, /购买指南/)
  assert.match(directory, /店铺公告/)
  assert.match(directory, /请以商品页展示的规格为准/)
  for (const path of routes) {
    const canonical = s.origin + path
    assert(home.includes('href="' + path + '"'))
    if (path !== '/help/') assert(directory.includes('href="' + path + '"'))
    assert(xml.includes('<loc>' + canonical + '</loc>'))
    assert(llms.includes('](' + canonical + ')'))
    const page = await read(s, path + '?private=PRIVATE-QUERY')
    assert(!page.includes('PRIVATE-QUERY'))
    assert.equal(schema(page).url, canonical)
    assert(page.includes('rel="canonical" href="' + canonical + '"'))
    assert(page.includes('property="og:url" content="' + canonical + '"'))
    assert.equal(page.match(/<h1>/g).length, 1)
    assert.doesNotMatch(page, /store-data|app\.js|noindex|FAQPage|reviewCount/)
    const shared = [xml, llms, directory, page].join('\n')
    for (const excluded of [
      'not-public', '内部便签', 'SUPPORT-ONLY', 'PAID-GUIDE', 'SEA-LICENSE-01', '3.111111', treasury,
    ]) assert(!shared.includes(excluded))
    const head = await s.send(new Request(canonical, { method: 'HEAD' }))
    assert.equal(head.status, 200)
    assert.equal(await head.text(), '')
  }
  const guide = await read(s, routes[1])
  assert.match(guide, /<h1>如何购买手册 &amp; 图集？<\/h1>/)
  assert(guide.includes(draft().body))
  assert(guide.includes('href="/p/' + id + '"'))
  assert.match(guide, /5\.25 USDT/)
  assert.match(guide, /工作手册 · 激活码 · 标准/)
  const entity = schema(guide)
  assert.equal(entity['@type'], 'Article')
  assert.equal(entity.articleBody, draft().body)
  assert.equal(entity.datePublished, new Date(version).toISOString())
  assert.equal(entity.about.url, s.origin + '/p/' + id)
})

test('withdrawal removes every public reference and stale edits cannot republish a newer draft', async (t) => {
  const s = await store(t)
  await s.open(merchant({ firstProduct: local() }))
  const initial = await article(s)
  await error(post(s, draft({ published: true })), 409, 'conflict')
  const published = await article(s, { version: initial.version, published: true })
  assert(published.version > initial.version)
  const publishedAt = schema(await read(s, '/help/how-to-order')).datePublished
  const hidden = await article(s, { version: published.version, published: false, title: '不可见草稿' })
  await error(post(s, draft({ version: published.version, published: true })), 409, 'conflict')
  await read(s, '/help/how-to-order', 404)
  await read(s, '/help/', 404)
  for (const path of ['/', '/llms.txt', '/sitemap.xml']) {
    assert.doesNotMatch(await read(s, path), /\/help\/|不可见草稿/)
  }
  const restored = await article(s, { version: hidden.version, published: true, title: '新版指南' })
  const updated = schema(await read(s, '/help/how-to-order'))
  assert.equal(updated.headline, '新版指南')
  assert.equal(updated.datePublished, publishedAt)
  assert.equal(updated.dateModified, new Date(restored.version).toISOString())
})

test('a hidden product suppresses only its own articles, and an empty, paused or demo store exposes none', async (t) => {
  const s = await store(t)
  await read(s, '/help/', 404)
  await s.open(merchant())
  await article(s, { slug: 'general', title: '通用指南', published: true })
  await read(s, '/help/general', 404)
  const { id } = await s.admin('product', local())
  await s.admin('product', local({ name: '在售商品', codes: ['OTHER-CODE'] }))
  const { version } = await article(s, { productId: id, title: '商品专用指南', published: true })
  await read(s, '/help/how-to-order')
  await s.admin('product', local({ id, active: false, codes: [] }))
  await read(s, '/help/how-to-order', 404)
  for (const path of ['/', '/help/', '/llms.txt', '/sitemap.xml']) {
    const text = await read(s, path)
    assert.match(text, /\/help\/general/)
    assert.doesNotMatch(text, /商品专用指南|how-to-order/)
  }
  await error(post(s, draft({ slug: 'hidden', published: true, productId: id })), 409, 'sku_unavailable')
  const saved = await article(s, { version, productId: id, published: false })
  await s.admin('product', local({ id, active: true, codes: [] }))
  await read(s, '/help/how-to-order', 404)
  await article(s, { version: saved.version, productId: id, published: true })
  await read(s, '/help/how-to-order')
  await s.admin('shop', merchant({ open: false }))
  await read(s, '/help/general', 404)
  assert.doesNotMatch(await read(s, '/llms.txt'), /\/help\//)
  await s.admin('shop', merchant({ open: true }))
  s.options.demo = true
  await read(s, '/help/', 404)
  await read(s, '/help/general', 404)
  await error(post(s, draft()), 403, 'demo_only')
})

test('article input is plain text and bounded, and cannot contain direct links or private access data', async (t) => {
  const s = await store(t)
  await s.open(merchant({ firstProduct: local() }))
  for (const body of [
    '<img src=x>', '</script>', '[点此](//example.test)', 'https://example.test', 'javascript:alert(1)',
    '／／example.test', 'www.example.test', '/order/o_example', proof(), s.key, s.env.SHOP_KEY, 'claim_' + 'a'.repeat(64),
  ]) await error(post(s, draft({ body })), 400, 'invalid_article_text')
  for (const values of [{ title: '前\n后' }, { summary: '<a>' }, { body: '/api/order' }]) {
    await error(post(s, draft(values)), 400, 'invalid_article_text')
  }
  for (const slug of ['--', '../admin', 'a--b', 'A', 'a b', 'a?x=1', 'a#b']) {
    await error(post(s, draft({ slug })), 400, 'invalid_article_slug')
  }
  for (const values of [
    { body: ' ' }, { body: '字'.repeat(6001) }, { title: '字'.repeat(81) },
    { summary: '字'.repeat(181) }, { kind: 'other' }, { published: 'true' },
  ]) await error(post(s, draft(values)), 400, 'bad_request')
  assert.deepEqual(await s.admin('articles'), { articles: [] })
})
