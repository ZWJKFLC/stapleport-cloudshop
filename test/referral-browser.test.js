import assert from 'node:assert/strict'
import test from 'node:test'
import { browser, documentFor, Element } from './basket-browser-fixture.js'
import { basketCase } from './basket-fixture.js'
import { local, merchant, purchase, store } from './shop-fixture.js'
import { requestLoyalty, requestOrder, requestQuote } from '../public/store/api.js'
import { findReceipt, placeOrder, receipts } from '../public/store/receipts.js'
import { captureReferral, referralId } from '../public/store/referral.js'

const key = 'cloudshop:referral:v1'
const day = 86_400_000
const first = 'r_' + 'a'.repeat(32)
const second = 'r_' + 'b'.repeat(32)
const product = 'p_' + 'c'.repeat(32)
const base = 'https://store.example'
const fragment = (id) => '#ref=' + id
const coupon = 'VIP-' + 'A'.repeat(20)

function storefront(t, shop = { request: () => { throw new Error('unexpected request') } }) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const env = browser(t, shop)
  const session = new Map()
  const changes = []
  const nodes = []
  const state = Object.freeze({ locale: 'zh' })
  const tab = window
  let url
  const globals = {
    history: {
      state,
      replaceState(data, _, address) {
        changes.push({ data, address: String(address) })
        navigate(address)
      },
    },
    sessionStorage: {
      getItem: (name) => session.get(name) ?? null,
      setItem: (name, value) => session.set(name, value),
      removeItem: (name) => session.delete(name),
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  t.after(() => tab.dispatchEvent(new Event('pagehide')))
  document.createElement = (tag) => {
    const node = new Element(tag)
    nodes.push(node)
    node.remove = () => {
      const parent = nodes.find((item) => item.children.includes(node))
      if (parent) parent.children.splice(parent.children.indexOf(node), 1)
    }
    return node
  }
  function navigate(address) {
    url = new URL(address, base)
    Object.assign(location, { pathname: url.pathname, hash: url.hash, toString: () => url.href })
  }
  function follow(address) {
    navigate(address)
    tab.dispatchEvent(new Event('hashchange'))
  }
  function mount(address) {
    navigate(address)
    const footer = document.createElement('footer')
    captureReferral()(footer)
    return footer
  }
  return { ...env, session, state, changes, navigate, mount, follow }
}

test('product and home links preserve the URL and history state, storing only a source with its expiry', (t) => {
  const { calls, storage, session, changes, state, mount, follow } = storefront(t)
  session.set('cloudshop:telegram', 'other-tab-setting')
  storage.set('cloudshop:buyer:v1:order:local', 'saved')
  let reads = 0
  const get = () => { reads++; return 'private' }
  Object.defineProperty(document, 'referrer', { get })
  Object.defineProperty(location, 'search', { get })
  const path = '/p/' + product + '?x=%2B%2F+&x=2&coupon=' + coupon
  const footer = mount(path + fragment(first))
  assert.deepEqual(changes, [{ data: state, address: base + path }])
  assert.equal(location.hash, '')
  assert.equal(referralId(), first)
  assert.deepEqual([...session], [
    ['cloudshop:telegram', 'other-tab-setting'],
    [key, first + ':' + (Date.now() + day)],
  ])
  assert.match(footer.textContent, /推广来源.*本次会话.*24 小时.*清除来源/)
  assert.ok(!footer.textContent.includes(first))
  assert.ok(!footer.textContent.includes(coupon))
  t.mock.timers.tick(1000)
  follow('/' + fragment(second))
  assert.equal(footer.matching('referral-notice').length, 1)
  assert.equal(referralId(), second)
  assert.equal(session.get(key), second + ':' + (Date.now() + day))
  assert.deepEqual(changes[1], { data: state, address: base + '/' })
  footer.matching('referral-clear')[0].events.click()
  assert.equal(footer.children.length, 0)
  assert.equal(referralId(), undefined)
  assert.deepEqual([...session], [['cloudshop:telegram', 'other-tab-setting']])
  assert.deepEqual([...storage], [['cloudshop:buyer:v1:order:local', 'saved']])
  assert.equal(reads, 0)
  assert.equal(calls.length, 0)
})

test('malformed hashes and unrelated paths never start, replace or extend attribution', (t) => {
  const { changes, session, mount, follow } = storefront(t)
  const footer = mount('/?ref=' + first)
  assert.equal(footer.children.length, 0)
  const invalid = [
    '/?ref=' + first,
    '/#' + first,
    '/#ref=' + first.toUpperCase(),
    '/#ref=r_' + 'A'.repeat(32),
    '/#ref=' + first.slice(0, -1),
    '/#ref=' + first + 'f',
    '/#ref=' + first + '&utm=other',
    '/#ref=' + first + fragment(second),
    '/#ref=' + first + '%00',
    '/#ref=' + coupon,
    '/#ref=%72_' + 'a'.repeat(32),
    '/#x=1&ref=' + second,
    ...['/orders', '/order/o_1', '/basket', '/help/', '/admin/', '/p/p_basket', '/p/other',
      '/p/' + product + '/', '/p/' + product.toUpperCase(), '/p/' + product.slice(1)]
      .map((path) => path + fragment(first)),
  ]
  for (const address of invalid) follow(address)
  assert.equal(footer.children.length, 0)
  assert.equal(session.size, 0)
  assert.equal(changes.length, 0)
  follow('/' + fragment(second))
  const value = session.get(key)
  t.mock.timers.tick(60_000)
  for (const address of invalid) follow(address)
  assert.equal(changes.length, 1)
  assert.equal(session.get(key), value)
  assert.equal(referralId(), second)
  assert.equal(location.hash, fragment(first))
})

test('the 24 hour deadline survives remounts, expires in an open tab and rejects malformed records', (t) => {
  const { session, mount, follow } = storefront(t)
  const footer = mount('/' + fragment(first))
  const expire = session.get(key)
  t.mock.timers.tick(day - 1)
  const basket = mount('/basket')
  assert.equal(session.get(key), expire)
  assert.equal(referralId(), first)
  assert.equal(basket.matching('referral-notice').length, 1)
  t.mock.timers.tick(1)
  assert.equal(footer.children.length, 0)
  assert.equal(basket.children.length, 0)
  assert.equal(session.has(key), false)
  assert.equal(referralId(), undefined)
  for (const invalid of ['broken', first, first + ':0', first + ':' + (Date.now() + day + 1),
    first + ':' + (Date.now() + 1) + ':extra', first.toUpperCase() + ':' + (Date.now() + 1)]) {
    follow('/' + fragment(first))
    session.set(key, invalid)
    assert.equal(referralId(), undefined)
    assert.equal(session.has(key), false)
  }
})

test('a real product page shows the footer without a click event or an extra shop request', async (t) => {
  const shop = await store(t)
  const { id } = await shop.open(merchant({ firstProduct: local() }))
  const { navigate, calls, session } = storefront(t, shop)
  const path = '/p/' + id
  const page = await documentFor(shop, path)
  const app = document.createElement('div')
  app.dataset = {}
  document.documentElement = new Element('html')
  document.getElementById = (name) => name === 'app' ? app : page.getElementById(name)
  navigate(path + fragment(first))
  await import('../public/store/app.js?referral')
  const footer = app.querySelector('footer')
  assert.equal(footer.matching('referral-notice').length, 1)
  assert.equal(app.matching('referral-clear').length, 1)
  assert.ok(!app.textContent.includes(first))
  footer.matching('referral-clear')[0].events.click()
  assert.equal(app.matching('referral-notice').length, 0)
  assert.equal(session.size, 0)
  assert.equal(calls.length, 0)
})

test('blocked, full or silently failing storage and a failed history update cannot disrupt purchase', async (t) => {
  const shop = await store(t)
  const { id } = await shop.open(merchant({ firstProduct: local() }))
  const { mount, follow, calls, session } = storefront(t, shop)
  const footer = mount('/' + fragment(first))
  const save = sessionStorage.setItem
  const replace = history.replaceState
  const fail = () => { throw new Error('disabled') }
  for (const broken of [fail, () => {}]) {
    sessionStorage.setItem = broken
    follow('/' + fragment(second))
    assert.equal(location.hash, '')
    assert.equal(footer.children.length, 0)
    assert.equal(referralId(), undefined)
    assert.equal(session.size, 0)
    sessionStorage.setItem = save
    follow('/' + fragment(first))
  }
  history.replaceState = fail
  follow('/' + fragment(second))
  assert.equal(referralId(), undefined)
  history.replaceState = replace
  follow('/' + fragment(first))
  sessionStorage.removeItem = fail
  footer.matching('referral-clear')[0].events.click()
  assert.match(footer.textContent, /已停用推广来源/)
  assert.equal(referralId(), undefined)
  Object.defineProperty(globalThis, 'sessionStorage', { get: fail, configurable: true })
  follow('/' + fragment(second))
  assert.equal(location.hash, '')
  assert.equal(footer.children.length, 0)
  const input = purchase(id)
  const order = await placeOrder({ ...input, referral: first })
  assert.equal(order.state, 'pending')
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [['/api/orders', input]])
})

test('a source goes only on the create request and never affects the receipt, charge or later retry', async (t) => {
  const shop = await store(t)
  const { id } = await shop.open(merchant({ firstProduct: local() }))
  const source = await shop.admin('referrals', { name: '店铺分享', percent: '10', active: true })
  const { mount, follow, calls, storage } = storefront(t, {
    async request(path, body, proof) {
      const result = await shop.request(path, body, proof)
      if (path === '/api/orders') throw new TypeError('response lost')
      return result
    },
  })
  mount('/' + fragment(source.id))
  const terms = Object.freeze(purchase(id))
  assert.equal((await requestQuote(terms)).amount, '5.25')
  const order = await placeOrder(terms)
  assert.equal(order.amount, '5.25')
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [
    ['/api/quote', terms],
    ['/api/orders', { ...terms, referral: source.id }],
    ['/api/order', undefined],
  ])
  assert.ok(calls[1].proof === calls[2].proof)
  assert.equal((await placeOrder(terms)).id, order.id)
  assert.equal(calls.length, 3)
  follow('/' + fragment(second))
  const record = findReceipt(order.id)
  shop.sim.fund(order.address)
  shop.sim.step()
  assert.equal((await requestOrder(record, 'check')).state, 'delivered')
  await requestOrder(record, 'ticket', '请问如何使用？')
  await assert.rejects(requestLoyalty(record), { code: 'loyalty_unavailable' })
  assert.deepEqual(calls.slice(3).map(({ path, body }) => [path, body]), [
    ['/api/order/refresh', {}],
    ['/api/order/ticket', { body: '请问如何使用？' }],
    ['/api/order/loyalty', {}],
  ])
  assert.equal(receipts().length, 1)
  for (const value of [second, source.id]) {
    assert.ok(!JSON.stringify([...storage]).includes(value))
    assert.ok(!JSON.stringify(order).includes(value))
  }
  const [stats] = (await shop.admin('referrals')).sources
  assert.deepEqual([stats.orders, stats.delivered, stats.amount, stats.estimate], [1, 1, '5.25', '0.525'])
})

test('basket coupon pricing stays identical, and a disabled source cannot block or receive credit', async (t) => {
  const shop = await store(t)
  const { id } = await shop.open(merchant({ firstProduct: local({ codes: ['A-1', 'A-2'] }) }))
  const settings = { name: '已暂停的活动', percent: '8', active: true }
  const { id: source, version } = await shop.admin('referrals', settings)
  const terms = await basketCase(shop, id)
  const { mount, calls, storage } = storefront(t, shop)
  mount('/' + fragment(source))
  const quote = await requestQuote(terms)
  await shop.admin('referrals', { ...settings, id: source, version, active: false })
  const order = await placeOrder(terms)
  assert.equal(order.amount, terms.expectedAmount)
  assert.equal(order.amount, quote.amount)
  assert.equal(order.couponDiscount, '1.1')
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [
    ['/api/quote', { productId: terms.productId, items: terms.items, coupon: terms.coupon }],
    ['/api/orders', { ...terms, referral: source }],
  ])
  assert.ok(!JSON.stringify([...storage]).includes(source))
  shop.sim.fund(order.address)
  shop.sim.step()
  const result = await requestOrder(findReceipt(order.id), 'check')
  assert.equal(result.state, 'delivered')
  const [stats] = (await shop.admin('referrals')).sources
  assert.deepEqual([stats.orders, stats.delivered, stats.amount, stats.estimate], [0, 0, '0', '0'])
})
