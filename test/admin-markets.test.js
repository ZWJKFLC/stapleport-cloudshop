import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { api } from '../public/admin/api.js'
import { orderRows, ordersPage } from '../public/admin/orders.js'
import { overview } from '../public/admin/overview.js'
import { settingsPage } from '../public/admin/shop.js'
import { message } from '../public/admin/values.js'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, proof, purchase, store } from './shop-fixture.js'

const key = 'admin_' + '1'.repeat(64)
const shop = {
  name: '书店', headline: '', notice: '', support: '', treasury: '0x' + '2'.repeat(40),
  paymentMode: 'hosted', open: true,
}
const market = (network, chainId, symbol, token) => ({
  network, chainId, symbol, token, id: chainId + '/' + token, decimals: chainId === 56 ? 18 : 6,
})
const bsc = market('BSC', 56, 'USDT', '0x55d398326f99059ff775485246999027b3197955')
const base = market('Base', 8453, 'USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913')
const arb = market('Arbitrum One', 42161, 'USDT', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9')
const choices = [bsc, base, arb]
const initial = { version: 0, choices, enabled: [bsc.id], supported: choices.map(({ id }) => id) }

class Control extends Element {
  checked = false
  disabled = false
  isConnected = true
  elements = { namedItem: (name) => this.nodes.find((item) => item.attrs.name === name) }
  classList = { add() {}, remove() {} }
  scrollIntoView() {}
  get tagName() {
    return this.tag.toUpperCase()
  }
  setAttribute(name, value) {
    super.setAttribute(name, value)
    if (name === 'checked') this.checked = true
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  querySelector(selector) {
    const pair = /^\[(\w+)=(\w+)\]$/.exec(selector)
    if (!pair) return super.querySelector(selector)
    const [, key, value] = pair
    return this.nodes.find((item) => (key === 'value' ? item.value : item.attrs[key]) === value)
  }
}

function environment(t, ...responses) {
  const calls = []
  const dialogs = []
  const saved = []
  const ctx = {
    data: { shop, paymentMarkets: initial, retailMinimum: '0.1', rpcConfigured: true },
    params: new URLSearchParams(),
    sync: (...args) => saved.push(args),
    markChanged: (value) => { ctx.unsaved = value },
    invalidate: () => { ctx.stale = true },
  }
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
    body: {
      append(dialog) {
        dialog.showModal = () => {
          dialogs.push(dialog.textContent)
          dialog.returnValue = ctx.cancel ? 'cancel' : 'allow'
          dialog.events.close()
        }
        dialog.remove = () => {}
      },
    },
  }
  for (const [name, value] of Object.entries({ Node: Control, document })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old)
      else delete globalThis[name]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const body = options.body && JSON.parse(options.body)
    calls.push([options.method, path, body])
    const response = responses.shift()
    if (typeof response === 'function') return response(path, body)
    return response instanceof Response ? response : Response.json(response)
  })
  const draw = () => settingsPage(ctx).field('payment-markets')
  return { ctx, calls, dialogs, saved, draw }
}

function controls(form) {
  const [primary, usdc, usdt0] = form.querySelectorAll('input').filter((item) => item.attrs.name === 'enabled')
  const consent = form.elements.namedItem('acknowledged')
  const auth = form.elements.namedItem('key')
  const save = form.querySelector('[type=submit]')
  const error = form.querySelector('[role=alert]')
  const refresh = form.querySelector('[type=button]')
  return { primary, usdc, usdt0, consent, auth, save, error, refresh }
}

function toggle(input) {
  input.checked = !input.checked
  input.events.change()
}

async function submit(form) {
  form.submit()
  await setImmediate()
}

test('the optional network form needs an upgraded shop and a consistent list with BSC USDT', (t) => {
  const { ctx, draw } = environment(t)
  ctx.data.retailMinimum = '1'
  assert(!draw())
  assert(settingsPage(ctx).field('retail-upgrade'))
  ctx.data.retailMinimum = '0.1'
  delete ctx.data.paymentMarkets
  assert(!draw())
  assert(settingsPage(ctx).field('treasury'))
  for (const bad of [
    { version: -1 }, { version: 1.2 }, { version: Number.MAX_SAFE_INTEGER },
    { enabled: [base.id] }, { enabled: [bsc.id, bsc.id] }, { enabled: [bsc.id, base.id] },
    { choices: [{ ...bsc, symbol: 'USDC' }, base, arb] },
    { choices: [bsc, base, base] }, { choices: [bsc, { ...base, token: [base.token] }, arb] },
    { supported: [bsc.id, 'unknown'] },
  ]) {
    ctx.data.paymentMarkets = { ...initial, ...bad }
    const view = settingsPage(ctx)
    assert(!view.field('payment-markets'))
    assert.match(view.textContent, /信息不完整/)
  }
})

test('enabling a market requires fresh consent and an admin key, then a single confirmed write', async (t) => {
  const { ctx, draw, calls, dialogs, saved } = environment(t, { ok: true, version: 1 })
  const form = draw()
  const { primary, usdc, usdt0, consent, auth, save, error } = controls(form)
  assert(primary.checked && primary.disabled && save.disabled)
  assert(!usdc.checked && !usdc.disabled)
  for (const phrase of [
    '0.10 USDT', '先备份', '新版程序', '相同面额', '不跨链', '不自动兑换', '最终确认', '自行归集',
    '控制收款钱包', 'Arbitrum One · USD₮0', base.token, arb.token,
  ]) assert(form.textContent.includes(phrase), phrase)
  toggle(usdc)
  assert(ctx.unsaved && save.disabled)
  await submit(form)
  assert.match(error.textContent, /保留 BSC USDT/)
  toggle(consent)
  assert(!save.disabled)
  toggle(usdt0)
  assert(!consent.checked && save.disabled)
  toggle(consent)
  auth.value = 'invalid'
  await submit(form)
  assert.match(error.textContent, /管理钥匙有误/)
  assert.equal(auth.value, '')
  assert.equal(dialogs.length, 0)
  ctx.cancel = true
  auth.value = key
  await submit(form)
  assert.equal(calls.length, 0)
  assert.equal(auth.value, '')
  assert.match(dialogs[0], /官方托管.*BSC · USDT、Base · USDC、Arbitrum One · USD₮0/)
  assert(dialogs[0].includes(shop.treasury))
  assert(!dialogs[0].includes(key))
  assert.match(dialogs[0], /已有订单仍按原网络与币种处理/)
  ctx.cancel = false
  auth.value = key
  form.submit()
  await submit(form)
  assert.deepEqual(calls, [['POST', '/api/admin/payment-markets', {
    version: 0, enabled: initial.supported, acknowledged: true, key,
    treasury: shop.treasury, paymentMode: shop.paymentMode,
  }]])
  assert.equal(auth.value, '')
  assert.equal(saved[0][0], 'settings')
  assert.equal(dialogs.length, 2)
  await assert.rejects(api('/payment-markets'), { code: 'bad_request' })
  await assert.rejects(api('/payment-markets?unsafe', {}), { code: 'bad_request' })
  assert.equal(calls.length, 1)
})

test('a delegated shop can turn off a previously active unavailable network while retaining BSC', async (t) => {
  const { ctx, calls } = environment(t, { ok: true, version: 6 })
  ctx.data.shop = { ...shop, paymentMode: 'delegated', markets: [bsc, base] }
  ctx.data.paymentMarkets = { ...initial, version: 5, enabled: [bsc.id, base.id], supported: [bsc.id] }
  const view = settingsPage(ctx)
  assert(!view.field('treasury'))
  assert.match(view.textContent, /只保留 BSC USDT/)
  assert.match(view.textContent, /SHOP_RPC_URL_8453/)
  const form = view.field('payment-markets')
  assert.match(form.textContent, /独立 RPC/)
  assert.doesNotMatch(form.textContent, /先备份/)
  const { usdc, usdt0, consent, auth, save } = controls(form)
  assert(usdc.checked && !usdc.disabled && usdt0.disabled)
  toggle(usdc)
  toggle(consent)
  assert(!save.disabled)
  auth.value = key
  await submit(form)
  assert.deepEqual(calls[0][2], {
    version: 5, enabled: [bsc.id], acknowledged: true, key,
    treasury: shop.treasury, paymentMode: 'delegated',
  })
})

test('a missing BSC RPC keeps the mandatory selection visible but blocks delegated updates', async (t) => {
  const { ctx, draw, calls } = environment(t)
  ctx.data.shop = { ...shop, paymentMode: 'delegated' }
  ctx.data.rpcConfigured = false
  ctx.data.paymentMarkets = { ...initial, supported: [base.id] }
  const form = draw()
  const { primary, usdc, consent, auth, save, error } = controls(form)
  assert(primary.disabled && primary.checked)
  toggle(usdc)
  toggle(consent)
  auth.value = key
  assert(save.disabled)
  await submit(form)
  assert.match(error.textContent, /独立 RPC/)
  assert.deepEqual(calls, [])
})

test('ordinary settings edits omit an unchanged mode even when an old delegated RPC needs replacement', async (t) => {
  const { ctx, calls, dialogs } = environment(t, { ok: true })
  ctx.data.shop = { ...shop, paymentMode: 'delegated' }
  ctx.data.rpcConfigured = false
  const settings = settingsPage(ctx).field('settings')
  settings.elements.namedItem('name').value = '改名'
  settings.elements.namedItem('open').checked = false
  await submit(settings)
  const { paymentMode, ...fields } = shop
  assert.deepEqual(calls, [['POST', '/api/admin/shop', { ...fields, name: '改名', open: false }]])
  assert.equal(dialogs.length, 1)
  assert.match(dialogs[0], /暂停营业/)
})

test('the existing shop form stays independent, and gives actionable wallet and RPC errors', async (t) => {
  const { ctx, calls } = environment(t, Response.json({ error: 'market_unavailable' }, { status: 409 }))
  const view = settingsPage(ctx)
  const settings = view.field('settings')
  settings.elements.namedItem('paymentMode').value = 'delegated'
  toggle(controls(view.field('payment-markets')).usdc)
  await submit(settings)
  assert.deepEqual(calls, [['POST', '/api/admin/shop', { ...shop, paymentMode: 'delegated' }]])
  assert.match(settings.textContent, /独立 RPC/)
  assert.match(message({ code: 'market_change_treasury' }), /只保留 BSC USDT/)
  assert.match(message({ code: 'market_upgrade_required' }), /0\.10 USDT/)
})

test('a stale market version or ambiguous response blocks retries until settings are refreshed', async (t) => {
  const { ctx, calls, saved, draw } = environment(t,
    Response.json({ error: 'market_changed' }, { status: 409 }), { ok: false }, { ok: true, version: 8 })
  for (const pattern of [/收款设置已变更/, /刷新/, /刷新/]) {
    ctx.stale = false
    const form = draw()
    const { usdc, consent, auth, save, error, refresh } = controls(form)
    toggle(usdc)
    toggle(consent)
    auth.value = key
    await submit(form)
    assert.match(error.textContent, pattern)
    assert(ctx.stale && save.disabled && !refresh.hidden)
    assert(form.querySelectorAll('input').every((input) => input.disabled))
    await submit(form)
    refresh.events.click()
  }
  assert.equal(calls.length, 3)
  assert.deepEqual(saved, [['settings'], ['settings'], ['settings']])
})

test('unchanged, missing default market and demo selections never submit a write', async (t) => {
  const { ctx, draw, calls, dialogs } = environment(t)
  for (const demo of [false, true]) {
    ctx.demo = demo
    const form = draw()
    const { primary, consent, auth, usdc, save } = controls(form)
    toggle(usdc)
    toggle(usdc)
    toggle(consent)
    auth.value = key
    assert(save.disabled && !ctx.unsaved)
    await submit(form)
    toggle(demo ? usdc : primary)
    toggle(consent)
    await submit(form)
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(dialogs, [])
})

const order = {
  id: 'test_order', name: '书', quantity: 1, price: '3', amount: '2.5', received: '2.500001',
  accepted: '2.5', swept: '2', net: '1.955555', tierDiscount: '0.3', couponDiscount: '0.2',
  settlement: 'partial', state: 'delivered', source: 'dujiao', cost: '8', currency: 'CNY',
}

test('order amounts retain their exact payment units, separate from product prices and supplier costs', async (t) => {
  const variants = [
    [base, 'USDC'], [arb, 'USD₮0'], [bsc, 'USDT'], [undefined, 'USDT'],
  ]
  const fixtures = variants.map(([market, symbol]) => ({
    order: { ...order, market, net: market === bsc ? '1.955555000000000001' : order.net }, symbol,
  }))
  const { ctx } = environment(t, ...fixtures)
  for (const { order, symbol } of fixtures) {
    const list = orderRows([order])
    assert(list.textContent.includes('2.5 ' + symbol))
    const view = await ordersPage(ctx, order.id)
    const facts = Object.fromEntries(view.querySelectorAll('.pair')
      .map(({ children: [name, value] }) => [name.textContent, value.textContent]))
    assert.equal(facts['商品单价'], '3 USDT')
    assert.equal(facts['阶梯优惠'], '0.3 USDT')
    assert.equal(facts['优惠码减免'], '0.2 USDT')
    assert.equal(facts['上游成本'], '8 CNY')
    assert.equal(facts['应付'], '2.5 ' + symbol)
    assert.equal(facts['已归集'], '2 ' + symbol)
    assert.equal(facts['归集净额'], order.net + ' ' + symbol)
    if (order.market) {
      assert(list.textContent.includes(order.market.network))
      assert(list.textContent.includes(order.market.token))
      assert.equal(facts['代币合约'], order.market.token)
      assert.equal(facts['付款网络'], order.market.network + ' · 链 ID ' + order.market.chainId)
      assert.equal(facts['累计到账'], order.received + ' ' + symbol)
      assert.equal(facts['已核收'], order.accepted + ' ' + symbol)
    } else {
      assert.equal(facts['代币合约'], undefined)
      assert.equal(facts['已核实'], order.received + ' USDT')
      assert.match(view.textContent, /BSC · USDT/)
    }
  }
})

test('the overview retains the nominal USDT basis after all optional markets are closed', (t) => {
  const { ctx } = environment(t)
  ctx.data.products = []
  ctx.data.orders = [order]
  ctx.data.stats = { delivered: 1, sales: '1001', unswept: '1.25' }
  assert.doesNotMatch(overview(ctx).textContent, /标价面额合计/)
  ctx.data.paymentMarkets = { ...initial, version: 2 }
  const view = overview(ctx)
  assert.match(view.querySelector('.sales').textContent, /USDT 标价面额合计.*1,001/)
  const sweep = view.querySelector('.settlement-summary')
  assert.equal(sweep.attrs.href, '#sweep')
  assert.match(sweep.textContent, /1\.25 USDT 标价面额合计.*按网络与币种查看链上余额/)
})

test('a saved shop can enable and disable Base in the admin form while its original order stays in USDC', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const admin = (path, body) => s.request(path, body, 'admin')
  const { ctx, saved } = environment(t, admin, admin, admin)
  ctx.data = await s.dash()
  async function changeBase(active) {
    const view = settingsPage(ctx)
    const form = view.field('payment-markets')
    const input = form.querySelectorAll('input').find((item) => item.value === base.id)
    const { consent, auth, error } = controls(form)
    assert.equal(input.checked, !active)
    toggle(input)
    toggle(consent)
    auth.value = s.key
    await submit(form)
    while (form.getAttribute('aria-busy')) await setImmediate()
    assert.equal(error.textContent, '')
    assert.equal(saved.at(-1)[0], 'settings')
    ctx.data = await s.dash()
    assert.equal(ctx.data.paymentMarkets.enabled.includes(base.id), active)
    assert.equal(!!settingsPage(ctx).field('treasury'), !active)
  }
  await changeBase(true)
  const selected = purchase(id, { marketId: base.id })
  const quote = await s.data('/api/quote', selected)
  const placed = await s.order(proof(), { ...selected, expectedAmount: quote.amount })
  await changeBase(false)
  assert.equal(ctx.data.paymentMarkets.version, 2)
  assert.match(overview(ctx).textContent, /USDT 标价面额合计.*5\.25 USDC/)
  const detail = await ordersPage(ctx, placed.id)
  assert.match(detail.textContent, /Base · USDC.*商品单价5\.25 USDT.*应付5\.25 USDC/)
  assert(detail.textContent.includes(base.token))
})
