import assert from 'node:assert/strict'
import test from 'node:test'
import { error, local, merchant, store } from './shop-fixture.js'

const input = (data) => ({
  slug: 'field-guide', category: '授权码', title: '选择合适的版本', description: '确认版本与操作系统。\n其次检查适用地区。',
  enTitle: 'Choosing a version', enDescription: 'Check the supported platform and region before ordering.',
  rank: 2, published: true, version: 0, ...data,
})
const route = '/api/admin/categories'
const path = '/c/field-guide'
const en = '/en' + path
const post = (s, data) => s.request(route, input(data), 'admin')
const save = (s, data) => s.admin('categories', input(data))
async function setup(t) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ codes: ['FIRST-SECRET'], instructions: 'SENSITIVE-GUIDE' }) }))
  return { s, id }
}
async function translate(s, id) {
  const p = (await s.dash()).products.find((v) => v.id === id)
  return s.admin('english', {
    id, productVersion: p.version, version: 0, enabled: true, name: 'Field guide',
    description: 'Professional copy', category: 'License', variant: '', seoTitle: '', seoDescription: '',
  })
}
const read = async (s, path, status = 200) => {
  const res = await s.request(path)
  assert.equal(res.status, status, path)
  if (status === 404) assert.match(res.headers.get('x-robots-tag'), /noindex/)
  return res.text()
}
const schema = (text) => JSON.parse(text.match(/id="store-schema"[^>]*>(.*?)<\/script>/s)[1])

test('category guides combine editorial content and real product offers in both languages, without buyer scripts', async (t) => {
  const { s, id } = await setup(t)
  const extra = await s.admin('product', local({ name: '暂未翻译', codes: ['SECOND-SECRET'] }))
  const hidden = await s.admin('product', local({ name: '尚未上架', active: false, codes: [] }))
  const another = await s.admin('product', local({ name: '其他分类', category: '其他', codes: [] }))
  assert.deepEqual(await save(s), { ok: true, slug: 'field-guide', version: 1 })
  await read(s, en, 404)
  assert.doesNotMatch(await read(s, path), /hreflang|Choosing/)
  await translate(s, id)
  const { availability } = await s.admin('categories')
  assert.deepEqual(availability.find((item) => item.category === '授权码'), { category: '授权码', count: 2, englishCount: 1 })
  assert.deepEqual(availability.find((item) => item.category === '其他'), { category: '其他', count: 1, englishCount: 0 })
  const search = await s.admin('discovery')
  assert.equal(search.counts.categories, 2)
  assert.deepEqual(search.pages.slice(-2).map((p) => [p.kind, p.path]), [['category', path], ['en_category', en]])
  const [item] = (await s.admin('categories')).items
  assert.deepEqual([item.count, item.englishCount], [2, 1])
  for (const [p, root, n] of [[path, '/', 2], [en, '/en/', 1]]) {
    const html = await read(s, p + '?unused=not-canonical')
    const data = schema(html)
    assert.equal(data['@type'], 'CollectionPage')
    assert.equal(data.url, s.origin + p)
    assert.equal(data.inLanguage, p === en ? 'en' : 'zh-Hans')
    assert.equal(data.mainEntity.numberOfItems, n)
    assert.equal(data.breadcrumb.itemListElement[0].item, s.origin + root)
    assert.deepEqual(data.mainEntity.itemListElement.map((a) => a.item.offers.price), Array(n).fill('5.25'))
    assert.ok(html.includes('href="' + root + 'p/' + id + '"'))
    assert.ok(html.includes('rel="canonical" href="' + data.url + '"'))
    assert.ok(html.includes('hreflang="en" href="' + s.origin + en + '"'))
    assert.ok(html.includes('hreflang="zh-Hans" href="' + s.origin + path + '"'))
    assert.equal(html.includes(extra.id), p !== en)
    assert.ok(!html.includes(another.id) && !html.includes(hidden.id))
    assert.doesNotMatch(html, /not-canonical|SENSITIVE-GUIDE|FIRST-SECRET|SECOND-SECRET|store-data|type="module"/)
    assert.ok((await read(s, root)).includes('href="' + p + '"'))
    assert.ok((await read(s, root + 'p/' + id)).includes('href="' + p + '"'))
    assert.ok((await read(s, '/sitemap.xml')).includes(s.origin + p + '</loc>'))
    assert.ok((await read(s, '/llms.txt')).includes('(' + s.origin + p + ')'))
  }
  assert.doesNotMatch(await read(s, '/p/' + another.id), /store-categories/)
})

test('drafts, recategorization, pauses, stale translations and hidden stock do not advertise retired links', async (t) => {
  const { s, id } = await setup(t)
  await translate(s, id)
  await save(s, { published: false })
  await read(s, path, 404)
  assert.doesNotMatch(await read(s, '/llms.txt'), /Choosing/)
  await save(s, { version: 1 })
  await read(s, en)
  await s.admin('shop', merchant({ open: false }))
  await read(s, path, 404)
  await read(s, en, 404)
  assert.doesNotMatch(await read(s, '/sitemap.xml'), /\/c\//)
  await s.admin('shop', merchant())
  const edit = (data) => s.admin('product', local({ id, codes: [], ...data }))
  await edit({ stockDisplay: 'hidden', price: '2.789' })
  assert.equal(schema(await read(s, en)).mainEntity.itemListElement[0].item.offers.price, '2.789')
  await edit({ name: '新版' })
  await read(s, en, 404)
  assert.doesNotMatch(await read(s, path), /hreflang/)
  await edit({ category: '新分类' })
  await read(s, path, 404)
  assert.doesNotMatch(await read(s, '/sitemap.xml'), /\/c\//)
  await error(post(s, { version: 2 }), 409, 'conflict')
  await save(s, { version: 2, published: false })
  await save(s, { version: 3, category: '新分类' })
  await read(s, path)
  await edit({ category: '新分类', active: false })
  await read(s, path, 404)
  await edit({ category: '新分类', active: true })
  await read(s, path)
  s.options.demo = true
  await read(s, path, 404)
  await error(post(s, {}), 403, 'demo_only')
})

test('owner-only versioned publishing blocks invalid paths, private text, conflicts and duplicate category pages', async (t) => {
  const { s } = await setup(t)
  await error(s.request(route), 401, 'unauthorized')
  await error(s.request(route, input()), 401, 'unauthorized')
  await error(s.request(route + '?all=1', undefined, 'admin'), 400, 'bad_request')
  for (const data of [
    { slug: 'UP' }, { slug: 'url/changed' }, { slug: 'new--path' }, { slug: 'x'.repeat(65) },
    { description: 'x'.repeat(801) }, { title: 't'.repeat(81) }, { enTitle: '' }, { enDescription: '' },
    { enDescription: '只有中文' }, { category: '' }, { rank: -1 }, { rank: 10000 }, { extra: 'value' },
    { version: -1 }, { published: 1 }, { description: '<b>title' }, { enDescription: 'Visit https://example.com' },
    { title: 'admin_' + 'f'.repeat(64) }, { description: 'VIP-' + '0'.repeat(20) }, { description: '/order/123' },
  ]) await error(post(s, data), 400, 'invalid_category')
  await error(post(s, { category: '未知分类' }), 409, 'conflict')
  const saved = await Promise.all([post(s), post(s, { title: '另一次编辑' })])
  assert.deepEqual(saved.map((r) => r.status).sort(), [200, 409])
  await error(post(s, { slug: 'copy' }), 409, 'conflict')
  await s.admin('product', local({ category: '第二类', codes: [] }))
  await save(s, { slug: 'second', category: '第二类', rank: 8, enTitle: '', enDescription: '' })
  await error(post(s, { version: 1, category: '第二类' }), 409, 'conflict')
  assert.deepEqual((await s.admin('categories')).items.map((p) => p.slug), ['second', 'field-guide'])
  const html = await read(s, '/')
  assert.ok(html.indexOf('/c/second') < html.indexOf(path))
  await save(s, { version: 1, title: '新版' })
  await error(post(s, { version: 1 }), 409, 'conflict')
  for (const p of ['/c/', '/c/field-guide/', '/en/c/second', '/c/a--b', '/c/A', '/en/c/123', '/c/' + 'a'.repeat(65)])
    await read(s, p, 404)
})

test('fifty full category introductions stay ordered, editable and capped', async (t) => {
  const { s } = await setup(t)
  const data = (i) => ({
    slug: 'series-' + i, category: '系列' + i, rank: i,
    title: '系列 ' + i, description: '文'.repeat(800), enDescription: 'X'.repeat(800),
  })
  for (let i = 0; i <= 50; i++) {
    await s.admin('product', local({ name: '指南 ' + i, category: data(i).category, codes: [] }))
    if (i < 50) await save(s, data(i))
  }
  await error(post(s, data(50)), 409, 'shop_limit')
  const report = await s.admin('discovery')
  assert.equal(report.counts.categories, 50)
  assert.equal(report.pages.at(-50).path, '/c/series-49')
  assert.equal(report.pages.at(-1).path, '/c/series-0')
  await save(s, { ...data(0), version: 1, published: false })
  assert.equal((await s.admin('discovery')).counts.categories, 49)
  await read(s, '/c/series-0', 404)
  await save(s, { ...data(0), category: data(50).category, version: 2 })
  assert.match(await read(s, '/c/series-0'), /指南 50/)
})
