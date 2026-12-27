import test from 'node:test'
import assert from 'node:assert/strict'
import { local, merchant, store } from './shop-fixture.js'
import { browser, documentFor, Element, rendered } from './basket-browser-fixture.js'
import { catalog } from '../public/store/catalog.js'
import { productPage } from '../public/store/product.js'
import { productArt, shopMark } from '../public/store/art.js'
import { message } from '../public/store/ui.js'

async function tiered(shop) {
  const firstProduct = local({
    group: 'Desk',
    variant: '普通版',
    rank: 2,
    stockDisplay: 'status',
    maxQuantity: 3,
    codes: ['ONE', 'TWO', 'THREE', 'FOUR'],
  })
  const { id } = await shop.open(merchant({ firstProduct }))
  const tiers = [
    { quantity: 2, price: '4.75' },
    { quantity: 3, price: '3.333333' },
  ]
  await shop.admin('tiers', { productId: id, tiers })
  await shop.admin('coupon', { code: 'BULK', percent: '10', limit: 3 })
  return id
}

test('catalog and product pages show visible variants in rank order without another shop read', async (t) => {
  const shop = await store(t)
  const id = await tiered(shop)
  const service = await shop.admin(
    'product',
    local({
      group: 'DESK',
      variant: '专业版',
      rank: 8,
      codes: [],
      fulfillment: 'manual',
      prompt: '语言偏好',
    }),
  )
  const other = await shop.admin('product', local({ name: '单独的商品', codes: [] }))
  const { calls } = browser(t, shop)
  const list = await rendered(shop, '/')
  assert.deepEqual(list, await shop.data('/api/shop'))
  const home = catalog(list)
  assert.deepEqual(
    home.matching('store-product').map((a) => a.attrs.href),
    [service.id, id, other.id].map((pid) => '/p/' + pid),
  )
  assert.match(home.textContent, /专业版.*人工交付.*普通版.*自动交付.*阶梯价/)
  home.field('search').input('专业 desk')
  assert.deepEqual(home.matching('store-product').map((a) => a.attrs.href), ['/p/' + service.id])
  const data = await rendered(shop, '/p/' + id)
  assert.deepEqual(data.products, [list.products[1], list.products[0]])
  const page = productPage(data, id)
  const variants = page.matching('product-variant')
  assert.deepEqual(variants.map((a) => a.attrs.href), ['/p/' + service.id, '/p/' + id])
  assert.equal(variants[1].attrs['aria-current'], 'page')
  assert.match(page.textContent, /有货/)
  assert.doesNotMatch(page.textContent, /库存 4|单独的商品|语言偏好/)
  assert.equal(page.field('quantity').attrs.max, '3')
  assert.equal(page.field('answer'), undefined)
  assert.deepEqual(calls, [])
})

test('coupon previews create no receipt or payment and expire on quantity or coupon edits', async (t) => {
  const shop = await store(t)
  const id = await tiered(shop)
  const { calls, storage, pages } = browser(t, shop)
  const data = await rendered(shop, '/p/' + id)
  const page = productPage(data, id)
  const [buy] = page.matching('web-code-buy')
  page.field('quantity').input('2')
  page.field('coupon').input('bulk')
  assert.equal(buy.textContent, '核算优惠')
  await Promise.all([page.submit(), page.submit()])
  assert.deepEqual(calls, [
    {
      path: '/api/quote',
      proof: undefined,
      body: { productId: id, quantity: 2, price: '5.25', coupon: 'BULK' },
    },
  ])
  assert.equal(buy.textContent, '确认 8.55 USDT 并下单')
  let prevented = false
  buy.events.click({ detail: 2, preventDefault: () => (prevented = true) })
  assert.equal(prevented, true)
  assert.match(page.textContent, /阶梯优惠.*−1 USDT.*优惠码抵扣.*−0.95 USDT.*最终应付8.55USDT/)
  page.field('quantity').input('3')
  assert.equal(buy.textContent, '核算优惠')
  await page.submit()
  assert.equal(buy.textContent, '确认 9 USDT 并下单')
  page.field('coupon').input('OTHER')
  assert.equal(buy.textContent, '核算优惠')
  await page.submit()
  assert.match(page.textContent, /优惠码无效/)
  page.field('coupon').input('BULK')
  await page.submit()
  assert.equal(storage.size, 0)
  assert.equal(shop.sim.records.size, 0)
  assert.deepEqual((await shop.dash()).orders, [])
  assert.equal((await shop.dash()).coupons[0].used, 0)
  assert.deepEqual(pages, [])
  await Promise.all([page.submit(), page.submit()])
  assert.deepEqual(calls.map((item) => item.path), [...Array(4).fill('/api/quote'), '/api/orders'])
  assert.deepEqual(calls.at(-1).body, {
    productId: id,
    quantity: 3,
    price: '5.25',
    coupon: 'BULK',
    expectedAmount: '9',
    version: data.products[0].version,
  })
  assert.match(calls.at(-1).proof, /^wc_[0-9a-f]{64}$/)
  assert.equal(shop.sim.records.size, 1)
  assert.equal((await shop.dash()).orders[0].amount, '9')
  assert.equal(pages.length, 1)
  assert.match(pages[0], /^\/order\/o_/)
})

test('a local tier needs one submission and no quote, with invalid quantities blocked', async (t) => {
  const shop = await store(t)
  const id = await tiered(shop)
  const { calls } = browser(t, shop)
  const page = productPage(await rendered(shop, '/p/' + id), id)
  const [buy] = page.matching('web-code-buy')
  for (const invalid of ['4', '1.5', '0', '']) {
    page.field('quantity').input(invalid)
    assert.equal(buy.disabled, true)
    await page.submit()
  }
  page.field('quantity').input('3')
  assert.equal(buy.textContent, '创建订单')
  assert.match(page.textContent, /最终应付9.999999USDT/)
  await page.submit()
  assert.deepEqual(calls.map((item) => item.path), ['/api/orders'])
  assert.equal(calls[0].body.expectedAmount, '9.999999')
  assert.ok(!('coupon' in calls[0].body || 'answer' in calls[0].body))
})

test('manual answers only reach checkout after confirmation and never enter receipts', async (t) => {
  const shop = await store(t)
  const firstProduct = local({ fulfillment: 'manual', codes: [], prompt: '填写希望使用的语言' })
  const { id } = await shop.open(merchant({ firstProduct }))
  await shop.admin('coupon', { code: 'SAVE', discount: '0.25', limit: 1 })
  const { storage, calls } = browser(t, shop)
  const page = productPage(await rendered(shop, '/p/' + id), id)
  const [buy] = page.matching('web-code-buy')
  assert.match(page.textContent, /人工交付.*填写希望使用的语言/)
  assert.doesNotMatch(page.textContent, /启动采购|取码/)
  const answer = page.field('answer')
  assert.equal(answer.attrs.maxlength, '240')
  for (const invalid of ['', ' ', '字'.repeat(241), 'wc_' + 'a'.repeat(64), 'VIP-' + 'A'.repeat(20)]) {
    answer.input(invalid)
    assert.equal(buy.disabled, true)
    await page.submit()
  }
  assert.deepEqual(calls, [])
  answer.input('  繁体中文  ')
  page.field('coupon').input('SAVE')
  await page.submit()
  assert.equal(buy.textContent, '确认 5 USDT 并下单')
  assert.equal(calls[0].proof, undefined)
  assert.ok(!('answer' in calls[0].body))
  assert.equal(storage.size, 0)
  await page.submit()
  assert.equal(calls[1].body.answer, '繁体中文')
  assert.equal(calls[1].body.expectedAmount, '5')
  assert.equal(storage.size, 1)
  assert.doesNotMatch(JSON.stringify([...storage]), /繁体中文|SAVE/)
})

test('a changed discount after preview blocks payment and asks for a fresh total', async (t) => {
  const shop = await store(t)
  const id = await tiered(shop)
  const { storage, pages } = browser(t, shop)
  const page = productPage(await rendered(shop, '/p/' + id), id)
  page.field('coupon').input('BULK')
  await page.submit()
  await shop.admin('coupon', { code: 'BULK', percent: '5', limit: 3 })
  await page.submit()
  assert.match(page.textContent, /价格或优惠已变更.*重新载入/)
  assert.equal(page.matching('web-code-buy')[0].disabled, true)
  assert.equal(shop.sim.records.size, 0)
  assert.equal(storage.size, 0)
  assert.deepEqual(pages, [])
})

test('a hidden stock shortage lets the buyer reduce quantity without leaking an exact count', async (t) => {
  const shop = await store(t)
  const firstProduct = local({ stockDisplay: 'status', maxQuantity: 3 })
  const { id } = await shop.open(merchant({ firstProduct }))
  const { storage, calls, pages } = browser(t, shop)
  const page = productPage(await rendered(shop, '/p/' + id), id)
  assert.equal(page.field('quantity').attrs.max, '3')
  page.field('quantity').input('3')
  await page.submit()
  assert.match(page.textContent, /库存不足.*减少数量/)
  assert.doesNotMatch(page.textContent, /库存 1|先核对本机订单/)
  assert.equal(shop.sim.records.size, 0)
  assert.equal(storage.size, 0)
  page.field('quantity').input('1')
  assert.doesNotMatch(page.textContent, /库存不足/)
  await page.submit()
  assert.deepEqual(calls.map((item) => item.body.quantity), [3, 1])
  assert.equal(calls[1].body.expectedAmount, '5.25')
  assert.equal(shop.sim.records.size, 1)
  assert.equal(pages.length, 1)
})

test('a reduced limit is explained before coupon confirmation and blocks a stale submission', async (t) => {
  const shop = await store(t)
  const id = await tiered(shop)
  const { storage, calls } = browser(t, shop)
  const page = productPage(await rendered(shop, '/p/' + id), id)
  page.field('quantity').input('2')
  page.field('coupon').input('BULK')
  await shop.admin('product', local({ id, maxQuantity: 1, codes: [] }))
  await page.submit()
  assert.match(page.textContent, /超过当前限购.*重新载入/)
  assert.equal(page.matching('web-code-buy')[0].disabled, true)
  assert.deepEqual(calls.map((item) => item.path), ['/api/quote'])
  assert.equal(shop.sim.records.size, 0)
  assert.equal(storage.size, 0)
})

test('a changed manual prompt blocks checkout even with an unchanged price', async (t) => {
  const shop = await store(t)
  const firstProduct = local({ fulfillment: 'manual', codes: [] })
  const { id } = await shop.open(merchant({ firstProduct }))
  const { storage, calls } = browser(t, shop)
  const page = productPage(await rendered(shop, '/p/' + id), id)
  assert.equal(page.field('answer'), undefined)
  await shop.admin('product', { ...firstProduct, id, prompt: '语种偏好' })
  await page.submit()
  assert.ok(!('answer' in calls[0].body))
  assert.match(page.textContent, /商品信息、价格或优惠已变更.*重新载入/)
  assert.doesNotMatch(page.textContent, /先核对本机订单/)
  assert.equal(page.matching('web-code-buy')[0].disabled, true)
  assert.equal(shop.sim.records.size, 0)
  assert.equal(storage.size, 0)
})

test('both public routes honor the help flag and store-data artwork', async (t) => {
  const shop = await store(t)
  const id = await tiered(shop)
  const { calls } = browser(t, shop)
  const logo = '/media/logo/' + 'a'.repeat(32) + '.png'
  const image = '/media/' + id + '/' + 'b'.repeat(32) + '.png'
  for (const path of ['/', '/p/' + id]) {
    const doc = await documentFor(shop, path)
    const script = doc.getElementById('store-data')
    const data = JSON.parse(script.textContent)
    Object.assign(data.shop, { logo, logoAlt: '店标' })
    Object.assign(data.products[0], { image, imageAlt: '封面 <img>' })
    script.textContent = JSON.stringify(data)
    const root = new Element('div')
    root.dataset = path === '/' ? { help: '1' } : {}
    document.documentElement = {}
    document.getElementById = (target) => (target === 'app' ? root : doc.getElementById(target))
    location.pathname = path
    await import('../public/store/app.js?test=' + encodeURIComponent(path))
    const help = root.nodes.find((node) => node.attrs.href === '/help/')
    assert.equal(help?.textContent, path === '/' ? '店铺帮助' : undefined)
    const mark = root.nodes.find((node) => node.attrs.src === logo)
    const art = root.nodes.find((node) => node.attrs.src === image)
    assert.equal(mark.attrs.alt, '店标')
    assert.equal(art.attrs.alt, '封面 <img>')
    assert.equal(mark.attrs.width, mark.attrs.height)
    assert.equal(Number(art.attrs.width) / Number(art.attrs.height), 4 / 3)
    assert.equal(art.attrs.referrerpolicy, 'no-referrer')
    let fallback
    const event = { currentTarget: { replaceWith: (node) => (fallback = node) } }
    mark.events.error(event)
    assert.equal(fallback.tag, 'svg')
    art.events.error(event)
    assert.match(fallback.attrs.src, /^data:image\/svg\+xml/)
    if (path !== '/') assert.equal(root.matching('web-code-buy')[0].disabled, false)
  }
  assert.deepEqual(calls, [])
})

test('external, mismatched or malformed media paths cannot become image sources', (t) => {
  browser(t)
  const id = 'p_' + 'c'.repeat(32)
  const image = '/media/' + id + '/' + 'd'.repeat(32) + '.png'
  const logo = image.replace(id, 'logo')
  for (const path of [
    'https://example.org' + image,
    '//example.org' + image,
    'data:image/png;base64,AA==',
    image.replace(id, 'p_' + 'e'.repeat(32)),
    image + '?cache=bypass',
    image + '#image',
    image + '/other.png',
    image.replace('.png', '.svg'),
    {},
  ]) {
    assert.match(productArt({ id, image: path }).children[0].attrs.src, /^data:image\/svg\+xml/)
    assert.equal(shopMark({ logo: path }).tag, 'svg')
  }
  assert.match(productArt({ id, image: logo }).children[0].attrs.src, /^data:image\/svg\+xml/)
  assert.equal(shopMark({ logo: image }).tag, 'svg')
  assert.equal(productArt({ id, image }, 7).children[0].attrs.loading, 'lazy')
  assert.match(message({ code: 'missing' }), /查单凭证.*导入/)
  assert.match(message({ code: 'storage' }), /查单凭证/)
})
