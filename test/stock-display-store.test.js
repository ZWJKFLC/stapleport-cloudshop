import test from 'node:test'
import assert from 'node:assert/strict'
import { browser, documentFor, rendered } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'
import { getShop } from '../public/store/api.js'
import { catalog } from '../public/store/catalog.js'
import { productPage } from '../public/store/product.js'
import { catalogRoute, selectLanguage } from '../public/store/ui.js'
import { catalogPage, englishSummary, llms, productPage as productMarkup } from '../src/search-catalog.js'

async function publish(shop, stockDisplay, count, name, tiers = false) {
  const codes = Array.from({ length: count }, (_, i) => name + '-CODE-' + i)
  const { id } = await shop.admin('product', local({ name, stockDisplay, codes, maxQuantity: 8 }))
  if (tiers) await shop.admin('tiers', { productId: id, tiers: [{ quantity: 3, price: '4' }] })
  const product = (await shop.dash()).products.find((p) => p.id === id)
  assert.equal(product.stock, count)
  await shop.admin('english', {
    id, version: 0, productVersion: product.version, enabled: true, name,
    category: 'Licences', variant: '', description: 'One activation code', seoTitle: '', seoDescription: '',
  })
  return id
}

async function page(shop, path) {
  const response = await shop.request(path)
  assert.equal(response.status, 200)
  const html = await response.clone().text()
  const doc = await documentFor({ request: () => response }, path)
  const schema = JSON.parse(doc.getElementById('store-schema').textContent)
  selectLanguage(catalogRoute(path), true)
  const data = await getShop(path, doc)
  return { body: html.split('<body>')[1], schema, data }
}

test('range bands, status and exact stock agree across bilingual search, page data and hydrated cards', async (t) => {
  const shop = await store(t)
  await shop.open(merchant())
  const { calls } = browser(t, shop)
  const cases = [
    ['range', 1, 'low', '余量不多', 'Low stock'],
    ['range', 5, 'low', '余量不多', 'Low stock'],
    ['range', 6, 'medium', '库存适中', 'Moderate stock'],
    ['range', 20, 'medium', '库存适中', 'Moderate stock'],
    ['range', 21, 'high', '库存充足', 'Plenty in stock'],
    ['status', 7, undefined, '有货', 'In stock'],
    ['exact', 4, undefined, '库存 4 件', '4 in stock'],
  ]
  const rows = []
  for (const [mode, count, band, zh, en] of cases) {
    const id = await publish(shop, mode, count, 'Edition ' + rows.length)
    rows.push({ id, mode, count, band, zh, en })
  }
  const summary = (await (await shop.request('/llms.txt')).text()).split('\n')
  for (const home of ['/', '/en/']) {
    const { body, schema, data } = await page(shop, home)
    if (home === '/') assert.deepEqual(data, await shop.data('/api/shop'))
    const cards = catalog(data).matching('store-product')
    for (const { id, mode, count, band, zh, en } of rows) {
      const label = home === '/' ? zh : en
      const badge = label.replace('In stock', 'Available').replace(' 件', '')
      const path = home + 'p/' + id
      const product = data.products.find((item) => item.id === id)
      assert.equal(product.stock, mode === 'exact' ? count : null)
      assert.equal(product.stockBand, band)
      assert.equal(product.stockDisplay ?? 'exact', mode)
      const card = cards.find((a) => a.attrs.href === path)
      assert.equal(card.querySelector('.stock').textContent, badge)
      assert.ok(body.split('href="' + path + '"')[1].split('</article>')[0].includes(label))
      assert.ok(summary.find((line) => line.includes('](' + shop.origin + path + ')')).includes(label))
      const detail = await page(shop, path)
      assert.deepEqual(detail.data.products, [product])
      assert.ok(detail.body.includes(label))
      assert.ok(detail.schema.mainEntityOfPage.description.includes(label))
      const item = schema.itemListElement.find(({ item }) => item.sku === id).item
      assert.equal(item.offers.availability, 'https://schema.org/InStock')
      assert.deepEqual(detail.schema.additionalProperty, item.additionalProperty)
      const level = item.additionalProperty.find((p) => ['库存状态', 'Stock level'].includes(p.name))
      assert.equal(level?.value, band && label)
      const view = productPage(detail.data, id)
      assert.equal(view.querySelector('.summary').querySelector('.stock').textContent, badge)
      assert.equal(view.field('quantity').attrs.max, mode === 'exact' ? String(count) : '8')
    }
  }
  assert.deepEqual(calls, [])
})

test('hidden stock has no badge or count and keeps volume pricing based on the public order limit', async (t) => {
  const shop = await store(t)
  await shop.open(merchant())
  const id = await publish(shop, 'hidden', 2, 'Handbook', true)
  const { calls } = browser(t, shop)
  const labels = /库存|余量|有货|售罄|stock|sold out|· available ·| ·  · /i
  assert.doesNotMatch(await (await shop.request('/llms.txt')).text(), labels)
  for (const home of ['/', '/en/']) {
    const list = await page(shop, home)
    const detail = await page(shop, home + 'p/' + id)
    const card = catalog(list.data).matching('store-product')[0]
    const view = productPage(detail.data, id)
    for (const node of [card, view.querySelector('.summary')]) assert.equal(node.querySelector('.stock'), undefined)
    for (const text of [list.body, detail.body, detail.schema.mainEntityOfPage.description, card.textContent]) {
      assert.doesNotMatch(text, labels)
    }
    for (const product of [list.data.products[0], detail.data.products[0]]) {
      assert.equal(product.stockDisplay, 'hidden')
      assert.equal(product.stock, null)
      assert.ok(!Object.hasOwn(product, 'stockBand'))
    }
    assert.equal(view.field('quantity').attrs.max, '8')
    assert.ok(view.querySelector('.product-tiers'))
    for (const item of [list.schema.itemListElement[0].item, detail.schema]) {
      assert.equal(item.offers.availability, 'https://schema.org/InStock')
      assert.equal(item.offers.priceSpecification.at(-1).eligibleQuantity.maxValue, 8)
      assert.doesNotMatch(JSON.stringify(item.additionalProperty), labels)
    }
  }
  assert.deepEqual(calls, [])
})

test('hidden and range modes keep sold-out offers visible while unlimited range has no band', async (t) => {
  const shop = await store(t)
  await shop.open(merchant())
  const ids = [await publish(shop, 'hidden', 0, 'Guide'), await publish(shop, 'range', 0, 'Book')]
  const service = await shop.admin('product', local({ fulfillment: 'manual', stockDisplay: 'range', codes: [] }))
  const { calls } = browser(t, shop)
  const summary = await (await shop.request('/llms.txt')).text()
  for (const home of ['/', '/en/']) {
    const list = await page(shop, home)
    const cards = catalog(list.data).matching('store-product')
    const sold = home === '/' ? '已售罄' : 'Sold out'
    for (const id of ids) {
      const path = home + 'p/' + id
      const detail = await page(shop, path)
      const [product] = detail.data.products
      assert.equal(product.stock, 0)
      assert.ok(!Object.hasOwn(product, 'stockBand'))
      assert.equal(detail.schema.offers.availability, 'https://schema.org/OutOfStock')
      assert.match(detail.body, /售罄|Sold out/)
      assert.match(summary.split('\n').find((line) => line.includes(shop.origin + path)), /售罄|Sold out/)
      assert.equal(cards.find((a) => a.attrs.href === path).querySelector('.stock').textContent, sold)
      const view = productPage(detail.data, id)
      assert.equal(view.querySelector('.summary').querySelector('.muted').textContent, sold)
      assert.match(view.querySelector('.purchase').textContent, /该商品已售罄|This item is sold out/)
      assert.equal(view.matching('web-code-buy').length, 0)
    }
  }
  const manual = await page(shop, '/p/' + service.id)
  assert.equal(manual.data.products[0].stock, null)
  assert.ok(!Object.hasOwn(manual.data.products[0], 'stockBand'))
  assert.match(manual.body, /有货/)
  assert.equal(productPage(manual.data, service.id).querySelector('.stock').textContent, '有货')
  assert.deepEqual(calls, [])
})

test('a masked variant never contributes a private count to a sibling offer or volume price', () => {
  const origin = 'https://store.example'
  const base = {
    name: 'Atlas', group: 'Editions', description: 'Map collection', basket: true, price: '5',
    maxQuantity: 9, tiers: [{ quantity: 3, price: '4' }],
  }
  const products = ['hidden', 'status', 'range'].map((stockDisplay, i) => ({
    ...base, stockDisplay, variant: ['Lite', 'Plus', 'Pro'][i], id: 'p_' + String(i).repeat(32),
  }))
  products[2].stockBand = 'low'
  const output = (locale, stock) => {
    const shop = { name: 'Map store', locale, open: true }
    const variants = products.map((p) => ({ ...p, stock }))
    return [
      catalogPage(origin, shop, variants), productMarkup(origin, shop, variants),
      (locale === 'en' ? englishSummary : llms)(origin, shop, variants),
    ]
  }
  for (const locale of ['zh-Hans', 'en']) {
    const expected = output(locale, null)
    assert.deepEqual(output(locale, 2), expected)
    assert.deepEqual(output(locale, 5), expected)
    const { schema } = expected[1]
    assert.deepEqual(schema.isVariantOf.hasVariant, expected[0].schema.itemListElement.slice(1).map((p) => p.item))
  }
})

test('invalid stock combinations cannot hydrate or fall through to unvalidated API data', async (t) => {
  const shop = await store(t)
  await shop.open(merchant())
  await publish(shop, 'range', 2, 'Toolkit')
  const invalid = [
    { stockDisplay: 'exact', stock: -1 },
    { stockDisplay: 'exact', stock: 3.5 },
    { stockDisplay: 'range', stock: 2 },
    { stockDisplay: 'hidden', stock: 2 },
    { stockDisplay: 'status', stock: 2 },
    { stockDisplay: 'range', stock: 0, stockBand: 'low' },
    { stockDisplay: 'range', stock: null, stockBand: 'other' },
    { stockDisplay: 'hidden', stock: null, stockBand: 'low' },
    { stockDisplay: 'status', stock: null, stockBand: 'medium' },
    { stockDisplay: 'exact', stock: 25, stockBand: 'high' },
    { stockDisplay: 'private', stock: null },
  ]
  const doc = await documentFor(shop, '/en/')
  const script = doc.getElementById('store-data')
  const original = JSON.parse(script.textContent)
  let response
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(response))
  for (const fields of invalid) {
    const products = [{ ...original.products[0], stockBand: undefined, ...fields }]
    response = { ...original, products }
    script.textContent = JSON.stringify(response)
    await assert.rejects(getShop('/en/', doc), { code: 'translation' })
    await assert.rejects(getShop('/basket', null), { code: 'network' })
  }
  assert.equal(fetch.mock.callCount(), invalid.length)
  response = await shop.data('/api/shop')
  assert.deepEqual(await rendered(shop, '/'), response)
  const chinese = await documentFor(shop, '/')
  const stock = chinese.getElementById('store-data')
  const parsed = JSON.parse(stock.textContent)
  parsed.products[0].stock = 2
  stock.textContent = JSON.stringify(parsed)
  assert.deepEqual(await getShop('/', chinese), response)
  assert.equal(fetch.mock.callCount(), invalid.length + 1)
  assert.deepEqual(await getShop('/basket', null), response)
})
