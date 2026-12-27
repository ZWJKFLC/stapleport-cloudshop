import test from 'node:test'
import assert from 'node:assert/strict'
import { store, local, merchant, proof, purchase, treasury } from './shop-fixture.js'
import { getShop, now, requestOrder } from '../public/store/api.js'

async function documentFor(s, path, status = 200) {
  const response = await s.request(path)
  assert.equal(response.status, status, path)
  const html = await response.text()
  const nodes = new Map()
  const scripts =
    /<script id="(store-data|store-schema)" nonce="([a-f0-9]+)" type="([^"]+)">([\s\S]*?)<\/script>/g
  for (const [, id, nonce, type, textContent] of html.matchAll(scripts)) {
    assert(response.headers.get('content-security-policy').includes("'nonce-" + nonce + "'"))
    assert.doesNotMatch(textContent, /[<\u2028\u2029]/)
    assert(!nodes.has(id))
    nodes.set(id, { tagName: 'SCRIPT', type, textContent })
  }
  return { html, getElementById: (id) => nodes.get(id) }
}

function browser(t, s) {
  const calls = []
  t.mock.method(globalThis, 'fetch', (url, options) => {
    calls.push([options.method, url])
    assert.equal(options.mode, 'same-origin')
    const input = options.body && JSON.parse(options.body)
    return s.request(url, input, options.headers.Authorization?.slice(7))
  })
  return calls
}

test('public pages restore exact prices and stock from CSP-safe data and SEO listings without another request', async (t) => {
  const s = await store(t)
  s.sim.step(-14 * 86400_000)
  const hostile = '</script><script>alert(1)</script>\u2028&\u2029'
  const description = hostile + '作品说明'.repeat(180)
  const { id } = await s.open(
    merchant({
      name: 'ACME ' + hostile,
      notice: hostile,
      headline: '公开简介',
      support: 'support ' + hostile,
      firstProduct: local({ description, price: '15.000001', wholesale: '7.123456' }),
    }),
  )
  const second = await s.admin(
    'product',
    local({ name: 'Second product', description: '', category: '', codes: [] }),
  )
  const hidden = await s.admin(
    'product',
    local({ name: 'Hidden product', active: false, codes: ['secret-two'] }),
  )
  const expected = await s.data('/api/shop')
  const calls = browser(t, s)
  const reads = []
  const prepare = s.env.DB.prepare
  t.mock.method(s.env.DB, 'prepare', (query) => {
    if (/\bfrom\s+products\b/i.test(query)) reads.push(query)
    return prepare(query)
  })
  for (const pid of [null, id, second.id]) {
    const path = pid ? '/p/' + pid : '/'
    reads.length = 0
    const doc = await documentFor(s, path)
    assert.equal(reads.length, 1)
    if (pid) assert.match(reads[0], /\bid\s*=\s*\?/i)
    const products = expected.products.filter((item) => !pid || item.id === pid)
    assert.deepEqual(await getShop(path, doc), { shop: expected.shop, products })
    assert(Math.abs(now() - s.sim.clock()) < 5000)
    assert.equal(doc.getElementById('store-data').type, 'application/json')
    assert(!doc.getElementById('store-data').textContent.includes('作品说明'))
    const data = JSON.parse(doc.getElementById('store-data').textContent)
    assert.deepEqual(Object.keys(data.shop).sort(), ['headline', 'name', 'notice', 'open', 'support'])
    for (const p of data.products)
      assert.deepEqual(Object.keys(p).sort(), ['basket', 'emptyDescription', 'id', 'maxQuantity', 'stock', 'version'])
    for (const privateText of [
      hostile,
      hidden.id,
      'Hidden product',
      'SEA-LICENSE-01',
      'secret-two',
      '7.123456',
      'treasury',
      treasury,
      'paymentMode',
      'supplierId',
      s.key,
      s.env.SHOP_KEY,
    ]) {
      assert(!doc.html.includes(privateText))
    }
    if (pid) assert(!doc.html.includes(pid === id ? second.id : id))
  }
  assert.deepEqual(calls, [])
})

test('unconfigured, sold-off and empty storefronts do not need a second read or expose hidden products', async (t) => {
  const s = await store(t)
  const calls = browser(t, s)
  for (const path of ['/', '/p/unknown']) {
    const doc = await documentFor(s, path)
    assert.deepEqual(await getShop(path, doc), { shop: null, products: [] })
    assert.match(doc.html, /开设店铺/)
  }
  await s.open(merchant({ open: false }))
  const { id } = await s.admin('product', local({ active: false }))
  const empty = await s.data('/api/shop')
  assert.deepEqual(await getShop('/', await documentFor(s, '/')), empty)
  const path = '/p/' + id
  const hidden = await documentFor(s, path, 404)
  assert(!hidden.html.includes(local().name))
  assert(!hidden.html.includes('rel="canonical"'))
  assert.deepEqual(await getShop(path, hidden), empty)
  assert.deepEqual(calls, [])
})

test('a missing, corrupted, wrong-path or mismatched listing falls back to the public shop API', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const expected = await s.data('/api/shop')
  const calls = browser(t, s)
  const path = '/p/' + id
  const cases = [
    (doc) => {
      doc.getElementById('store-data').type = 'text/plain'
    },
    (doc) => {
      doc.getElementById('store-data').textContent = '{'
    },
    (doc) => {
      doc.getElementById('store-schema').textContent = 'null'
    },
    (doc) => {
      const schema = doc.getElementById('store-schema')
      schema.textContent = schema.textContent.replaceAll(id, 'p_other')
    },
    (doc) => {
      const schema = doc.getElementById('store-schema')
      schema.textContent = schema.textContent.replace('"5.25"', '"5e2"')
    },
  ]
  for (const corrupt of cases) {
    const doc = await documentFor(s, path)
    corrupt(doc)
    assert.deepEqual(await getShop(path, doc), expected)
  }
  assert.deepEqual(await getShop('/', await documentFor(s, path)), expected)
  assert.deepEqual(await getShop(path, { getElementById: () => null }), expected)
  assert.deepEqual(calls, Array(cases.length + 2).fill(['GET', '/api/shop']))
})

test('order detail needs only the shop summary while history still resolves product names', async (t) => {
  const s = await store(t)
  await s.open(merchant({ firstProduct: local() }))
  const expected = await s.data('/api/shop')
  const calls = browser(t, s)
  for (const path of ['/order/o_example', '/orders', '/admin']) {
    const doc = await documentFor(s, path)
    assert(!doc.html.includes('store-data'))
    assert(!doc.html.includes('store-schema'))
    if (path === '/admin') continue
    const result = await getShop(path, doc)
    assert.deepEqual(result, path === '/orders' ? expected : { shop: expected.shop, products: [] })
  }
  assert.deepEqual(calls, [
    ['GET', '/api/shop?summary=1'],
    ['GET', '/api/shop'],
  ])
})

test('a price changed after rendering is still rejected by checkout before stock is reserved', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const path = '/p/' + id
  const doc = await documentFor(s, path)
  await s.admin('product', local({ id, price: '8.1', codes: [] }))
  const calls = browser(t, s)
  const {
    products: [item],
  } = await getShop(path, doc)
  assert.equal(item.price, '5.25')
  await assert.rejects(
    requestOrder({ productId: id, proof: proof() }, 'create', purchase(id, { price: item.price })),
    { code: 'price_changed' },
  )
  assert.deepEqual(calls, [['POST', '/api/orders']])
  const { products, orders } = await s.dash()
  assert.equal(products[0].stock, 1)
  assert.deepEqual(orders, [])
})
