import test from 'node:test'
import assert from 'node:assert/strict'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, proof, purchase, store } from './shop-fixture.js'
import { requestLoyalty, requestOrder, requestQuote } from '../public/store/api.js'
import { loyaltyPanel } from '../public/store/loyalty.js'
import { BASKET, STATES, WEEK } from '../public/store/model.js'
import { orderPage } from '../public/store/orders.js'
import { orderSummary } from '../public/store/payment.js'

const createdAt = Date.now() - 60_000
const order = {
  id: 'o_' + '1'.repeat(32),
  productId: 'p_' + '2'.repeat(32),
  name: 'Workshop',
  state: 'delivered',
  loyalty: true,
  fulfillment: 'manual',
  delivery: 'Offline sample',
  quantity: 1,
  price: '5',
  discount: '0',
  amount: '5',
  received: '5',
  codes: [],
  createdAt,
  accessUntil: createdAt + WEEK,
}
const receipt = {
  id: order.id,
  productId: order.productId,
  proof: 'wc_' + 'a'.repeat(64),
  createdAt,
  accessUntil: order.accessUntil,
  state: 'pending',
}
const benefit = { name: '金卡', code: 'VIP-' + 'ABC123DE45'.repeat(2), percent: '5' }

function browser(t, reply = () => Response.json(benefit)) {
  const requests = []
  const copies = []
  let page
  function element(tag) {
    const node = new Element(tag)
    Object.defineProperty(node, 'isConnected', { get: () => !!page?.nodes.includes(node) })
    return node
  }
  const globals = {
    document: Object.assign(new EventTarget(), {
      hidden: false,
      createElement: element,
      createElementNS: (_, tag) => element(tag),
    }),
    window: new EventTarget(),
    navigator: { clipboard: { writeText: async (value) => copies.push(value) } },
    localStorage: {
      setItem: () => assert.fail('unexpected storage write'),
      getItem: () => assert.fail('unexpected storage read'),
    },
  }
  t.after(() => globals.window.dispatchEvent(new Event('pagehide')))
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests.push({ path, ...options })
    return reply(path, options)
  })
  function show(data = order, record = receipt) {
    page = orderPage(data.id, null, { order: data, receipt: record })
    return page
  }
  return { requests, copies, show }
}

test('only an eligible delivered order with its matching live receipt can offer a member code', async (t) => {
  const { requests } = browser(t)
  for (const state of STATES.filter((state) => state !== 'delivered'))
    assert.equal(loyaltyPanel({ ...order, state }, receipt), null)
  for (const loyalty of [undefined, false, 1, 'true', {}])
    assert.equal(loyaltyPanel({ ...order, loyalty }, receipt), null)
  for (const change of [{ id: 'o_other' }, { productId: 'p_other' }, { proof: 'bad' }, { accessUntil: createdAt }])
    assert.equal(loyaltyPanel(order, { ...receipt, ...change }), null)
  const expired = { accessUntil: createdAt }
  assert.equal(loyaltyPanel({ ...order, ...expired }, { ...receipt, ...expired }), null)
  assert.equal(loyaltyPanel(order, undefined), null)
  for (const productId of [order.productId, BASKET]) {
    const panel = loyaltyPanel({ ...order, productId }, { ...receipt, productId })
    assert.equal(panel.node.matching('loyalty-claim').length, 1)
    panel.destroy()
  }
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(requestLoyalty(receipt, cancelled.signal), { code: 'cancelled' })
  await assert.rejects(requestLoyalty({}), { code: 'missing' })
  assert.equal(requests.length, 0)
})

test('claim requires an explicit same-origin POST and only a visible code can be copied', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { requests, copies, show } = browser(t)
  const page = show()
  const panel = page.matching('order-loyalty')[0]
  const button = panel.matching('loyalty-claim')[0]
  assert.equal(requests.length, 0)
  assert.equal(button.attrs['aria-expanded'], 'false')
  assert.match(panel.textContent, /自营商品.*优惠码框.*已完成的订单.*同一单不能叠加.*自行保存.*查单、取码或提款.*重新领取/)
  assert.ok(!page.textContent.includes(receipt.proof))
  assert.ok(!page.textContent.includes(benefit.code))
  await Promise.all([button.events.click(), button.events.click()])
  assert.equal(requests.length, 1)
  const [request] = requests
  assert.equal(request.path, '/api/order/loyalty')
  assert.equal(request.method, 'POST')
  assert.equal(request.headers.Authorization, 'Bearer ' + receipt.proof)
  assert.equal(request.headers['Content-Type'], 'application/json')
  assert.equal(request.body, '{}')
  assert.equal(request.mode, 'same-origin')
  assert.equal(request.credentials, 'omit')
  assert.equal(request.cache, 'no-store')
  assert.equal(request.redirect, 'error')
  assert.equal(request.referrerPolicy, 'no-referrer')
  assert.equal(button.attrs['aria-expanded'], 'true')
  assert.match(panel.textContent, /金卡减免 5%/)
  assert.equal(panel.matching('loyalty-code')[0].textContent, benefit.code)
  assert.ok(!page.nodes.some(({ attrs }) => JSON.stringify(attrs).includes(benefit.code)))
  const copy = panel.matching('loyalty-copy')[0]
  await copy.events.click()
  assert.deepEqual(copies, [benefit.code])
  await button.events.click()
  assert.equal(requests.length, 1)
  assert.ok(!page.textContent.includes(benefit.code))
  await copy.events.click()
  assert.deepEqual(copies, [benefit.code])
  await button.events.click()
  assert.equal(requests.length, 2)
  t.mock.timers.tick(30_000)
  assert.ok(!page.textContent.includes(benefit.code))
  assert.equal(button.attrs['aria-expanded'], 'false')
})

test('hiding or leaving the page destroys a revealed benefit and cancels in-flight claims', async (t) => {
  const pending = Promise.withResolvers()
  let slow = false
  const { show, requests } = browser(t, () => slow ? pending.promise : Response.json(benefit))
  const page = show()
  const panel = page.matching('order-loyalty')[0]
  const button = panel.matching('loyalty-claim')[0]
  await button.events.click()
  assert.ok(panel.textContent.includes(benefit.code))
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.ok(!panel.textContent.includes(benefit.code))
  assert.ok(!page.textContent.includes(benefit.code))
  await button.events.click()
  assert.equal(requests.length, 1)
  document.hidden = false
  slow = true
  const next = show().matching('order-loyalty')[0]
  const flight = next.matching('loyalty-claim')[0].events.click()
  assert.equal(requests.length, 2)
  assert.equal(requests[1].signal.aborted, false)
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(requests[1].signal.aborted, true)
  pending.resolve(Response.json(benefit))
  await flight
  assert.ok(!next.textContent.includes(benefit.code))
})

test('disabled, invalid and unavailable responses leave no member data and allow an explicit retry', async (t) => {
  let reply
  const { show, requests } = browser(t, () => reply())
  const panel = show().matching('order-loyalty')[0]
  const button = panel.matching('loyalty-claim')[0]
  for (const [status, error, text] of [
    [403, 'loyalty_unavailable', /暂停会员折扣/],
    [409, 'invalid_coupon', /已失效或被停用/],
    [404, 'not_found', /凭证无效或已过期/],
    [503, 'unknown', /稍后重试/],
  ]) {
    reply = () => Response.json({ ...benefit, error }, { status })
    await button.events.click()
    assert.match(panel.textContent, text)
    assert.ok(!panel.textContent.includes(benefit.code))
    assert.equal(button.disabled, false)
  }
  reply = () => { throw new TypeError('offline') }
  await button.events.click()
  assert.match(panel.textContent, /稍后重试/)
  reply = () => Response.json(benefit)
  await button.events.click()
  assert.equal(requests.length, 6)
  assert.equal(panel.matching('loyalty-code')[0].textContent, benefit.code)
  assert.doesNotMatch(panel.textContent, /稍后重试/)
})

test('invalid codes, names and percentages are not shown and literal names remain plain text', async (t) => {
  let fields
  const { show } = browser(t, () => Response.json({ ...benefit, ...fields }))
  const panel = show().matching('order-loyalty')[0]
  const button = panel.matching('loyalty-claim')[0]
  for (fields of [
    { code: benefit.code.toLowerCase() },
    { code: 'VIP-' + 'X'.repeat(20) },
    { code: benefit.code + 'A' },
    { code: benefit.code.slice(0, -1) },
    { code: receipt.proof },
    { name: '  ' },
    { name: 'x'.repeat(33) },
    { name: 'x\u2028y' },
    { name: 'x\u202ey' },
    { percent: 5 },
    { percent: '0.00' },
    { percent: '100' },
    { percent: '1.001' },
    { percent: '1e1' },
  ]) {
    await button.events.click()
    assert.equal(panel.matching('loyalty-code').length, 0)
    assert.ok(!panel.textContent.includes(receipt.proof))
    assert.equal(button.disabled, false)
  }
  for (const percent of ['0.01', '99.99']) {
    fields = { name: '<b>VIP</b>', percent }
    await button.events.click()
    assert.equal(panel.matching('loyalty-tier')[0].textContent, fields.name + '减免 ' + percent + '%')
    assert.equal(panel.querySelectorAll('b').length, 0)
    await button.events.click()
  }
})

test('the ticket form never forwards a member code', async (t) => {
  const { requests, show } = browser(t)
  const page = show()
  const form = page.querySelector('.tickets')
  form.field('ticket-body').input('Help with ' + benefit.code.toLowerCase())
  await form.submit()
  assert.match(form.textContent, /请移除凭证、卡密、会员码/)
  assert.equal(requests.length, 0)
})

test('a buyer can claim, reuse and upgrade one code with the local shop, then see a merchant pause', async (t) => {
  const shop = await store(t)
  const firstProduct = local({ price: '5', codes: ['MOCK-FIRST', 'MOCK-SECOND'] })
  const { id } = await shop.open(merchant({ firstProduct }))
  const levels = [
    { name: '银卡', minimum: '1', percent: '5' },
    { name: '金卡', minimum: '9', percent: '10' },
  ]
  await shop.admin('loyalty', { active: true, version: 0, levels })
  const { show } = browser(t, (path, options) =>
    shop.request(path, options.body && JSON.parse(options.body), options.headers.Authorization?.slice(7)),
  )
  async function complete(terms) {
    const buyer = { productId: id, proof: proof() }
    const pending = await requestOrder(buyer, 'create', terms)
    shop.sim.fund(pending.address)
    shop.sim.step()
    const data = await requestOrder(buyer, 'check')
    const record = { ...buyer, id: data.id, createdAt: data.createdAt, accessUntil: data.accessUntil }
    const panel = show(data, record).matching('order-loyalty')[0]
    assert.ok(panel)
    return { panel, record, click: panel.matching('loyalty-claim')[0].events.click }
  }
  const first = await complete(purchase(id, { price: '5' }))
  assert.equal((await shop.admin('loyalty')).issued, 0)
  await first.click()
  assert.equal(first.panel.matching('loyalty-tier')[0].textContent, '银卡减免 5%')
  const code = first.panel.matching('loyalty-code')[0].textContent
  await first.click()
  const terms = purchase(id, { price: '5', coupon: code })
  const quote = await requestQuote(terms)
  assert.equal(quote.amount, '4.75')
  const repeat = await complete({ ...terms, expectedAmount: quote.amount })
  await repeat.click()
  assert.equal(repeat.panel.matching('loyalty-tier')[0].textContent, '金卡减免 10%')
  assert.ok(repeat.panel.matching('loyalty-code')[0].textContent === code)
  const settings = await shop.admin('loyalty')
  assert.equal(settings.issued, 1)
  assert.equal(settings.repeatOrders, 1)
  await repeat.click()
  await shop.admin('loyalty', { active: false, version: settings.version, levels })
  await repeat.click()
  assert.match(repeat.panel.textContent, /暂停会员折扣/)
  assert.ok(!repeat.panel.textContent.includes(code))
  const refreshed = await requestOrder(repeat.record)
  assert.equal(show(refreshed, repeat.record).matching('order-loyalty').length, 0)
})

test('basket details distinguish the original unit price from a volume subtotal before coupons', (t) => {
  browser(t)
  const details = orderSummary({
    ...order,
    productId: BASKET,
    items: [
      { name: 'First', quantity: 2, price: '7.2', amount: '13' },
      { name: 'Second', quantity: 1, price: '2', amount: '2.00' },
    ],
    tierDiscount: '1.4',
    couponDiscount: '1',
    price: '16.4',
    amount: '14',
  })
  const [first, second] = details.matching('basket-line')
  assert.match(first.textContent, /原单价 7.2 USDT阶梯价小计 13 USDT/)
  assert.match(second.textContent, /原单价 2 USDT小计 2.00 USDT/)
  assert.match(details.textContent, /数量优惠−1.4 USDT优惠码减免−1 USDT应付14USDT/)
})
