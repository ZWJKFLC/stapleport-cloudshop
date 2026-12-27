import test from 'node:test'
import assert from 'node:assert/strict'
import { local, merchant, store } from './shop-fixture.js'
import { basketCase } from './basket-fixture.js'
import { browser, rendered } from './basket-browser-fixture.js'
import { requestQuote } from '../public/store/api.js'
import { BASKET, safeMessage, validBasketItems, validBasketOrder, validQuote } from '../public/store/model.js'
import { findReceipt, loadOrder, placeOrder, unfinished } from '../public/store/receipts.js'
import { productPage } from '../public/store/product.js'
import { basketPage } from '../public/store/basket.js'
import { basketLink } from '../public/store/basket-controls.js'
import { matchesEstimate, planBasket } from '../public/store/basket-lines.js'
import { addProduct, basketKey, eligible, readBasket, updateBasket } from '../public/store/basket-store.js'

const selections = (items) => items.map(({ productId, quantity }) => ({ productId, quantity }))
const buy = (page) => page.matching('basket-checkout')[0]

async function setup(t) {
  const shop = await store(t)
  const firstProduct = local({ codes: ['FIRST', 'NEXT', 'LAST'], maxQuantity: 3, instructions: 'GUIDE' })
  const { id } = await shop.open(merchant({ firstProduct }))
  const body = await basketCase(shop, id)
  const data = await shop.data('/api/shop')
  const entries = selections(body.items)
  return { shop, body, data, entries, ...browser(t, shop) }
}

test('adding product options updates the navigation, storing only IDs and quantities', async (t) => {
  const { shop, body, calls, entries, storage } = await setup(t)
  const link = basketLink(false)
  assert.equal(link.attrs.href, '/basket')
  assert.equal(link.textContent, '购物车')
  for (const { productId, quantity } of body.items) {
    const page = productPage(await rendered(shop, '/p/' + productId), productId)
    assert.equal(page.matching('web-code-buy')[0].disabled, false)
    page.field('coupon').input('ALL10')
    for (let i = 0; i < quantity; i++) page.matching('basket-add')[0].events.click()
    assert.match(page.textContent, /已加入购物车.*查看购物车/)
  }
  assert.equal(link.textContent, '购物车3')
  assert.deepEqual([...storage], [[basketKey, JSON.stringify(entries)]])
  const page = productPage(await rendered(shop, '/p/' + entries[0].productId), entries[0].productId)
  page.field('quantity').input('2')
  page.matching('basket-add')[0].events.click()
  assert.match(page.textContent, /超过该商品限购或库存/)
  assert.deepEqual(readBasket(), entries)
  const { id } = await shop.admin('product', local({ fulfillment: 'manual', codes: [], prompt: '格式' }))
  const manual = productPage(await rendered(shop, '/p/' + id), id)
  assert.equal(manual.matching('basket-add').length, 0)
  assert.equal(manual.matching('web-code-buy').length, 1)
  assert.deepEqual(calls, [])
  assert.equal(shop.sim.records.size, 0)
})

test('editing the cart invalidates the preview and confirmed totals create one address and one receipt', async (t) => {
  const { shop, body, calls, storage, pages, data, entries } = await setup(t)
  updateBasket([], body.items)
  const page = basketPage(data)
  assert.match(page.textContent, /双语字典 · 年版/)
  assert.match(page.textContent, /标价合计13.5 USDT阶梯优惠−2.499998 USDT预计合计11.000002USDT/)
  assert.deepEqual(calls, [])
  page.field('basket-coupon').input('all10')
  await Promise.all([page.submit(), page.submit()])
  const { expectedAmount, ...input } = body
  assert.deepEqual(calls, [{ path: '/api/quote', body: input, proof: undefined }])
  assert.equal(buy(page).textContent, '确认 ' + expectedAmount + ' USDT 并下单')
  assert.match(page.textContent, /优惠码抵扣−1.1 USDT最终应付9.900002USDT/)
  let blocked = false
  buy(page).events.click({ detail: 2, preventDefault: () => (blocked = true) })
  assert(blocked)
  page.matching('basket-decrease')[0].events.click()
  assert.equal(page.field('basket-coupon').value, 'all10')
  assert.equal(buy(page).textContent, '核算总价')
  assert.match(page.textContent, /预计合计8.25USDT/)
  page.matching('basket-increase')[0].events.click()
  await page.submit()
  page.field('basket-coupon').input('INVALID')
  assert.equal(buy(page).textContent, '核算总价')
  await page.submit()
  assert.match(page.textContent, /优惠码无效/)
  page.field('basket-coupon').input('ALL10')
  await page.submit()
  assert.deepEqual([...storage], [[basketKey, JSON.stringify(entries)]])
  assert.equal(shop.sim.records.size, 0)
  assert.equal((await shop.dash()).coupons[0].used, 0)
  await Promise.all([page.submit(), page.submit()])
  assert.deepEqual(calls.filter((c) => c.path === '/api/orders').map((c) => c.body), [body])
  assert.equal(shop.sim.records.size, 1)
  const receipt = unfinished(BASKET)
  assert.deepEqual(pages, ['/order/' + receipt.id])
  assert.equal(storage.has(basketKey), false)
  assert.equal(storage.size, 1)
  assert.doesNotMatch(JSON.stringify([...storage]), /ALL10|双语字典|GUIDE|9\.900002/)
  const pending = await loadOrder(receipt)
  assert(validBasketOrder(pending, body))
  assert(!validBasketOrder({ ...pending, codes: ['not delivered'] }))
  assert(!validBasketOrder(pending, { ...body, expectedAmount: '9' }))
  shop.sim.fund(pending.address)
  shop.sim.step()
  const delivered = await loadOrder(receipt, 'check')
  assert.equal(delivered.state, 'delivered')
  assert.deepEqual(delivered.codes, ['FIRST', 'NEXT', 'SECOND-KEY'])
  assert(validBasketOrder(delivered))
  assert(!validBasketOrder({ ...delivered, codes: delivered.codes.toReversed() }))
  assert(!validBasketOrder({ ...delivered, price: '9' }))
  assert.equal(unfinished(BASKET), undefined)
  assert.equal(findReceipt(receipt.id).state, 'delivered')
})

test('removing down to a single product keeps the preview but uses ordinary order parameters', async (t) => {
  const { shop, body, data, calls, pages, entries } = await setup(t)
  updateBasket([], entries)
  const page = basketPage(data)
  page.matching('basket-remove')[1].events.click()
  const [first] = body.items
  const { version, ...input } = first
  assert.deepEqual(readBasket(), [entries[0]])
  assert.equal(buy(page).textContent, '核算总价')
  assert.doesNotMatch(page.textContent, /全店优惠码/)
  await page.submit()
  assert.deepEqual(calls, [{ path: '/api/quote', proof: undefined, body: input }])
  assert.equal(buy(page).textContent, '确认 8.000002 USDT 并下单')
  assert.equal(shop.sim.records.size, 0)
  await page.submit()
  assert.deepEqual(calls[1].body, { ...input, version, expectedAmount: '8.000002' })
  assert.equal(shop.sim.records.size, 1)
  assert.deepEqual(pages, ['/order/' + unfinished(input.productId).id])
  assert.deepEqual(readBasket(), [])
})

test('cross-tab edits and removal of unavailable products cannot submit an old selection', async (t) => {
  const { shop, calls, data, entries } = await setup(t)
  updateBasket([], entries)
  const page = basketPage(data)
  await page.submit()
  const [first] = entries
  updateBasket(entries, [first])
  await page.submit()
  assert.match(page.textContent, /购物车已在其他页面更新/)
  assert.deepEqual(readBasket(), [first])
  assert.throws(() => updateBasket(entries, []), { code: 'basket_changed' })
  const unlisted = basketPage({ ...data, products: [] })
  assert.match(unlisted.textContent, /此商品已下架/)
  assert.equal(buy(unlisted).disabled, true)
  await unlisted.submit()
  unlisted.matching('basket-remove')[0].events.click()
  assert.match(unlisted.textContent, /购物车是空的/)
  assert.deepEqual(readBasket(), [])
  assert.deepEqual(calls.map((c) => c.path), ['/api/quote'])
  assert.equal(shop.sim.records.size, 0)
})

test('unconfirmed and pending orders stay reachable without consuming a newly edited cart', async (t) => {
  const { shop, body, calls, pages, entries } = await setup(t)
  const send = shop.request
  let offline = false
  shop.request = async (...args) => {
    if (offline) throw new TypeError('offline')
    const response = await send(...args)
    if (args[0] === '/api/orders') {
      offline = true
      throw new TypeError('lost response')
    }
    return response
  }
  await assert.rejects(placeOrder(body), TypeError)
  const draft = unfinished(BASKET)
  assert.equal(draft.id, null)
  assert.equal(shop.sim.records.size, 1)
  offline = false
  const changed = entries.map((item) => ({ ...item, quantity: 1 }))
  updateBasket([], changed)
  const data = await shop.data('/api/shop')
  const page = basketPage(data)
  assert.equal(buy(page).disabled, true)
  await page.matching('basket-recover')[0].events.click()
  const prior = unfinished(BASKET)
  assert.equal(prior.proof, draft.proof)
  assert.deepEqual(pages, ['/order/' + prior.id])
  assert.deepEqual(readBasket(), changed)
  assert.deepEqual(calls.map((item) => item.path), ['/api/orders', '/api/order', '/api/order'])
  assert(calls.every((item) => item.proof === draft.proof))
  assert.equal(shop.sim.records.size, 1)
  const view = basketPage(data)
  assert.equal(view.querySelector('.prior').querySelector('a').attrs.href, pages[0])
})

test('another tab completing checkout during a preview redirects to the prior order and preserves quantities', async (t) => {
  const { shop, body, data, calls, pages, entries } = await setup(t)
  updateBasket([], entries)
  const page = basketPage(data)
  await page.submit()
  const order = await placeOrder(body)
  await page.submit()
  assert.deepEqual(pages, ['/order/' + order.id])
  assert.deepEqual(readBasket(), entries)
  assert.equal(shop.sim.records.size, 1)
  assert.deepEqual(calls.map((item) => item.path), ['/api/quote', '/api/orders'])
})

test('cart changes made while a confirmed order is in flight survive the redirect', async (t) => {
  const { shop, data, entries, pages } = await setup(t)
  const selected = [entries[0]]
  updateBasket([], entries)
  const page = basketPage(data)
  await page.submit()
  const send = shop.request
  shop.request = async (...args) => {
    const response = await send(...args)
    if (args[0] === '/api/orders') updateBasket(entries, selected)
    return response
  }
  await page.submit()
  assert.equal(shop.sim.records.size, 1)
  assert.deepEqual(pages, ['/order/' + unfinished(BASKET).id])
  assert.deepEqual(readBasket(), selected)
})

test('pending cart orders must be acknowledged before a second checkout can be confirmed', async (t) => {
  const { shop, body, entries, calls } = await setup(t)
  const original = await placeOrder(body)
  const second = body.items[1]
  await shop.admin('product', local({ id: second.productId, price: '3', codes: ['SECOND-COPY'] }))
  updateBasket([], entries.map((item) => ({ ...item, quantity: 1 })))
  const page = basketPage(await shop.data('/api/shop'))
  assert.equal(page.querySelector('.prior').querySelector('a').attrs.href, '/order/' + original.id)
  await page.submit()
  assert.equal(buy(page).textContent, '确认 8.25 USDT 并下单')
  assert.equal(buy(page).disabled, true)
  await page.submit()
  assert.deepEqual(calls.map((item) => item.path), ['/api/orders', '/api/quote'])
  const confirm = page.field('basket-confirm')
  confirm.checked = true
  confirm.events.change()
  assert.equal(buy(page).disabled, false)
  await page.submit()
  assert.equal(shop.sim.records.size, 2)
  assert.deepEqual(readBasket(), [])
})

test('when product versions change after a quote, confirm keeps the cart and offers a fresh review', async (t) => {
  const { shop, body, data, calls, pages, entries } = await setup(t)
  updateBasket([], entries)
  const page = basketPage(data)
  await page.submit()
  const id = body.items[0].productId
  await shop.admin('product', local({ id, codes: [], name: '新版', price: '6' }))
  await page.submit()
  assert.match(page.textContent, /价格或优惠已变更.*重新载入/)
  assert.equal(buy(page).disabled, true)
  assert.deepEqual(readBasket(), entries)
  assert.deepEqual(calls.map((item) => item.path), ['/api/quote', '/api/orders'])
  assert.equal(shop.sim.records.size, 0)
  assert.equal(unfinished(BASKET), undefined)
  assert.deepEqual(pages, [])
})

test('eligibility, stock and per-product and ten-item limits are checked before any request', async (t) => {
  const { data, storage, calls, entries, body } = await setup(t)
  const product = { ...data.products[0], stock: null, maxQuantity: 10 }
  const other = { ...data.products[1], stock: 4, maxQuantity: 3 }
  for (const patch of [
    { basket: false }, { basket: undefined }, { version: undefined }, { version: -1 },
    { fulfillment: 'manual' }, { prompt: '语言偏好' }, { id: BASKET },
  ]) {
    assert(!eligible({ ...product, ...patch }))
    assert.throws(() => addProduct({ ...product, ...patch }, 1), { code: 'basket_unavailable' })
  }
  for (const quantity of [0, 1.5, -1, 4]) {
    assert.throws(() => addProduct(other, quantity), { code: 'basket_quantity' })
  }
  assert.throws(() => addProduct({ ...other, stock: 1 }, 2), { code: 'basket_quantity' })
  addProduct(product, 9)
  assert.throws(() => addProduct(other, 2), { code: 'basket_limit' })
  addProduct(other, 1)
  assert.equal(readBasket().length, 2)
  assert.throws(() => addProduct(product, 1), { code: 'basket_limit' })
  for (const raw of ['{', '{}', 'a'.repeat(4097), JSON.stringify([entries[0], entries[0]])]) {
    storage.set(basketKey, raw)
    assert.deepEqual(readBasket(), [])
  }
  const [a, b] = body.items
  for (const items of [
    [a], [a, a], [a, null], [a, { ...b, quantity: 9 }], [b, { ...a, version: -1 }],
    [a, { ...b, price: '1e6' }], [a, { ...b, productId: BASKET }],
  ]) {
    assert(!validBasketItems(items))
    await assert.rejects(requestQuote({ ...body, items }), { code: 'basket_unavailable' })
  }
  localStorage.setItem = () => {}
  assert.throws(() => addProduct(product, 1), { code: 'storage' })
  assert.deepEqual(calls, [])
})

test('member codes stay in the optional coupon field and the quote body only', async (t) => {
  const { shop, body, calls, data, entries, storage, pages } = await setup(t)
  const code = 'VIP-' + 'C'.repeat(20)
  assert(!safeMessage('会员码 ' + code))
  assert(!safeMessage(code.toLowerCase()))
  const product = productPage(data, body.items[0].productId)
  updateBasket([], entries)
  const cart = basketPage(data)
  for (const [page, id] of [[product, 'coupon'], [cart, 'basket-coupon']]) {
    const field = page.field(id)
    assert.equal(field.attrs.placeholder, '或会员码')
    assert.equal(field.attrs.autocomplete, 'off')
    assert.match(field.attrs['aria-label'], /优惠码或会员码（选填）/)
    field.input(code.toLowerCase())
    await page.submit()
    assert.match(page.textContent, /优惠码无效/)
    assert.equal(calls.at(-1).body.coupon, code)
    assert.equal(calls.at(-1).proof, undefined)
    assert.deepEqual([...storage], [[basketKey, JSON.stringify(entries)]])
  }
  assert.deepEqual(calls.map((call) => call.path), ['/api/quote', '/api/quote'])
  assert.equal(shop.sim.records.size, 0)
  assert.deepEqual(pages, [])
})

test('line metadata, exact unit prices and quote arithmetic must agree before confirmation', async (t) => {
  const { body, calls, data, entries } = await setup(t)
  const plan = planBasket(entries, data.products)
  const quote = await requestQuote({
    ...body,
    answer: 'excluded',
    items: body.items.map((item) => ({ ...item, amount: '7', codes: ['excluded'] })),
  })
  assert.deepEqual(calls[0], {
    path: '/api/quote',
    proof: undefined,
    body: { ...plan.input, coupon: body.coupon },
  })
  assert(validQuote(body, quote))
  assert(matchesEstimate(plan, quote))
  const [a, b] = quote.items
  for (const patch of [
    { discount: '0' }, { amount: '9.90' }, { unitPrice: '11' }, { couponDiscount: '0' },
    { items: [a, a] }, { items: [b, a] }, { items: [a, { ...b, quantity: 2 }] },
    { items: [{ ...a, amount: '8.000003' }, { ...b, amount: '2.999999' }] },
    { items: [{ ...a, price: '4' }, b] },
  ]) assert(!validQuote(body, { ...quote, ...patch }))
  const balanced = { ...quote, items: [{ ...a, amount: '8.000004' }, { ...b, amount: '2.999998' }] }
  assert(validQuote(body, balanced))
  assert(!matchesEstimate(plan, balanced))
  assert(!matchesEstimate(plan, { ...quote, items: [a, { ...b, variant: '新规格' }] }))
})
