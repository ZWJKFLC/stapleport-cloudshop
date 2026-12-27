import assert from 'node:assert/strict'
import test from 'node:test'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'

const source = (extra) => local({ description: '仅中文说明', ...extra })
const product = async (s, id) => (await s.dash()).products.find((p) => p.id === id)
const entry = async (s, id, extra) => ({
  id, productVersion: (await product(s, id)).version, version: 0, enabled: true,
  name: 'Orchard', category: 'Print', variant: '', description: 'A field guide for spring.',
  seoTitle: 'Orchard handbook', seoDescription: 'A seasonal guide to your orchard.', ...extra,
})
const get = async (s, path, status = 200) => {
  const r = await s.request(path)
  const text = await r.text()
  assert.equal(r.status, status, path + ': ' + text.slice(0, 120))
  if (status === 404) assert.match(r.headers.get('x-robots-tag'), /noindex/)
  return text
}
const list = async (s) => (await s.admin('english')).items
const schema = (html) => JSON.parse(html.match(/id="store-schema"[^>]*>(.*?)<\/script>/s)[1])

test('unpublished and disabled translations stay private and never create phantom search URLs', async (t) => {
  const s = await store(t)
  await get(s, '/en/', 404)
  const { id } = await s.open(merchant({ firstProduct: source() }))
  const draft = await entry(s, id, { enabled: false })
  await error(s.request('/api/admin/english'), 401, 'unauthorized')
  await error(s.request('/api/admin/english', draft), 401, 'unauthorized')
  await error(s.request('/api/admin/english?search=1', undefined, 'admin'), 400, 'bad_request')
  assert.deepEqual(await s.admin('english', draft), { ok: true, version: 1 })
  assert.equal((await list(s))[0].name, 'Orchard')
  for (const path of ['/', '/p/' + id, '/sitemap.xml', '/llms.txt', '/api/shop']) {
    assert.doesNotMatch(await get(s, path), /Orchard|hreflang|\/en\//)
  }
  for (const path of ['/en', '/en/', '/en/p/' + id, '/en/admin', '/en/basket', '/en/llms.txt',
    '/en/help/', '/en/p/no', '/en/p/' + id + '/', '/en/sitemap.xml']) await get(s, path, 404)
  await s.admin('english', await entry(s, id, { version: 1 }))
  await get(s, '/en/')
  await s.admin('english', await entry(s, id, { version: 2, enabled: false }))
  await get(s, '/en/p/' + id, 404)
  assert.doesNotMatch(await get(s, '/sitemap.xml'), /\/en\//)
})

test('reciprocal alternates, clean canonical URLs, SSR and discovery share the same public bilingual catalogue', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: source({ instructions: 'ONLY-AFTER-SALE' }) }))
  const p = '/p/' + id
  await s.admin('english', await entry(s, id, { description: 'Keep <sun> & rain.\nPrune gently.' }))
  const urls = ['/', p, '/en/', '/en' + p]
  const cms = await s.admin('discovery')
  assert.deepEqual(cms.counts, { products: 1, articles: 0, english: 1, sitemap: 4 })
  assert.deepEqual(cms.pages.map((a) => a.kind), ['home', 'product', 'en_home', 'en_product'])
  assert.deepEqual(cms.pages.map((a) => a.path), urls)
  const map = await get(s, '/sitemap.xml')
  const summary = await get(s, '/llms.txt')
  assert.match(summary, /Orchard/)
  assert.deepEqual([...map.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]), urls.map((a) => s.origin + a))
  for (const path of urls) {
    const html = await get(s, path + '?h=private-tracker')
    const en = path.startsWith('/en/')
    const zh = en ? path.slice(3) : path
    assert.ok(html.includes('<html lang="' + (en ? 'en' : 'zh-Hans') + '"'))
    assert.ok(html.includes('rel="canonical" href="' + s.origin + path + '"'))
    assert.ok(html.includes('data-bilingual="1"'))
    assert.equal(schema(html).url, s.origin + path)
    for (const lang of ['zh-Hans', 'en', 'x-default']) {
      const target = s.origin + (lang === 'en' ? '/en' : '') + zh
      assert.ok(html.includes('rel="alternate" hreflang="' + lang + '" href="' + target + '"'))
    }
    assert.ok(summary.includes(s.origin + path))
    assert.doesNotMatch(html + summary + map, /private-tracker|SEA-LICENSE|ONLY-AFTER-SALE|<sun>/)
    if (en) {
      assert.match(html, /Orchard/)
      assert.doesNotMatch(html, /仅中文说明/)
    } else {
      assert.doesNotMatch(html, /Orchard/)
    }
  }
  assert.match(await get(s, '/en' + p), /Keep &lt;sun&gt; &amp; rain/)
  assert.doesNotMatch(await get(s, '/api/shop'), /Orchard/)
})

test('a translated variant never substitutes a sibling and no hidden SKU is advertised', async (t) => {
  const s = await store(t)
  const variant = (v, extra) => source({ group: 'Atlas', variant: v, codes: [v], ...extra })
  const { id } = await s.open(merchant({ firstProduct: variant('小') }))
  const { id: alt } = await s.admin('product', variant('大'))
  await s.admin('english', await entry(s, id, { variant: 'Small' }))
  await get(s, '/en/p/' + alt, 404)
  assert.doesNotMatch(await get(s, '/p/' + alt), /hreflang/)
  assert.ok(!(await get(s, '/en/p/' + id)).includes(alt))
  await s.admin('english', await entry(s, alt, { variant: 'Large' }))
  assert.match(await get(s, '/en/p/' + id), /Large/)
  await s.admin('product', variant('大', { id: alt, active: false, codes: [] }))
  await get(s, '/en/p/' + alt, 404)
  assert.ok(!(await get(s, '/en/')).includes(alt))
  await s.admin('product', variant('小改', { id, codes: [] }))
  assert.equal((await list(s)).find((p) => p.id === id).stale, true)
  await get(s, '/en/', 404)
})

test('one versioned save wins, source changes need review, live pricing and delivered stock stay shared', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: source() }))
  const post = (input) => s.request('/api/admin/english', input, 'admin')
  const first = await entry(s, id)
  const others = await Promise.all([post(first), post({ ...first, name: 'Orchard 2' })])
  assert.deepEqual(others.map((x) => x.status).sort(), [200, 409])
  const second = await entry(s, id, { version: 1 })
  await error(post({ ...second, version: 0 }), 409, 'conflict')
  const change = (data) => s.admin('product', source({ id, codes: [], ...data }))
  await change({ price: '6.25' })
  await error(post(second), 409, 'conflict')
  const page = '/en/p/' + id
  assert.equal(schema(await get(s, page)).offers.price, '6.25')
  await change({ price: '6.25', description: '更新后的商品承诺' })
  await get(s, page, 404)
  assert.doesNotMatch(await get(s, '/llms.txt'), /Orchard/)
  const [stale] = await list(s)
  assert.equal(stale.stale, true)
  assert.equal(stale.version, 2)
  await s.admin('english', await entry(s, id, { version: stale.version, description: 'Updated.' }))
  assert.match(await get(s, page), /Updated\./)
  const p = await product(s, id)
  const buyers = [proof(), proof()]
  const pages = await Promise.all([page, '/p/' + id].map((url) => get(s, url)))
  const responses = await Promise.all(pages.map((html, i) => {
    const sku = JSON.parse(html.match(/id="store-data"[^>]*>(.*?)<\/script>/s)[1]).products[0]
    assert.equal(sku.version, p.version)
    return s.request('/api/orders', purchase(sku.id, { price: schema(html).offers.price, version: sku.version }), buyers[i])
  }))
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  const index = responses.findIndex((r) => r.status === 200)
  const buyer = buyers[index]
  await error(responses[1 - index], 409, 'out_of_stock')
  const { order } = await responses[index].json()
  assert.equal(s.sim.records.size, 1)
  assert.match(schema(await get(s, page)).offers.availability, /OutOfStock/)
  assert.match(schema(await get(s, '/p/' + id)).offers.availability, /OutOfStock/)
  s.sim.fund(order.address)
  s.sim.step()
  assert.equal((await s.refresh(buyer)).state, 'delivered')
  assert.equal((await product(s, id)).sold, 1)
})

test('English metadata is bounded, rejects mismatched variants, and excludes manual items and demo pages', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: source() }))
  const input = await entry(s, id)
  const save = (extra) => s.request('/api/admin/english', { ...input, ...extra }, 'admin')
  for (const bad of [{ name: '' }, { name: 'x\n' + 'y' }, { description: '中文' }, { name: 'a'.repeat(81) },
    { description: 'a'.repeat(801) }, { category: 'x'.repeat(33) }, { seoTitle: 'x'.repeat(81) },
    { seoDescription: 'x'.repeat(181) }, { variant: 'x'.repeat(33) }, { enabled: 1 },
    { arbitrary: 'data' }, { description: 'test\u202E' }]) await error(save(bad), 400, 'invalid_translation')
  await error(save({ variant: 'Basic' }), 409, 'conflict')
  assert.equal((await product(s, id)).version, input.productVersion)
  const manual = await s.admin('product', source({ fulfillment: 'manual', codes: [], capacity: 2 }))
  await error(save(await entry(s, manual.id)), 409, 'conflict')
  assert.deepEqual(await list(s), [])
  await s.admin('english', input)
  s.options.demo = true
  await get(s, '/en/p/' + id, 404)
  assert.doesNotMatch(await get(s, '/sitemap.xml'), /\/en\//)
  await error(save(input), 403, 'demo_only')
})
