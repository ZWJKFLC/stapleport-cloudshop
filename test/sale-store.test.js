import test from 'node:test'
import assert from 'node:assert/strict'
import { local, merchant, store } from './shop-fixture.js'
import { browser, documentFor, rendered } from './basket-browser-fixture.js'
import { getShop } from '../public/store/api.js'
import { catalog } from '../public/store/catalog.js'
import { productPage } from '../public/store/product.js'

const startsAt = Date.UTC(2023, 11, 31, 23, 59)
const endsAt = Date.UTC(2024, 0, 1)
const iso = '2024-01-01T00:00:00.000Z'
const deadline = '2024-01-01 00:00:00 UTC'
const sale = { price: '4.000001', startsAt, endsAt }
const tiers = [{ quantity: 2, price: '4.75' }, { quantity: 3, price: '3.5' }]

async function scheduled(t) {
  const shop = await store(t)
  shop.sim.step(startsAt - 1000 - shop.sim.clock())
  const firstProduct = local({ codes: ['ABC', 'DEF', 'GHI'], group: 'Desk', variant: '基础版', rank: 2 })
  const { id } = await shop.open(merchant({ firstProduct }))
  await shop.admin('tiers', { productId: id, tiers })
  const [{ version }] = (await shop.dash()).products
  await shop.admin('sale', { productId: id, version, sale })
  const sibling = await shop.admin('product', local({ codes: ['JKL'], group: 'Desk', variant: '专业版' }))
  return { shop, id, path: '/p/' + id, other: '/p/' + sibling.id }
}

async function read(shop, path) {
  const response = await shop.request(path)
  assert.equal(response.status, 200, path)
  return response.text()
}

const script = (html, type) => JSON.parse(html.split('type="' + type + '">')[1].split('</script>')[0])

test('only an active sale is public in search, product variants, HTML and the AI catalog', async (t) => {
  const { shop, path, other } = await scheduled(t)
  async function regular() {
    for (const route of ['/', path, other, '/llms.txt']) {
      const text = await read(shop, route)
      assert.match(text, /5\.25 USDT.*4\.75 USDT/)
      assert.doesNotMatch(text, /4\.000001|限时特价|<del|validThrough|"sale"|startsAt|endsAt|2024-01-01/)
    }
  }
  await regular()
  shop.sim.step(1000)
  for (const route of ['/', path, other, '/llms.txt']) {
    const text = await read(shop, route)
    const body = route === '/llms.txt' ? text : text.split('<body>')[1]
    assert.match(body, /买 1–2 件时每件 4\.000001 USDT，买 3 件时每件 3\.5 USDT/)
    assert.match(body, /限时特价/)
    assert.ok(body.includes(deadline))
    assert.doesNotMatch(text, /4\.75|startsAt/)
    if (route === '/llms.txt') {
      assert.match(body, /原价 5\.25 USDT，截止 2024-01-01 00:00:00 UTC/)
      continue
    }
    const schema = script(text, 'application/ld+json')
    const index = Number(route === other)
    const products = route === '/' ? schema.itemListElement.map(({ item }) => item)
      : [schema, ...schema.isVariantOf.hasVariant]
    const { offers } = products[index]
    assert.equal(offers.price, sale.price)
    assert.equal(offers.validThrough, iso)
    assert.deepEqual(offers.priceSpecification.map((tier) => tier.price), [sale.price, '3.5'])
    assert.equal(products[1 - index].offers.validThrough, undefined)
    const data = script(text, 'application/json')
    assert.deepEqual(data.products[index].sale, { regularPrice: '5.25', endsAt })
    assert.equal(data.products[1 - index].sale, undefined)
    if (route !== other) {
      assert.match(body, /<del[^>]*>5\.25 USDT<\/del>/)
      assert.ok(body.includes('<time datetime="' + iso + '"'))
    }
  }
  shop.sim.step(endsAt - startsAt)
  await regular()
})

test('hydration trusts the server price and an expired checkout asks for a fresh price without charging', async (t) => {
  const { shop, id, path } = await scheduled(t)
  const { calls, pages } = browser(t, shop)
  shop.sim.step(1000)
  const home = catalog(await rendered(shop, '/'))
  const data = await rendered(shop, path)
  assert.deepEqual(data, await shop.data('/api/shop'))
  const detail = productPage(data, id)
  for (const view of [home.matching('store-product')[0], detail.querySelector('.purchase')]) {
    assert.equal(view.querySelector('.sale-label').textContent, '限时特价')
    assert.equal(view.querySelector('del').textContent, '5.25 USDT')
    assert.equal(view.querySelector('time').attrs.datetime, iso)
    assert.equal(view.querySelector('time').textContent, deadline)
    assert.equal(view.querySelector('.price').textContent, '4.000001USDT')
    assert.doesNotMatch(view.textContent, /4\.75/)
  }
  assert.equal(home.matching('store-product')[1].querySelector('.sale-info'), undefined)
  assert.match(detail.matching('product-variant')[0].textContent, /4\.000001 USDT · 限时特价/)
  detail.field('quantity').input('3')
  assert.match(detail.textContent, /活动价小计12\.000003 USDT.*阶梯优惠.*最终应付10\.5USDT/)
  assert.deepEqual(calls, [])
  shop.sim.step(endsAt - startsAt)
  await detail.submit()
  assert.equal(calls[0].body.price, sale.price)
  assert.equal(calls[0].body.expectedAmount, '10.5')
  assert.match(detail.textContent, /活动可能已结束.*请刷新.*重新载入/)
  assert.equal(detail.matching('web-code-buy')[0].disabled, true)
  assert.deepEqual(pages, [])
  assert.equal(shop.sim.records.size, 0)
  const refreshed = productPage(await rendered(shop, path), id)
  assert.equal(refreshed.querySelector('.sale-info'), undefined)
  assert.equal(refreshed.querySelector('.price').textContent, '5.25USDT')
  assert.match(refreshed.textContent, /4\.75 USDT/)
})

test('a flat sale preserves the exact deadline and invalid embedded terms trigger a fresh listing', async (t) => {
  const shop = await store(t)
  shop.sim.step(startsAt - shop.sim.clock())
  const { id } = await shop.open(merchant({ firstProduct: local() }))
  const [{ version }] = (await shop.dash()).products
  await shop.admin('sale', { productId: id, version, sale: { ...sale, endsAt: endsAt + 125 } })
  const path = '/p/' + id
  const { calls } = browser(t, shop)
  const text = await read(shop, path)
  const schema = script(text, 'application/ld+json')
  assert.equal(schema.offers.validThrough, '2024-01-01T00:00:00.125Z')
  assert.equal(schema.offers.priceSpecification, undefined)
  const terms = '4.000001 USDT / 件 · 限时特价，原价 5.25 USDT，截止 2024-01-01 00:00:00.125 UTC'
  assert.ok(schema.mainEntityOfPage.description.startsWith(terms))
  assert.ok((await read(shop, '/llms.txt')).includes(terms))
  const view = productPage(await rendered(shop, path), id)
  assert.equal(view.querySelector('time').textContent, '2024-01-01 00:00:00.125 UTC')
  assert.deepEqual(calls, [])
  const doc = await documentFor(shop, path)
  const node = doc.getElementById('store-data')
  const listing = JSON.parse(node.textContent)
  listing.products[0].sale.endsAt = 'later'
  node.textContent = JSON.stringify(listing)
  shop.sim.step(endsAt + 125 - startsAt)
  const refreshed = await getShop(path, doc)
  assert.deepEqual(calls.map((call) => call.path), ['/api/shop'])
  assert.equal(refreshed.products[0].sale, undefined)
  assert.equal(refreshed.products[0].price, '5.25')
})
