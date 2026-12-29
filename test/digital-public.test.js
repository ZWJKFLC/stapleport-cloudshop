import assert from 'node:assert/strict'
import test from 'node:test'
import { digitalSchema } from '../migrations/digital.js'
import { createSchema } from '../migrations/upgrade.js'
import { publicEnglishArticles } from '../src/article-english.js'
import { beginFile, finishFile, uploadPart } from '../src/digital-files.js'
import { rendered } from './basket-browser-fixture.js'
import { error, local, merchant, store } from './shop-fixture.js'

const env = {
  SHOP_FULFILLMENT_URL: 'https://fulfill.example.com/PRIVATE-ACTIVATION',
  SHOP_FULFILLMENT_SECRET: 'PRIVATE-SECRET-1234567890-abcdef-ghijkl',
}
const item = (fulfillment, extra = {}) => local({
  name: '工作手册', category: '学习资料', description: '面向初学者', instructions: 'PRIVATE-NOTES', codes: [],
  fulfillment, ...extra,
})
const schema = (text) => JSON.parse(text.match(/id="store-schema"[^>]*>(.*?)<\/script>/s)[1])
const display = (text) => JSON.parse(text.match(/id="store-data"[^>]*>(.*?)<\/script>/s)[1])
async function read(s, path, status = 200) {
  const result = await s.request(path)
  assert.equal(result.status, status, path)
  if (status === 404) assert.match(result.headers.get('x-robots-tag'), /noindex/)
  return result.text()
}

async function translation(s, id, name, version = 0) {
  const product = (await s.dash()).products.find((p) => p.id === id)
  return {
    id, productVersion: product.version, version, enabled: true, name,
    category: 'Materials', description: 'For beginners', variant: '', seoTitle: '', seoDescription: '',
  }
}

async function guide(s, productId) {
  const { slug, version } = await s.admin('articles', {
    slug: 'delivery', kind: 'guide', published: true, title: '购买指南', summary: '查看交付方式',
    body: '请从本机订单查看交付情况。', productId,
  })
  await s.admin('article-english', {
    slug, articleVersion: version, version: 0, enabled: true, title: 'Buying guide',
    summary: 'Check your order', body: 'Open Orders on this device to check your order.',
  })
}

async function attachment(s) {
  const ctx = { db: s.env.DB, env: s.env }
  const body = new TextEncoder().encode('PRIVATE-FILE')
  const { id } = await beginFile(ctx, { name: 'PRIVATE-MOVIE.mp4', size: body.length })
  await uploadPart(ctx, id, 0, new Request(s.origin, {
    method: 'POST', body, headers: { 'content-type': 'application/octet-stream' },
  }))
  await finishFile(ctx, id)
  return id
}

test('published digital products describe delivery in both languages without exposing the paid material', async (t) => {
  const s = await store(t, { env })
  const { id } = await s.open(merchant({ firstProduct: item('content', { content: 'PRIVATE-TEXT </script>' }) }))
  const fileId = await attachment(s)
  await s.admin('product', item('content', { id, fileId }))
  const file = await s.admin('product', item('file', { fileId, name: '示例视频' }))
  const api = await s.admin('product', item('api', { apiSku: 'PRIVATE-SKU', name: '开通服务' }))
  const listings = [
    [id, 'content', 'Manual', '付费内容', 'Paid content'],
    [file.id, 'file', 'Video', '文件下载', 'File download'],
    [api.id, 'api', 'Access', 'API 交付', 'API delivery'],
  ]
  for (const [pid, , name] of listings) await s.admin('english', await translation(s, pid, name))
  await guide(s, id)
  await s.admin('categories', {
    slug: 'materials', category: '学习资料', title: '学习资料选购', description: '了解不同资料的用途。',
    enTitle: 'Choose your materials', enDescription: 'Find the right guide.', rank: 1, published: true, version: 0,
  })
  const report = await s.admin('discovery')
  assert.deepEqual(report.counts, { products: 3, english: 3, articles: 1, englishArticles: 1, categories: 2, sitemap: 14 })
  const sitemap = await read(s, '/sitemap.xml')
  const summary = await read(s, '/llms.txt')
  const apiShop = await read(s, '/api/shop')
  const pages = new Map()
  for (const page of report.pages) {
    assert.ok(sitemap.includes('<loc>' + page.canonical + '</loc>'))
    const text = await read(s, page.path)
    assert.partialDeepStrictEqual(schema(text), page.schema)
    pages.set(page.path, text)
  }
  const exposed = [JSON.stringify(report), sitemap, summary, apiShop, ...pages.values()].join('\n')
  assert.doesNotMatch(exposed, /PRIVATE|apiSku|api_target|fileId|file_id|txt_[a-f0-9]{32}|\/api\/.*download|ticket=/)
  assert.ok(!exposed.includes(fileId))
  const stored = await s.env.DB.prepare('SELECT api_target FROM digital_products WHERE product=?').bind(api.id).first()
  assert.ok(stored.api_target && !exposed.includes(stored.api_target))
  assert.doesNotMatch(exposed, /自动发货或启动采购|商家人工交付|自动发卡|上游供货|supplier/i)
  for (const [pid, kind, , zh, en] of listings) {
    for (const [prefix, method] of [['', zh], ['/en', en]]) {
      const path = prefix + '/p/' + pid
      const text = pages.get(path)
      assert.ok(summary.includes(method))
      for (const route of [prefix + '/', prefix + '/c/materials', path]) {
        assert.ok(pages.get(route).split('<body>')[1].includes(method), route)
      }
      assert.equal(schema(text).additionalProperty[0].value, method)
      assert.match(text, prefix ? /Buy separately.*?7 days of placing your order/s : /单独购买.*?下单后 7 天/s)
      const [product] = display(text).products
      assert.equal(product.fulfillment, kind)
      assert.equal(product.maxQuantity, 1)
      assert.equal(product.basket, undefined)
      const [hydrated] = (await rendered(s, path)).products
      assert.equal(hydrated.fulfillment, kind)
      assert.equal(hydrated.stock, null)
      if (pid === id) {
        const article = pages.get(prefix + '/help/delivery')
        assert.ok(article.split('<body>')[1].includes(method))
        assert.equal(schema(article).about.additionalProperty[0].value, method)
      }
    }
  }
})

test('an API requirement retires its translation and linked English guide until review, even for optional fields', async (t) => {
  const s = await store(t, { env })
  const input = item('api', { apiSku: 'PRIVATE-SKU' })
  const { id } = await s.open(merchant({ firstProduct: input }))
  await s.admin('english', await translation(s, id, 'Access'))
  await guide(s, id)
  const path = '/p/' + id
  await read(s, '/en/help/delivery')
  const fields = [{ type: 'text', label: '名称 </script>', required: false }]
  const edit = (change) => s.admin('product', { ...input, id, ...change })
  await edit({ fields })
  const html = await read(s, path)
  assert.match(html, /名称 &lt;\/script&gt;（可选）/)
  assert.match(html, /将填写的需求发送给开通服务/)
  assert.deepEqual(display(html).products[0].fields, fields)
  assert.doesNotMatch(JSON.stringify(schema(html)), /名称|PRIVATE/)
  assert.doesNotMatch(await read(s, '/'), /名称/)
  assert.doesNotMatch(await read(s, '/sitemap.xml'), /\/en\//)
  assert.doesNotMatch(await read(s, '/llms.txt'), /\/en\/|名称|PRIVATE/)
  await read(s, '/en' + path, 404)
  await read(s, '/en/help/delivery', 404)
  assert.equal((await s.admin('article-english/delivery')).available, false)
  const [stale] = (await s.admin('english')).items
  assert.equal(stale.version, 2)
  assert.equal(stale.stale, true)
  const blocked = async () => error(s.request('/api/admin/english', await translation(s, id, 'Access', 2), 'admin'), 409, 'conflict')
  await blocked()
  await edit({ fields: [], prompt: '填写服务名称' })
  assert.match(await read(s, path), /填写服务名称/)
  await blocked()
  await edit({ prompt: '' })
  await read(s, '/en' + path, 404)
  await s.admin('english', await translation(s, id, 'Access', 2))
  await read(s, '/en' + path)
  await read(s, '/en/help/delivery')
  await edit({ prompt: '填写服务名称' })
  assert.equal((await s.admin('english')).items[0].version, 4)
  await read(s, '/en' + path, 404)
})

test('a disconnected API keeps the product and help URLs but cannot advertise stock in either language', async (t) => {
  const s = await store(t, { env })
  const { id } = await s.open(merchant({ firstProduct: item('api', { apiSku: 'PRIVATE-SKU' }) }))
  await s.admin('english', await translation(s, id, 'Access'))
  await guide(s, id)
  delete s.env.SHOP_FULFILLMENT_SECRET
  const report = await s.admin('discovery')
  const xml = await read(s, '/sitemap.xml')
  for (const prefix of ['', '/en']) {
    const path = prefix + '/p/' + id
    const help = prefix + '/help/delivery'
    const text = await read(s, path)
    assert.ok(xml.includes(s.origin + path) && xml.includes(s.origin + help))
    assert.equal(display(text).products[0].stock, 0)
    assert.equal((await rendered(s, path)).products[0].stock, 0)
    assert.equal(schema(text).offers.availability, 'https://schema.org/OutOfStock')
    assert.equal(report.pages.find((p) => p.path === path).schema.offers.availability, schema(text).offers.availability)
    assert.match(await read(s, help), prefix ? /Sold out/ : /售罄/)
  }
})

test('only storefront scripts can play local blobs, and order pages remain private', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: item('content', { content: 'PRIVATE-TEXT' }) }))
  await guide(s, id)
  const policy = async (path) => {
    const res = await s.request(path)
    assert.equal(res.status, 200)
    if (path.startsWith('/order')) {
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.match(res.headers.get('x-robots-tag'), /noindex/)
      assert.doesNotMatch(await res.text(), /PRIVATE-TEXT|store-schema|store-data/)
    }
    return res.headers.get('content-security-policy').replace(/'nonce-[^']*'/, "'nonce'")
  }
  const baseline = await policy('/admin')
  assert.doesNotMatch(baseline, /media-src|blob:/)
  for (const route of ['/team', '/help/', '/help/delivery']) assert.equal(await policy(route), baseline)
  for (const route of ['/', '/p/' + id, '/orders', '/order/o_test']) {
    const csp = await policy(route)
    assert.match(csp, / media-src 'self' blob:;/)
    assert.equal(csp.replace(" media-src 'self' blob:;", ''), baseline)
  }
})

test('an older shop can still list translated guides before digital tables are installed', async (t) => {
  const { env: { DB: db } } = await store(t)
  const legacy = createSchema.filter((sql) => !digitalSchema.includes(sql))
  await db.batch([
    ...legacy,
    "INSERT INTO shop VALUES(1,'shop','','','','',1,'direct',1,1)",
    "INSERT INTO products(id,name,category,description,price,active,origin,created,updated) VALUES('p','name','','',1000000,1,'local',1,1)",
    "INSERT INTO product_english(product,revision,enabled,body) VALUES('p',1,1,'{}')",
    "INSERT INTO shop_articles VALUES('guide','guide','title','','body','p',1,1,1)",
    "INSERT INTO article_english VALUES('guide','Guide','','Body',1,0,1,1)",
  ].map((query) => db.prepare(query)))
  const read = () => publicEnglishArticles({ db }, { open: true })
  assert.equal((await read())[0].slug, 'guide')
  await db.prepare("INSERT INTO manual_products(product,prompt) VALUES('p','')").run()
  assert.deepEqual(await read(), [])
})
