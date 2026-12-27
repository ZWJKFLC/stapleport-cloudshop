import assert from 'node:assert/strict'
import test from 'node:test'
import { tables } from '../migrations/0001.js'
import { fromVersionOne } from '../migrations/upgrade.js'
import { publicEnglishArticles } from '../src/article-english.js'
import { one, sql, tag } from '../src/basic.js'
import { error, local, merchant, proof, store } from './shop-fixture.js'

const endpoint = '/api/admin/article-english'
const read = (s, slug) => s.admin('article-english/' + slug)
const post = (s, data) => s.request(endpoint, data, 'admin')
const save = (s, data) => s.admin('article-english', data)
const original = (changes) => ({
  slug: 'delivery', kind: 'guide', published: true, title: '原文标题', summary: '原文摘要', body: '原文正文', ...changes,
})
const article = (s, changes) => s.admin('articles', original(changes))
const translation = ({ slug, version }, changes) => ({
  slug, articleVersion: version, version: 0, enabled: true,
  title: 'Delivery guide', summary: 'How to get your code', body: 'Open your receipt.\n\nSelect your order.', ...changes,
})
async function live(s, options, shop = { open: true }) {
  const rows = await publicEnglishArticles({ db: s.env.DB, demo: s.options.demo }, shop, options)
  return rows.map((row) => ({ ...row }))
}
async function translateProduct(s, id, changes) {
  const product = (await s.dash()).products.find((p) => p.id === id)
  const existing = (await s.admin('english')).items.find((p) => p.id === id)
  return s.admin('english', {
    id, productVersion: product.version, version: existing?.version ?? 0, enabled: true,
    name: 'Handbook', category: 'Books', variant: '', description: 'A digital handbook.',
    seoTitle: '', seoDescription: '', ...changes,
  })
}

test('article translations require an owner, a published source to enable and an explicit review after withdrawal', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  await translateProduct(s, id)
  const draft = await article(s, { published: false })
  const { slug } = draft
  const path = endpoint + '/' + slug
  const input = translation(draft)
  await error(s.request(path), 401, 'unauthorized')
  await error(s.request(endpoint, input), 401, 'unauthorized')
  await error(s.request(endpoint + '/missing', undefined, 'admin'), 404, 'not_found')
  await error(post(s, input), 409, 'conflict')
  const source = (await s.admin('articles/' + slug)).article
  assert.deepEqual(await read(s, slug), { article: source, translation: null, available: false })
  const saved = await save(s, { ...input, enabled: false })
  assert.ok(saved.version > 0)
  assert.deepEqual(saved, { ok: true, version: saved.version })
  const published = await article(s, { version: draft.version })
  await error(post(s, { ...input, version: saved.version }), 409, 'conflict')
  assert.equal((await read(s, slug)).available, true)
  assert.deepEqual(await live(s), [])
  const current = await save(s, translation(published, { version: saved.version }))
  assert.equal((await live(s)).length, 1)
  const withdrawn = await article(s, { version: published.version, published: false })
  assert.deepEqual(await live(s), [])
  const restored = await article(s, { version: withdrawn.version })
  const state = await read(s, slug)
  assert.equal(state.available, true)
  assert.ok(state.translation.version > current.version)
  assert.deepEqual(state.translation, { ...translation(restored), version: state.translation.version, stale: true })
  assert.deepEqual(await live(s), [])
  await error(post(s, translation(restored, { version: current.version })), 409, 'conflict')
  await save(s, translation(restored, { version: state.translation.version }))
  assert.equal((await live(s)).length, 1)
  s.options.demo = true
  assert.deepEqual(await live(s), [])
  await error(s.request(path, undefined, 'admin'), 404, 'not_found')
  await error(post(s, input), 403, 'demo_only')
})

test('one concurrent save wins and each material source edit invalidates both old write guards atomically', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  await translateProduct(s, id)
  let source = await article(s)
  const { slug } = source
  const input = translation(source)
  const race = await Promise.all([post(s, input), post(s, { ...input, title: 'Other guide' })])
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409])
  let state = await read(s, slug)
  const db = s.env.DB
  await assert.rejects(db.batch([
    sql(db, 'UPDATE shop_articles SET title=?,updated=updated+1 WHERE slug=?', '未提交', slug),
    sql(db, "UPDATE shop_articles SET kind='invalid' WHERE slug=?", slug),
  ]), /CHECK constraint/)
  assert.deepEqual(await read(s, slug), state)
  source = await article(s, { version: source.version })
  assert.deepEqual((await read(s, slug)).translation, { ...state.translation, articleVersion: source.version })
  await error(post(s, { ...input, version: state.translation.version }), 409, 'conflict')
  assert.equal((await live(s)).length, 1)
  const edits = {}
  for (const change of [
    { kind: 'notice' }, { title: '新标题' }, { summary: '新摘要' }, { body: '新正文' }, { productId: id }, { productId: null },
  ]) {
    Object.assign(edits, change)
    const before = state.translation.version
    const updated = await article(s, { ...edits, version: source.version })
    const stale = (await read(s, slug)).translation
    assert.ok(stale.stale && stale.version > before)
    assert.deepEqual(await live(s, { slug }), [])
    await error(post(s, translation(updated, { version: before })), 409, 'conflict')
    await error(post(s, translation(source, { version: stale.version })), 409, 'conflict')
    await save(s, translation(updated, { version: stale.version }))
    source = updated
    state = await read(s, slug)
    assert.equal(state.translation.stale, false)
    assert.equal((await live(s, { slug }))[0].productId, edits.productId ?? null)
  }
})

test('shop status and the exact translated SKU control visibility without expiring reviewed article text', async (t) => {
  const s = await store(t)
  const small = local({ group: '手册', variant: '小' })
  const { id } = await s.open(merchant({ firstProduct: small, open: false }))
  const other = await s.admin('product', local({ group: '手册', variant: '大', codes: ['B'] }))
  const manual = await s.admin('product', local({ fulfillment: 'manual', codes: [], capacity: 2 }))
  const general = await article(s, { slug: 'general' })
  const linked = await article(s, { productId: id })
  const unavailable = await article(s, { slug: 'manual', productId: manual.id })
  for (const source of [general, linked, unavailable]) await save(s, translation(source))
  const check = async (global, specific) => {
    assert.deepEqual((await live(s)).map((row) => row.slug).sort(), [
      ...(specific ? ['delivery'] : []), ...(global ? ['general'] : []),
    ])
    for (const [slug, expected] of [['delivery', specific], ['general', global], ['manual', false]]) {
      const state = await read(s, slug)
      assert.equal(state.available, expected)
      assert.equal(state.translation.stale, false)
      assert.equal((await live(s, { slug })).length, +expected)
    }
  }
  await translateProduct(s, other.id, { variant: 'Large' })
  await check(false, false)
  await s.admin('shop', merchant())
  await check(true, false)
  await translateProduct(s, id, { variant: 'Small' })
  await check(true, true)
  assert.deepEqual(await live(s, {}, { open: false }), [])
  const edit = (changes) => s.admin('product', { ...small, id, codes: [], ...changes })
  await edit({ active: false })
  await check(true, false)
  await edit({ active: true })
  await check(true, true)
  await edit({ description: '规格已更新' })
  await check(true, false)
  await translateProduct(s, other.id, { variant: 'Large', enabled: false })
  await sql(s.env.DB, `INSERT INTO product_english(product,revision,enabled,body)
    SELECT ?,1,1,body FROM product_english WHERE product=?`, manual.id, id).run()
  await check(false, false)
  await translateProduct(s, id, { variant: 'Small' })
  await check(true, true)
})

test('public rows use English dates and text only, with one bounded query for a directory or detail', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  await translateProduct(s, id)
  const first = await article(s, { productId: id })
  const second = await article(s, { slug: 'faq', kind: 'faq' })
  const input = translation(first, { summary: '', body: 'Use your receipt.\r\n' + 'a'.repeat(200) })
  const draft = await save(s, { ...input, enabled: false })
  s.sim.step()
  const published = await save(s, { ...input, version: draft.version })
  await save(s, translation(second))
  const { slug } = first
  const printed = input.body.replace('\r\n', '\n')
  const card = {
    slug, kind: 'guide', title: input.title, summary: printed.slice(0, 180), productId: id,
    publishedAt: published.version, version: published.version,
  }
  const db = s.env.DB
  let queries = 0
  const counted = { prepare(q) { queries++; return db.prepare(q) } }
  const directory = await publicEnglishArticles({ db: counted }, { open: true })
  assert.equal(queries, 1)
  assert.deepEqual(directory.map((entry) => entry.slug), [slug, second.slug])
  assert.deepEqual({ ...directory[0] }, card)
  assert.deepEqual(await live(s, { slug: null, limit: 1 }), [card])
  assert.deepEqual(await live(s, { slug: undefined, limit: 1 }), [card])
  assert.deepEqual(await live(s, { slug }), [{ ...card, body: printed }])
  for (const invalid of ['', 'bad--slug', 'a'.repeat(65), '/admin', 0]) {
    assert.deepEqual(await live(s, { slug: invalid }), [])
  }
  assert.deepEqual(await live(s, { limit: 0 }), [])
  s.sim.step()
  const disabled = await save(s, { ...input, enabled: false, version: published.version })
  assert.deepEqual(await live(s, { slug }), [])
  assert.deepEqual((await live(s)).map((row) => row.slug), [second.slug])
  s.sim.step()
  const edited = await save(s, { ...input, version: disabled.version, summary: 'Updated summary' })
  assert.deepEqual(await live(s, { limit: 1 }), [{ ...card, version: edited.version, summary: 'Updated summary' }])
})

test('the API requires exactly seven bounded fields and applies the source article privacy rules', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const input = translation(await article(s))
  const path = endpoint + '/' + input.slug
  await error(s.request(path + '?extra=1', undefined, 'admin'), 400, 'bad_request')
  await error(s.request(endpoint, undefined, 'admin'), 405, 'method_not_allowed')
  await error(s.request(path, input, 'admin'), 405, 'method_not_allowed')
  for (const patch of [
    { slug: 'bad--slug' }, { slug: 'A' }, { slug: 'a'.repeat(65) }, { enabled: 1 },
    { version: '0' }, { version: -1 }, { articleVersion: null }, { articleVersion: 1.5 },
    { title: '' }, { title: '只有中文' }, { title: 'A'.repeat(81) }, { summary: 'A'.repeat(181) },
    { body: ' ' }, { body: '仅含中文 123' }, { body: 'A'.repeat(6001) }, { summary: null },
    { summary: undefined }, { stale: false }, { title: 'x\u202ey' },
  ]) await error(post(s, { ...input, ...patch }), 400, 'invalid_translation')
  for (const patch of [
    { title: 'A\nB' }, { summary: '<script>' }, { body: 'Go to https://example.test' }, { title: 'Link ／／example.test' },
    { body: proof() }, { body: s.key }, { summary: s.env.SHOP_KEY }, { body: 'Go to /api/orders' },
  ]) await error(post(s, { ...input, ...patch }), 400, 'invalid_article_text')
  assert.equal((await read(s, input.slug)).translation, null)
  const max = { ...input, title: 'A'.repeat(80), summary: 'B'.repeat(180), body: 'C'.repeat(6000) }
  const { version } = await save(s, max)
  assert.deepEqual((await read(s, input.slug)).translation, { ...max, version, stale: false })
  assert.deepEqual(await live(s), [])
})

test('version one upgrades atomically and public English directories cannot exceed 200 articles', async (t) => {
  const s = await store(t)
  const db = s.env.DB
  const fingerprint = await tag({ env: s.env }, 'schema', 'v1')
  await db.batch([
    ...tables.map((q) => sql(db, q)),
    sql(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,1,?)', fingerprint),
  ])
  assert.deepEqual(await live(s), [])
  await assert.rejects(db.batch([
    ...fromVersionOne.map((q) => sql(db, q)),
    sql(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,2,?)', fingerprint),
  ]), /UNIQUE constraint/)
  assert.equal(await one(db, "SELECT name FROM sqlite_master WHERE name='article_english'"), null)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  assert.equal((await one(db, 'SELECT version FROM app_meta WHERE id=1')).version, 2)
  await translateProduct(s, id)
  await db.batch([
    sql(db, `WITH RECURSIVE entries(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM entries WHERE n<201)
      INSERT INTO shop_articles(slug,kind,title,summary,body,published,published_at,updated)
      SELECT 'post-'||n,'guide','标题','','正文',1,n,n FROM entries`),
    sql(db, `INSERT INTO article_english(slug,title,summary,body,enabled,published_at,updated)
      SELECT slug,'Guide','','Body',1,updated,updated FROM shop_articles`),
  ])
  const list = await live(s, { limit: 1000 })
  assert.equal(list.length, 200)
  assert.equal(list[0].slug, 'post-201')
  assert.equal(list.at(-1).slug, 'post-2')
  await sql(db, "UPDATE shop_articles SET published=0 WHERE slug='post-201'").run()
  assert.equal((await read(s, 'post-201')).translation.stale, true)
  assert.equal((await live(s))[0].slug, 'post-200')
})
