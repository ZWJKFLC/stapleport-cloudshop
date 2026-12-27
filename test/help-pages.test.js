import assert from 'node:assert/strict'
import test from 'node:test'
import { local, merchant, store } from './shop-fixture.js'

const schema = (html) => JSON.parse(html.match(/id="store-schema"[^>]*>(.*?)<\/script>/s)[1])
const source = {
  slug: 'print', title: '如何打印图集', kind: 'guide', summary: '步骤摘要', body: '专属原文段落', published: true,
}
const translation = {
  enabled: true, title: 'How to print an atlas', summary: 'Recommended print settings.',
  body: 'Keep the scale & paper size.\nPrint at 100%.',
}
const book = (variant, extra) => local({
  group: '图集', variant, codes: ['PRIVATE-CODE-' + variant], instructions: 'ONLY-AFTER-SALE', ...extra,
})
async function read(s, path, status = 200) {
  const res = await s.request(path)
  const html = await res.text()
  assert.equal(res.status, status, path + ' ' + html.slice(0, 80))
  if (status === 404) {
    assert.match(res.headers.get('x-robots-tag'), /noindex/)
    assert.doesNotMatch(html, /hreflang|canonical|store-schema|print an atlas/)
  }
  return html
}

async function translate(s, id, variant, extra = {}) {
  const { version } = (await s.dash()).products.find((p) => p.id === id)
  return s.admin('english', {
    id, productVersion: version, version: 0, enabled: true, name: 'Atlas', category: 'Books', variant,
    description: 'An illustrated atlas.', seoTitle: '', seoDescription: '', ...extra,
  })
}
async function publish(s, fields = {}, en = {}) {
  const { slug, version } = await s.admin('articles', { ...source, ...fields })
  await s.admin('article-english', { slug, version: 0, articleVersion: version, ...translation, ...en })
  return version
}

test('reciprocal help URLs match the bilingual sitemap, search previews, links and structured data', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: book('小'), support: 'SUPPORT-ONLY' }))
  await translate(s, id, 'Small')
  await publish(s, { productId: id })
  await publish(s, { slug: 'hidden' }, { enabled: false, title: 'Private English draft' })
  const result = await s.admin('discovery')
  assert.deepEqual(result.counts, { products: 1, articles: 2, english: 1, englishArticles: 1, sitemap: 9 })
  assert.deepEqual(result.pages.slice(-2).map((p) => p.kind), ['en_help', 'en_article'])
  const urls = result.pages.map((p) => s.origin + p.path)
  const map = await read(s, '/sitemap.xml')
  assert.deepEqual([...map.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]), urls)
  const text = await read(s, '/llms.txt')
  assert.match(text, /\n## Store help\n/)
  for (const url of urls) assert(text.includes(url))
  for (const route of ['/en/', '/en/p/' + id]) {
    const page = await read(s, route)
    assert.match(page, /data-help="1"/)
    assert.match(page, /href="\/en\/help\/"/)
    assert.doesNotMatch(page, /\/en\/help\/hidden|Private English draft/)
  }
  for (const path of ['/help/', '/help/print']) {
    for (const locale of ['', '/en']) {
      const route = locale + path
      const page = await read(s, route + '?visit=PRIVATE-TRACKER')
      const head = await s.send(new Request(s.origin + route, { method: 'HEAD' }))
      assert.equal(head.status, 200)
      assert.equal(await head.text(), '')
      assert.doesNotMatch(page, /PRIVATE-|ONLY-AFTER-SALE|SUPPORT-ONLY|Private English draft|store-data|type="module"/)
      assert(page.includes('rel="canonical" href="' + s.origin + route + '"'))
      for (const lang of ['zh-Hans', 'en', 'x-default']) {
        const url = s.origin + (lang === 'en' ? '/en' : '') + path
        assert(page.includes('hreflang="' + lang + '" href="' + url + '"'))
      }
      const data = schema(page)
      const preview = result.pages.find((p) => p.path === route)
      assert.equal(data.url, preview.canonical)
      assert.equal(data.inLanguage, locale ? 'en' : 'zh-Hans')
      assert.equal(data.description, preview.description)
      assert.equal(data['@type'], preview.schema['@type'])
      if (!locale) continue
      assert.doesNotMatch(page, /专属原文段落|步骤摘要|如何打印图集/)
      if (path === '/help/') {
        assert.equal(data.mainEntity.numberOfItems, 1)
        assert.equal(data.mainEntity.itemListElement[0].item.url, s.origin + '/en/help/print')
      } else {
        assert.equal(data.articleBody, translation.body)
        assert.equal(data.about.url, s.origin + '/en/p/' + id)
        assert.equal(data.about.name, 'Atlas')
        assert.deepEqual(data.about, preview.schema.about)
        assert.match(page, /Keep the scale &amp; paper size/)
        assert(page.includes('href="/en/p/' + id + '"'))
      }
    }
  }
  assert.doesNotMatch(await read(s, '/help/hidden'), /hreflang/)
  assert.doesNotMatch(text + map + JSON.stringify(result), /Private English draft|\/en\/help\/hidden|ONLY-AFTER-SALE|PRIVATE-/)
  for (const path of ['/en/help', '/en/help/hidden', '/en/help/print/', '/en/help/bad--slug']) await read(s, path, 404)
})

test('a sibling cannot expose a linked translation and stale source changes withdraw every English help entry point', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: book('小') }))
  const { id: other } = await s.admin('product', book('大'))
  await translate(s, other, 'Large')
  const version = await publish(s, { productId: id })
  async function hidden() {
    await read(s, '/en/help/', 404)
    await read(s, '/en/help/print', 404)
    for (const route of ['/en/', '/sitemap.xml', '/llms.txt']) {
      assert.doesNotMatch(await read(s, route), /\/en\/help\/|data-help|print an atlas/)
    }
    const cms = await s.admin('discovery')
    assert(!cms.counts.englishArticles)
    assert(!cms.pages.some((p) => p.kind === 'en_article' || p.kind === 'en_help'))
  }
  await hidden()
  assert.doesNotMatch(await read(s, '/help/print'), /hreflang/)
  await translate(s, id, 'Small')
  await read(s, '/en/help/print')
  await translate(s, id, 'Small', { enabled: false, version: 1 })
  await hidden()
  await translate(s, id, 'Small', { version: 2 })
  await read(s, '/en/help/print')
  await s.admin('shop', merchant({ open: false }))
  await hidden()
  await s.admin('shop', merchant())
  await read(s, '/en/help/print')
  await s.admin('articles', { ...source, productId: id, version, body: '新版打印说明' })
  await hidden()
  assert.doesNotMatch(await read(s, '/help/print'), /hreflang/)
  const draft = (await s.admin('article-english/print')).translation
  assert.equal(draft.stale, true)
  const { version: rev, articleVersion } = draft
  await s.admin('article-english', { ...translation, slug: 'print', version: rev, articleVersion })
  await read(s, '/en/help/print')
  await s.admin('product', book('小', { id, active: false, codes: [] }))
  await hidden()
})

test('English home links show three newest public guides, directory and discovery include older guides', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: book('小') }))
  for (let i = 1; i <= 5; i++) {
    s.sim.step()
    await publish(s, { slug: 'note-' + i }, { title: 'Guide ' + i, enabled: i !== 5 })
  }
  await read(s, '/en/help/', 404)
  await translate(s, id, 'Small')
  const html = await read(s, '/en/')
  const items = schema(await read(s, '/en/help/')).mainEntity.itemListElement
  assert.deepEqual(items.map(({ item }) => item.headline), ['Guide 4', 'Guide 3', 'Guide 2', 'Guide 1'])
  assert.equal((await s.admin('discovery')).counts.englishArticles, 4)
  for (let i = 1; i <= 5; i++) {
    assert.equal(html.includes('/en/help/note-' + i), i > 1 && i < 5)
    assert.equal((await read(s, '/llms.txt')).includes('/en/help/note-' + i), i < 5)
  }
})
