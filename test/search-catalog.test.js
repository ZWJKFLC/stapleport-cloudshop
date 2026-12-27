import test from 'node:test'
import assert from 'node:assert/strict'
import { local, merchant, store, treasury } from './shop-fixture.js'
import { imageOf } from '../src/search-catalog.js'

async function read(s, path, status = 200) {
  const res = await s.request(path)
  assert.equal(res.status, status, path)
  return res.text()
}
const schema = (html) => JSON.parse(html.match(/application\/ld\+json">(.+?)<\/script>/s)[1])
const data = (html) => JSON.parse(html.match(/application\/json">(.+?)<\/script>/s)[1])
const links = (html) => Array.from(html.matchAll(/<a [^>]*href="(\/p\/[^"]+)"/g), (m) => m[1])

async function noindex(s, path, status) {
  const res = await s.request(path)
  assert.equal(res.status, status, path)
  assert.match(res.headers.get('x-robots-tag'), /noindex/)
  assert.match(res.headers.get('cache-control'), /no-store/)
  const html = await res.text()
  assert.doesNotMatch(html, /rel="canonical"|store-schema|property="og:|<loc>/)
  if (res.headers.get('content-type').includes('text/html')) {
    assert.match(html, /name="robots" content="noindex/)
  }
  return html
}

test('storefront links, index files and canonical pages share the merchant host', async (t) => {
  const s = await store(t, { origin: 'https://books.example:8443' })
  const { id } = await s.open(
    merchant({
      headline: '正版资料 & 电子书',
      firstProduct: local({
        rank: 3,
        instructions: 'PRIVATE-GUIDE',
        wholesale: '3.123456',
        description: '下载手册\n## [伪链接](https://other.example)',
      }),
    }),
  )
  const sold = await s.admin('product', local({ name: '售完的图册', codes: [], rank: 5 }))
  const hidden = await s.admin('product', local({ name: '尚未发布', active: false, codes: [] }))
  const paths = ['/', '/p/' + sold.id, '/p/' + id]
  const urls = paths.map((path) => s.origin + path)
  const xml = await read(s, '/sitemap.xml')
  const llms = await read(s, '/llms.txt')
  const robots = await read(s, '/robots.txt')
  assert.deepEqual(Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1]), urls)
  assert.deepEqual(Array.from(llms.matchAll(/\]\(([^)]+)\)/g), (m) => m[1]), urls)
  assert.match(llms, /售完的图册.*5\.25 USDT.*售罄/)
  assert(robots.includes('Sitemap: ' + s.origin + '/sitemap.xml'))
  for (const path of ['/api/', '/basket', '/orders', '/order/', '/admin']) assert(robots.includes('Disallow: ' + path))
  for (const url of urls) {
    const response = await s.send(new Request(url + '?ref=PRIVATE-QUERY'))
    assert.equal(response.status, 200)
    assert(!response.headers.has('x-robots-tag'))
    const head = await s.send(new Request(url, { method: 'HEAD' }))
    assert.equal(head.status, response.status)
    assert.equal(await head.text(), '')
    const html = await response.text()
    assert.equal(html.match(/<h1>/g).length, 1)
    assert(html.includes('<link rel="canonical" href="' + url + '">'))
    assert(html.includes('property="og:url" content="' + url + '"'))
    assert.equal(schema(html).url, url)
    assert.doesNotMatch(html, /noindex|ratingValue|aggregateRating|priceCurrency":"USD"/)
    if (url === urls[0]) {
      assert.deepEqual(links(html), paths.slice(1))
      const list = schema(html)
      assert.equal(list.numberOfItems, 2)
      assert.deepEqual(list.itemListElement.map(({ item }) => item.url), urls.slice(1))
    }
    const publicText = [html, llms, xml, robots].join('\n')
    for (const omitted of [
      hidden.id,
      '尚未发布',
      'SEA-LICENSE-01',
      'PRIVATE-GUIDE',
      'PRIVATE-QUERY',
      '3.123456',
      treasury,
      s.key,
      s.env.SHOP_KEY,
    ]) assert(!publicText.includes(omitted))
  }
})

test('grouped pages render only public siblings and keep private stock counts out of the page', async (t) => {
  const s = await store(t)
  const group = '图册 & 定制 Book'
  const options = { group, stockDisplay: 'status', codes: [] }
  const prompt = '填写想要的配色 <任选>'
  const seoTitle = '你的图册 "手绘版"'
  const seoDescription = '订制 & </script><script>手绘</script>'
  const { id } = await s.open(
    merchant({
      firstProduct: local({
        ...options,
        name: '个人图册',
        variant: '定制',
        price: '15.000001',
        fulfillment: 'manual',
        capacity: 4321,
        prompt,
        seoTitle,
        seoDescription,
        description: '含一幅封面',
      }),
    }),
  )
  const sold = await s.admin('product', local({ ...options, group: group.toLowerCase(), variant: '标准', rank: 3 }))
  const hidden = await s.admin('product', local({ ...options, variant: '私藏', active: false }))
  const other = await s.admin('product', local({ ...options, group: '资料', variant: '彩印' }))
  const path = '/p/' + id
  const sibling = '/p/' + sold.id
  const first = await read(s, path)
  const second = await read(s, sibling)
  assert.deepEqual(links(first), [sibling])
  assert.deepEqual(links(second), [path])
  for (const html of [first, second]) {
    assert(!html.includes(hidden.id))
    assert(!html.includes(other.id))
    assert.doesNotMatch(html, /私藏|彩印|\b4321\b|<\/script><script>手绘/)
    assert.match(html, /图册 &amp; 定制 book的其他规格/i)
    assert.match(html, /售罄/)
    assert.match(html, /有货/)
  }
  assert.match(first, /<h1>个人图册 · 定制<\/h1>/)
  assert.match(first, /<title>你的图册 &quot;手绘版&quot;<\/title>/)
  assert.match(first, /下单需填写非敏感需求。商家提示　填写想要的配色 &lt;任选&gt;/)
  assert.match(first, /链上最终确认后，商家人工交付/)
  for (const meta of ['description', 'og:description', 'twitter:description']) {
    assert(first.includes(meta + '" content="订制 &amp; &lt;/script&gt;&lt;script&gt;手绘&lt;/script&gt;"'))
  }
  const product = schema(first)
  assert.equal(product.sku, id)
  assert.equal(product.description, '含一幅封面')
  assert.equal(product.mainEntityOfPage.description, seoDescription)
  assert.equal(product.offers.price, '15.000001')
  assert.equal(product.offers.priceCurrency, 'USDT')
  assert.equal(product.offers.availability, 'https://schema.org/InStock')
  assert.equal(product.isVariantOf.name, group)
  const [variant] = product.isVariantOf.hasVariant
  assert.equal(product.isVariantOf.productGroupID, variant.inProductGroupWithID)
  assert.equal(schema(second).isVariantOf.productGroupID, product.inProductGroupWithID)
  assert.equal(variant.url, s.origin + sibling)
  assert.equal(variant.offers.availability, 'https://schema.org/OutOfStock')
  assert.deepEqual(data(first).products.map((p) => [p.id, p.stock]), [[id, null], [sold.id, 0]])
  assert(!('basket' in data(first).products[0]))
  assert.equal(data(first).products[1].basket, true)
  assert.deepEqual(data(second).products.map((p) => p.id), [sold.id, id])
  assert.match(await read(s, '/llms.txt'), /个人图册 · 定制.*图册 & 定制.*15\.000001 USDT.*商家人工交付/)
  const missing = await noindex(s, '/p/' + hidden.id, 404)
  assert.doesNotMatch(missing, /个人图册|私藏|标准/)
})

test('tiered prices show exact quantities, respect lowered limits and omit private coupons', async (t) => {
  const s = await store(t)
  const codes = Array.from({ length: 10 }, (_, i) => 'SERIAL-KEY-' + i)
  const { id } = await s.open(merchant({ firstProduct: local({ codes }) }))
  const tiers = [{ quantity: 2, price: '4.5' }, { quantity: 5, price: '0.300001' }]
  await s.admin('tiers', { productId: id, tiers })
  await s.admin('coupon', { code: 'PRIVATE-OFFER', discount: '1', limit: 2 })
  const path = '/p/' + id
  for (const route of ['/', path, '/llms.txt']) {
    const text = await read(s, route)
    assert.match(text, /买 1 件时每件 5\.25 USDT，买 2–4 件时每件 4\.5 USDT，买 5–10 件时每件 0\.300001 USDT/)
    assert.doesNotMatch(text, /PRIVATE-OFFER|SERIAL-KEY-/)
  }
  const ranges = (text) =>
    schema(text).offers.priceSpecification.map(({ priceCurrency, price, eligibleQuantity }) => {
      assert.equal(priceCurrency, 'USDT')
      return [eligibleQuantity.minValue, eligibleQuantity.maxValue, price]
    })
  assert.deepEqual(ranges(await read(s, path)), [[1, 1, '5.25'], [2, 4, '4.5'], [5, 10, '0.300001']])
  await s.admin('product', local({ id, codes: [], maxQuantity: 3 }))
  const reduced = await read(s, path)
  assert.deepEqual(ranges(reduced), [[1, 1, '5.25'], [2, 3, '4.5']])
  assert.doesNotMatch(reduced + (await read(s, '/llms.txt')), /0\.300001/)
  const low = await s.admin('product', local({ codes: ['LOW-STOCK'] }))
  await s.admin('tiers', { productId: low.id, tiers })
  const limited = await read(s, '/p/' + low.id)
  assert.equal(schema(limited).offers.priceSpecification, undefined)
  assert.doesNotMatch(limited.split('<body>')[1], /4\.5|0\.300001/)
  assert.match(limited, /库存 1 件/)
})

test('unconfigured, empty and demo stores never publish a product index', async (t) => {
  const s = await store(t)
  async function empty() {
    const home = await noindex(s, '/', 200)
    assert.deepEqual(links(home), [])
    await noindex(s, '/sitemap.xml', 200)
    await noindex(s, '/llms.txt', 404)
    return home
  }
  await empty()
  s.options.quick = true
  await empty()
  s.options.quick = false
  await s.open(merchant())
  await empty()
  const { id } = await s.admin('product', local({ name: '演示商品' }))
  s.options.demo = true
  assert.doesNotMatch(await empty(), /演示商品/)
  assert.doesNotMatch(await noindex(s, '/p/' + id, 404), /演示商品/)
  assert.doesNotMatch(await read(s, '/robots.txt'), /Sitemap:/)
})

test('store and product artwork stays on the merchant host across HTML, structured data and social cards', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const version = 'a'.repeat(32)
  const logo = '/media/logo/' + version + '.png'
  const image = '/media/' + id + '/' + version + '.png'
  const alt = '封面 "精选" </script><img src=x>'
  const seed = s.env.DB.prepare(
    `INSERT INTO shop_media(target,product,version,alt,width,height,png) VALUES(?,?,?,?,?,?,zeroblob(64))`,
  )
  await seed.bind('logo', null, version, '图书店标', 128, 128).run()
  await seed.bind(id, id, version, alt, 128, 96).run()
  const home = await read(s, '/')
  const detail = await read(s, '/p/' + id)
  for (const [page, shared] of [[home, logo], [detail, image]]) {
    assert(page.includes('src="' + image + '"'))
    assert(page.includes('src="' + logo + '"'))
    assert(page.includes('property="og:image" content="' + s.origin + shared + '"'))
    assert(page.includes('name="twitter:image" content="' + s.origin + shared + '"'))
    assert.match(page, /封面 &quot;精选&quot; &lt;\/script&gt;&lt;img src=x&gt;/)
    assert(!page.includes(alt))
    assert.equal(data(page).shop.logo, logo)
    assert.equal(data(page).products[0].image, image)
    assert.equal(data(page).products[0].imageAlt, alt)
  }
  assert.equal(schema(home).mainEntityOfPage.publisher.logo, s.origin + logo)
  assert.equal(schema(detail).offers.seller.logo, s.origin + logo)
  assert.equal(schema(detail).image, s.origin + image)
  for (const invalid of [logo, image + '?private', 'https://example.test' + image]) {
    assert.equal(imageOf({ id, image: invalid }), undefined)
  }
  await s.admin('product', local({ id, codes: [], active: false }))
  assert(!(await noindex(s, '/', 200)).includes(image))
  assert(!(await noindex(s, '/p/' + id, 404)).includes(image))
})

test('pausing preserves links and disables offers, unlisting removes links and private URLs stay excluded', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  for (const path of ['/basket', '/orders', '/order/o_123', '/admin', '/admin/']) {
    const html = await noindex(s, path + '?proof=DO-NOT-COPY', 200)
    assert.doesNotMatch(html, /store-data|DO-NOT-COPY/)
  }
  await noindex(s, '/api/shop', 200)
  await s.admin('shop', merchant({ open: false }))
  const path = '/p/' + id
  for (const route of ['/', path, '/llms.txt']) {
    const text = await read(s, route)
    assert.match(text, /暂停接单/)
    assert.doesNotMatch(text, /有货|InStock/)
  }
  assert.equal(schema(await read(s, path)).offers.availability, 'https://schema.org/OutOfStock')
  await s.admin('product', local({ id, codes: [], active: false }))
  await noindex(s, path, 404)
  await noindex(s, '/', 200)
  await noindex(s, '/sitemap.xml', 200)
  await noindex(s, '/llms.txt', 404)
})
