import test from 'node:test'
import assert from 'node:assert/strict'
import { legacyPath } from '../public/admin/legacy-path.js'
import { error, local, merchant, store } from './shop-fixture.js'

const api = '/api/admin/redirects'
const details = (productId, path = '/buy/17', version = 0, enabled = true) => ({ path, productId, version, enabled })
async function setup(t) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ instructions: 'PRIVATE' }) }))
  return { id, s }
}

test('only old product pages are accepted, with a single URL decoding pass, case preserved and normalized text', () => {
  assert.equal(legacyPath('/buy/12345678901234567890'), '/buy/12345678901234567890')
  assert.equal(legacyPath('/products/中文-1.2_guide'), '/products/中文-1.2_guide')
  assert.equal(legacyPath('/products/Cafe%CC%81'), '/products/Café')
  assert.equal(legacyPath('/products/Hello-9'), '/products/Hello-9')
  for (const path of [
    null, [], 15, '/buy/0', '/buy/001', '/buy/123456789012345678901', '/buy/2/', '/buy/-1',
    '/admin', '/order/o_123', '/api/shop', '/products', '/products/', '/products/..', '/products/#code',
    'https://example.org/products/example', '//example.org', '/products/hello?name=x', '/products/a%2Fb',
    '/products/%252f', '/products/%GG', '/products/a%09b', '/products/a\u202eb', '/products/' + 'x'.repeat(97),
  ]) assert.equal(legacyPath(path), null)
})

test('GET and HEAD return a single private, query-free 301, with only the destination in discovery files', async (t) => {
  const { s, id } = await setup(t)
  const dest = '/p/' + id
  for (const path of ['/buy/17', '/products/试用-1', '/products/Cafe%CC%81']) {
    assert.deepEqual(await s.admin('redirects', details(id, path)), { ok: true, version: 1 })
    for (const method of ['GET', 'HEAD']) {
      const response = await s.send(new Request(s.origin + path + '?ignored=1', { method }))
      assert.equal(response.status, 301)
      assert.equal(response.headers.get('location'), dest)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(await response.text(), '')
    }
  }
  assert.equal((await s.request('/products/Café')).headers.get('location'), dest)
  const canonical = await s.request(dest)
  assert.equal(canonical.status, 200)
  assert((await canonical.text()).includes('rel="canonical" href="' + s.origin + dest + '"'))
  for (const path of ['/sitemap.xml', '/llms.txt']) {
    const body = await (await s.request(path)).text()
    assert(body.includes(dest))
    assert(!body.includes('/buy/') && !body.includes('/products/') && !body.includes('PRIVATE'))
  }
  await error(s.request('/buy/17', {}), 405, 'method_not_allowed')
  const { rules } = await s.admin('redirects')
  assert.equal(rules.length, 3)
  assert.deepEqual(rules[0], details(id, '/products/Café', 1))
})

test('a hidden destination, paused rule and unknown old paths return a private 404, with safe versioned edits', async (t) => {
  const { s, id } = await setup(t)
  const other = (await s.admin('product', local({ active: false, codes: ['SECOND'] }))).id
  const old = '/buy/1'
  const post = (rule) => s.request(api, rule, 'admin')
  await error(post(details(other, old)), 409, 'conflict')
  await s.admin('redirects', details(other, old, 0, false))
  await error(post(details(id, old)), 409, 'conflict')
  const missing = async (path) => {
    const response = await s.request(path)
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('location'), null)
    assert.match(response.headers.get('x-robots-tag'), /noindex/)
  }
  for (const path of [old, '/buy/2', '/products/%2F', '/products/missing']) await missing(path)
  const results = await Promise.all([1, 2].map(() => post(details(id, old, 1))))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  assert.equal((await s.request(old)).status, 301)
  await s.admin('product', local({ id, active: false, codes: [] }))
  await missing(old)
  await s.admin('product', local({ id, active: true, codes: [] }))
  assert.equal((await s.request(old)).status, 301)
  await s.admin('redirects', details(id, old, 2, false))
  await missing(old)
})

test('only the owner can edit mappings, the demo and unconfigured shops never redirect, and the cap preserves edits', async (t) => {
  const fresh = await store(t)
  assert.equal((await fresh.request('/buy/5')).status, 404)
  const { s, id } = await setup(t)
  const rule = details(id)
  await error(s.request(api, rule), 401, 'unauthorized')
  await error(s.request(api), 401, 'unauthorized')
  await error(s.request(api + '?a', undefined, 'admin'), 400, 'bad_request')
  for (const input of [
    { path: '/api/shop' }, { productId: 'https://outside.example' }, { enabled: 1 }, { version: -1 },
  ]) await error(s.request(api, { ...rule, ...input }, 'admin'), 400, 'bad_request')
  for (let i = 1; i <= 400; ++i) await s.admin('redirects', details(id, '/buy/' + i))
  await error(s.request(api, details(id, '/buy/401'), 'admin'), 409, 'shop_limit')
  assert.equal((await s.admin('redirects', details(id, '/buy/17', 1, false))).version, 2)
  assert.equal((await s.admin('redirects')).rules.length, 400)
  s.options.demo = true
  assert.equal((await s.request('/buy/5')).status, 404)
  await error(s.request(api, rule, 'admin'), 403, 'demo_only')
})

test('bulk rules validate once per normalized path with no writes on a stale, hidden or missing target', async (t) => {
  const { s, id } = await setup(t)
  const hidden = (await s.admin('product', local({ active: false, codes: ['NOT-PUBLISHED'] }))).id
  const newRule = details(id, '/products/Cafe%CC%81')
  const request = (rules, extra) => s.request(api + '/bulk', { rules, ...extra }, 'admin')
  await error(s.request(api + '/bulk', { rules: [newRule] }), 401, 'unauthorized')
  await error(s.request(api + '/bulk', undefined, 'admin'), 405, 'method_not_allowed')
  for (const rules of [
    [], {}, [null], [newRule, details(id, '/products/Café')], [newRule, { ...newRule, path: '/admin' }],
    [{ ...newRule, enabled: 1 }], [{ ...newRule, version: null }], [{ ...newRule, active: false }],
    Array.from({ length: 401 }, (_, i) => details(id, '/buy/' + (i + 1))),
  ]) await error(request(rules), 400, 'bad_request')
  await error(request([newRule], { path: 'extra' }), 400, 'bad_request')
  for (const other of [details(hidden), details('p_' + '0'.repeat(32)), details(id, '/buy/3', 1)])
    await error(request([newRule, other]), 409, 'conflict')
  assert.deepEqual((await s.admin('redirects')).rules, [])
  const initial = [newRule, details(hidden, '/buy/17', 0, false)]
  assert.deepEqual(await s.admin('redirects/bulk', { rules: initial }), { ok: true, updated: 2 })
  await error(request(initial), 409, 'conflict')
  const save = () => request([details(id, '/products/Café', 1, false), details(id, '/buy/17', 1), details(id, '/buy/19')])
  assert.deepEqual((await Promise.all([save(), save()])).map((r) => r.status).sort(), [200, 409])
  await error(request([details(id, '/buy/20'), details(id, '/buy/17', 2, false), details(id, '/buy/19', 0)]), 409, 'conflict')
  const { rules } = await s.admin('redirects')
  assert.equal(rules.length, 3)
  assert.deepEqual(rules.find((r) => r.path === '/buy/17'), details(id, '/buy/17', 2))
  assert.deepEqual(rules.find((r) => r.path === '/products/Café'), details(id, '/products/Café', 2, false))
  assert.equal((await s.request('/products/Café')).status, 404)
  assert.equal((await s.request('/buy/17')).headers.get('location'), '/p/' + id)
  assert.equal((await s.request('/buy/20')).status, 404)
})

test('bulk migrations support 400 long Unicode paths, updates at capacity and rollback on overflow', async (t) => {
  const { s, id } = await setup(t)
  const rules = Array.from({ length: 400 }, (_, i) => details(id, '/products/' + '𠀁'.repeat(93) + i))
  const submit = (rules) => s.admin('redirects/bulk', { rules })
  assert.deepEqual(await submit(rules.slice(0, -1)), { ok: true, updated: 399 })
  const edit = { ...rules[0], version: 1, enabled: false }
  await error(s.request(api + '/bulk', { rules: [edit, rules[399], details(id)] }, 'admin'), 409, 'shop_limit')
  const previous = (await s.admin('redirects')).rules
  assert.equal(previous.length, 399)
  assert(previous.every((r) => r.version === 1 && r.enabled))
  assert.deepEqual(await submit([rules[399], edit]), { ok: true, updated: 2 })
  const disable = (await s.admin('redirects')).rules.map((r) => ({ ...r, enabled: false }))
  assert.deepEqual(await submit(disable), { ok: true, updated: 400 })
  const updated = (await s.admin('redirects')).rules
  assert.equal(updated.length, 400)
  assert(updated.every((r) => !r.enabled && r.version === (r.path === edit.path ? 3 : 2)))
})
