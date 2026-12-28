import assert from 'node:assert/strict'
import test from 'node:test'
import qr from 'qrcode-generator'
import { WEEK, paymentView, pollDelay } from '../public/store/model.js'
import { orderPage } from '../public/store/orders.js'
import { paymentAssets, paymentSection } from '../public/store/payment.js'
import { selectLanguage } from '../public/store/ui.js'
import { browser } from './basket-browser-fixture.js'
import { markets } from './market-fixture.js'

const market = (chainId, network) => {
  const asset = markets.find((item) => item.chainId === chainId)
  return { ...asset, network, id: chainId + '/' + asset.token }
}
const base = market(8453, 'Base')
const arb = market(42161, 'Arbitrum One')
const flush = () => new Promise(setImmediate)
const toggle = (page) => page.matching('payment-toggle')[0]

function pending(id) {
  const createdAt = Date.now()
  return {
    id, productId: 'p_book', name: 'Book', state: 'pending', market: base,
    price: '1', quantity: 1, amount: '1', discount: '0', received: '0', codes: [],
    address: '0x' + 'a'.repeat(40), createdAt, accessUntil: createdAt + WEEK, expiresAt: createdAt + 900_000,
  }
}

function tab(t, id) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() })
  const order = Object.freeze(pending(id))
  const shop = { request: () => Response.json({ order }) }
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const { calls, storage } = browser(t, shop)
  const session = new Map()
  const copies = []
  t.mock.method(paymentAssets, 'qr', async () => ({ default: qr }))
  let page
  const element = document.createElement
  const doc = Object.assign(new EventTarget(), document, {
    hidden: false,
    createElement(tag) {
      const node = element(tag)
      Object.defineProperty(node, 'isConnected', { get: () => !!page?.nodes.includes(node) })
      return node
    },
  })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  const globals = {
    sessionStorage: {
      getItem: (key) => session.get(key) ?? null,
      setItem: (key, value) => session.set(key, value),
      removeItem: (key) => session.delete(key),
    },
    navigator: { clipboard: { writeText: async (value) => copies.push(value) } },
  }
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  function render(data = order, section = paymentSection, offline = false) {
    page = section(data, paymentView(data, Date.now()), offline)
    return page
  }
  function open() {
    const { id, productId, market, state, createdAt, accessUntil } = order
    const receipt = Object.freeze({ id, productId, market, state, createdAt, accessUntil, proof: 'wc_' + 'b'.repeat(64) })
    page = orderPage(id, null, { order, receipt })
    return page
  }
  return { calls, copies, open, order, render, session, shop, storage }
}

function hidden(page) {
  for (const id of ['order-address', 'order-qr', 'copy-amount', 'copy-address'])
    assert.equal(page.matching(id).length, 0, id)
  assert.equal(page.querySelector('.qr-frame'), undefined)
}

test('hiding a transfer leaves the verified status, receipt and normal polling schedule intact', async (t) => {
  const { calls, copies, open, order, session, shop, storage } = tab(t, 'o_poll')
  const page = open()
  await flush()
  assert.equal(page.matching('order-qr').length, 1)
  const oldCopy = page.matching('copy-address')[0]
  const button = toggle(page)
  assert.equal(button.textContent, '我已转账，收起付款信息')
  assert.equal(button.attrs['aria-expanded'], 'true')
  button.events.click()
  assert.equal(button.attrs['aria-expanded'], 'false')
  assert.match(button.textContent, /确认未转账.*重新查看/)
  assert.match(page.textContent, /尚未核实到账.*自动核验.*请勿重复转账/)
  assert.equal(page.matching('order-status')[0].textContent, '等待付款')
  assert.ok(!page.textContent.includes(order.address))
  hidden(page)
  await oldCopy.events.click()
  assert.deepEqual(copies, [])
  assert.deepEqual([...session], [['cloudshop:payment-hidden:' + order.id + ':' + base.id, '1']])
  assert.equal(storage.size, 0)
  t.mock.timers.tick(pollDelay(0) - 1)
  assert.deepEqual(calls, [])
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [['/api/order/refresh', {}]])
  hidden(page)
  shop.request = () => Response.json({ order: { ...order, state: 'confirming' } })
  t.mock.timers.tick(pollDelay(0))
  await flush()
  assert.equal(page.matching('order-status')[0].textContent, '等待链上最终确认')
  assert.equal(toggle(page), undefined)
  button.events.click()
  hidden(page)
  assert.equal(session.size, 1)
  shop.request = () => Response.json({ order: { ...order, state: 'delivered', received: '1', codes: ['READY'] } })
  t.mock.timers.tick(pollDelay(0))
  await flush()
  assert.equal(page.matching('order-status')[0].textContent, '已发货')
  assert.equal(page.matching('web-code-reveal').length, 1)
  assert.equal(toggle(page), undefined)
  hidden(page)
  t.mock.timers.tick(60_000)
  assert.equal(calls.length, 3)
  assert.equal(storage.size, 0)
})

test('the preference survives a reload in this tab only for the same order and market, in either language', async (t) => {
  const { calls, order, render, session } = tab(t, 'o_reload')
  const first = render()
  toggle(first).events.click()
  await flush()
  hidden(first)
  const stale = toggle(first)
  for (const changed of [{ id: 'o_other' }, { market: arb }, { market: undefined }]) {
    const other = render({ ...order, ...changed })
    assert.equal(toggle(other).attrs['aria-expanded'], 'true')
    assert.equal(other.matching('order-address')[0].textContent, order.address)
  }
  stale.events.click()
  assert.equal(session.size, 1)
  selectLanguage({ english: true, canonical: true }, true)
  t.after(() => selectLanguage({ english: false, canonical: true }, true))
  const reload = await import('../public/store/payment.js?reload')
  t.mock.method(reload.paymentAssets, 'qr', async () => ({ default: qr }))
  const current = render(order, reload.paymentSection)
  hidden(current)
  assert.equal(current.matching('order-status')[0].textContent, 'Awaiting payment')
  assert.match(current.textContent, /Payment has not been verified.*Checks continue.*Do not pay again/)
  assert.match(toggle(current).textContent, /haven’t sent funds.*Show payment details/)
  toggle(current).events.click()
  await flush()
  assert.match(toggle(current).textContent, /sent funds.*Hide payment details/)
  assert.equal(current.matching('order-address')[0].textContent, order.address)
  assert.equal(current.matching('order-qr').length, 1)
  assert.deepEqual([...session], [])
  assert.deepEqual(calls, [])
})

test('a hidden or disconnected page cannot reopen transfer details, even while recovering from an offline check', async (t) => {
  const { calls, open, order, session, shop } = tab(t, 'o_offline')
  const page = open()
  const before = toggle(page)
  before.events.click()
  document.hidden = true
  before.events.click()
  hidden(page)
  document.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(60_000)
  assert.deepEqual(calls, [])
  shop.request = () => { throw new Error('offline') }
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(toggle(page), undefined)
  hidden(page)
  before.events.click()
  assert.equal(session.size, 1)
  shop.request = () => Response.json({ order })
  t.mock.timers.tick(pollDelay(1))
  await flush()
  hidden(page)
  assert.equal(toggle(page).attrs['aria-expanded'], 'false')
  assert.deepEqual(calls.map((request) => request.path), ['/api/order', '/api/order/refresh'])
})

test('session storage failures still allow folding while this page remains open and expiry blocks stale clicks', async (t) => {
  const { order, render, session, calls } = tab(t, 'o_expiry')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('denied') } })
  toggle(render()).events.click()
  const folded = render()
  hidden(folded)
  assert.equal(toggle(folded).attrs['aria-expanded'], 'false')
  t.mock.timers.tick(order.expiresAt - Date.now())
  toggle(folded).events.click()
  hidden(folded)
  const expired = render()
  assert.equal(expired.matching('order-status')[0].textContent, '付款时间已过')
  assert.equal(toggle(expired), undefined)
  hidden(expired)
  assert.equal(session.size, 0)
  assert.deepEqual(calls, [])
  await flush()
})

test('a stored preference cannot bypass payment restrictions or create a server confirmation', async (t) => {
  const { calls, order, render } = tab(t, 'o_blocked')
  toggle(render()).events.click()
  for (const changed of [
    { received: '0.000001' }, { state: 'partial', received: '0.1' }, { state: 'confirming' },
    { state: 'review' }, { state: 'paid' }, { state: 'expired' }, { accessUntil: Date.now() },
    { address: base.token }, { market: null },
  ]) {
    const page = render({ ...order, ...changed })
    assert.equal(toggle(page), undefined)
    hidden(page)
  }
  const previous = render()
  location.hash = '#tgWebAppData=blocked'
  toggle(previous).events.click()
  hidden(previous)
  const blocked = render()
  assert.equal(toggle(blocked), undefined)
  hidden(blocked)
  assert.deepEqual(calls, [])
  await flush()
})
