import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { dealersPage, ledgerCSV } from '../public/admin/dealers.js'
import { checkDeposit } from '../public/admin/dujiao-dealer.js'
import { Element } from './basket-browser-fixture.js'

const dealer = { id: 'd_' + '1'.repeat(32), name: '分销店', active: true, kind: 'dujiao', balance: '0' }
const peer = { id: 'd_' + '2'.repeat(32), name: '普通店', active: true, balance: '0' }
const creds = { ok: true, kind: 'dujiao', id: dealer.id, key: 'dj_' + '3'.repeat(32), secret: 'djs_' + '4'.repeat(64) }
const deposit = { deposit: dealer.id }
const path = '/api/admin/dealers/' + dealer.id
const address = '0x' + '5'.repeat(40)
const reference = 'a'.repeat(32)
const request = { reference, amount: '3.50' }
const pending = {
  ok: true, id: 'o_' + 'b'.repeat(32), state: 'pending', reference, amount: '3.5', currency: 'USDT',
  address, expiresAt: Date.now() + 1800000, received: '0', accepted: null, net: null,
}

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  get tagName() {
    return this.tag.toUpperCase()
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  querySelector(selector) {
    const attr = selector.match(/^\[(\w+)=(\w+)\]$/)
    if (attr) return this.nodes.find((node) => node.attrs[attr[1]] === attr[2])
    return super.querySelector(selector)
  }
  button(text) {
    return this.querySelectorAll('button').find((node) => node.textContent === text)
  }
  async click(text) {
    const button = this.button(text)
    await button.events.click({ currentTarget: button })
    await setImmediate()
  }
  reset() {
    for (const input of this.querySelectorAll('input')) input.value = ''
  }
  showModal() {}
  close(value) {
    this.returnValue = value
    this.events.close()
  }
  remove() {
    document.body.replaceChildren()
  }
  replaceWith(node) {
    this.replaceChildren(node)
  }
  scrollIntoView() {}
}

function browser(t) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const calls = []
  const storage = new Map()
  const routes = []
  const state = { reply: creds, invalidated: 0 }
  const document = {
    body: new Control('body'), createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag), querySelector: () => null,
  }
  const sessionStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (k, v) => storage.set(k, v) }
  const location = { origin: 'https://store.example', href: 'https://store.example/admin#dealers' }
  for (const [name, value] of Object.entries({ Node: Control, sessionStorage, document, location })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old)
      else delete globalThis[name]
    })
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = options.body && JSON.parse(options.body)
    calls.push([options.method, url, body])
    if (!state.reply) throw new Error('private network error')
    return Response.json(state.reply, { status: state.reply.error ? 404 : 200 })
  })
  const draw = (params, extra) => dealersPage({
    params: new URLSearchParams(params), data: { dealers: [dealer, peer], products: [] },
    go: (url) => routes.push(url), sync: (url) => routes.push(url), invalidate: () => state.invalidated++,
    ...extra,
  })
  return { calls, storage, routes, state, draw, body: document.body }
}

test('each dealer gets the selected protocol only after confirmation and masked credentials only once', async (t) => {
  const { draw, body, calls, routes, storage, state } = browser(t)
  const view = draw()
  const links = view.querySelectorAll('a').map((node) => node.attrs.href)
  assert.deepEqual(links.filter((href) => href.includes('?deposit=')), ['#dealers?deposit=' + dealer.id])
  assert(!links.join().includes(creds.key))
  const form = view.field('dealer')
  const kind = form.elements.namedItem('kind')
  form.elements.namedItem('name').value = ' 分销店 '
  assert.equal(kind.value, 'peer')
  form.submit()
  await body.click('取消')
  assert.deepEqual(calls, [])
  for (const [choice, reply, data] of [
    ['peer', { ok: true, id: peer.id, key: peer.id, secret: 'dealer_' + '9'.repeat(64) }, { name: dealer.name }],
    ['dujiao', creds, { name: dealer.name, kind: 'dujiao' }],
  ]) {
    state.reply = reply
    kind.value = choice
    kind.events.change({ target: kind })
    form.submit()
    await body.click('生成凭据')
    assert.deepEqual(calls.at(-1), ['POST', '/api/admin/dealer', data])
    const dialog = body.field('credentials')
    const [origin, key, secret] = dialog.querySelectorAll('input')
    assert.deepEqual([origin.value, key.value, secret.value], [location.origin, reply.key, reply.secret])
    assert.equal(key.attrs.type, 'password')
    assert.equal(secret.attrs.type, 'password')
    if (choice === 'dujiao') {
      for (const text of ['Dujiao-Next', 'HTTPS 根地址', 'USDT', '无需回调', '精确到分', '1–10', '重新绑定'])
        assert(dialog.textContent.includes(text))
    }
    await dialog.click('已保存，关闭凭据')
    assert.equal(dialog.childElementCount, 0)
    assert(!body.field('credentials'))
  }
  assert.equal(storage.size, 0)
  assert.deepEqual(routes, ['dealers', 'dealers'])
  assert.equal(calls.length, 2)
})

test('incomplete or mismatched credentials do not expose a secret or automatically repeat the write', async (t) => {
  const { draw, body, calls, state } = browser(t)
  state.reply = { ...creds, id: creds.key }
  const form = draw().field('dealer')
  form.elements.namedItem('name').value = dealer.name
  form.elements.namedItem('kind').value = 'dujiao'
  form.submit()
  await body.click('生成凭据')
  assert.equal(calls.length, 1)
  assert.equal(state.invalidated, 1)
  assert(!body.field('credentials'))
  assert(!form.textContent.includes(creds.secret))
  assert.match(form.textContent, /核对授权列表/)
})

test('deposit confirmation and explicit retries reuse one reference across lost responses and reloads', async (t) => {
  const { draw, body, calls, storage, state } = browser(t)
  const view = await draw(deposit)
  const form = view.field('dealer-deposit')
  const value = form.elements.namedItem('amount')
  value.value = '0.999999'
  form.submit()
  await setImmediate()
  assert.match(form.textContent, /最多 6 位小数/)
  assert(!body.querySelector('dialog'))
  value.value = '3.500000'
  form.submit()
  assert.match(body.textContent, /3\.500000 USDT · BSC/)
  await body.click('取消')
  assert.equal(calls.length, 0)
  assert.equal(storage.size, 0)
  state.reply = null
  form.submit()
  form.submit()
  assert.equal(body.querySelectorAll('dialog').length, 1)
  await body.click('确认开单')
  const ref = view.field('dealer-deposit-reference').value
  assert.match(ref, /^[0-9a-f]{32}$/)
  const pair = { reference: ref, amount: '3.5' }
  const create = ['POST', path + '/deposit', { action: 'topup', ...pair }]
  const status = ['POST', path + '/deposit', { action: 'status', ...pair }]
  assert.deepEqual(calls, [create])
  assert.deepEqual([...storage.values()].map((s) => JSON.parse(s)), [pair])
  assert(!view.textContent.includes('private network error'))
  assert(!view.field('dealer-deposit-address'))
  state.reply = { error: 'not_found' }
  await view.click('复查原单')
  assert.deepEqual(calls, [create, status])
  state.reply = { ...pending, reference: ref }
  await view.click('重试同一申请')
  assert.deepEqual(calls, [create, status, create])
  assert.equal(view.field('dealer-deposit-address').value, address)
  assert.equal(view.field('dealer-deposit-amount').value, '3.5')
  assert.match(view.textContent, /付款截止.*\d\d:\d\d:\d\d/)
  assert(!view.button('重试同一申请'))
  value.value = '9'
  form.submit()
  await setImmediate()
  assert(!body.querySelector('dialog'))
  const resumed = await draw(deposit)
  assert(!resumed.field('dealer-deposit-address'))
  assert.equal(resumed.field('dealer-deposit-reference').value, ref)
  assert.equal(calls.length, 3)
  state.reply = { ...pending, reference: ref, state: 'delivered', accepted: '3.5', received: '3.5' }
  await resumed.click('复查原单')
  assert.deepEqual(calls, [create, status, create, status])
  assert.equal(state.invalidated, 1)
  assert.match(resumed.textContent, /已到账/)
  assert(!resumed.field('dealer-deposit-address'))
  assert.deepEqual([...storage.values()].map((s) => JSON.parse(s)), [pair])
})

test('when tab storage is unavailable, the reference and the original request remain recoverable in memory', async (t) => {
  const { draw, body, calls, state } = browser(t)
  sessionStorage.setItem = () => { throw new Error('blocked') }
  state.reply = null
  const view = await draw(deposit)
  const form = view.field('dealer-deposit')
  form.elements.namedItem('amount').value = '8.000001'
  form.submit()
  await body.click('确认开单')
  assert.match(view.textContent, /无法暂存编号/)
  assert.equal(view.field('dealer-deposit-reference').value, calls[0][2].reference)
  await view.click('重试同一申请')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], calls[0])
})

test('only an unexpired, unpaid order on an active Dujiao account can present payment details', async (t) => {
  const { draw, calls, state } = browser(t)
  assert.throws(() => draw({ deposit: peer.id }), { code: 'not_found' })
  assert.throws(() => draw(deposit, { demo: true }), { code: 'not_found' })
  const lookup = async (view, ref) => {
    const form = view.field('dealer-deposit-lookup')
    form.elements.namedItem('reference').value = ref
    form.elements.namedItem('amount').value = request.amount
    form.submit()
    await setImmediate()
  }
  const view = await draw(deposit)
  await lookup(view, creds.key)
  assert.equal(calls.length, 0)
  state.reply = { ...pending, expiresAt: Date.now() + 2000 }
  await lookup(view, reference)
  assert.equal(view.field('dealer-deposit-address').value, address)
  t.mock.timers.tick(2000)
  assert(!view.field('dealer-deposit-address'))
  assert.match(view.textContent, /请勿转账/)
  assert.equal(calls.length, 1)
  state.reply = pending
  const paused = await draw(deposit, { data: { dealers: [{ ...dealer, active: false }] } })
  assert(!paused.field('dealer-deposit'))
  await lookup(paused, reference)
  assert(!paused.field('dealer-deposit-address'))
  assert.match(paused.textContent, /已暂停/)
  state.reply = { error: 'not_found' }
  await lookup(view, reference)
  assert(!view.button('重试同一申请'))
  const cases = [
    ['partial', '1', '部分付款'], ['confirming', '3.5', '确认中'], ['expired', '0', '已过期'], ['review', '4', '待复核'],
  ]
  for (const [i, [payment, received, text]] of cases.entries()) {
    const ref = String(i).repeat(32)
    state.reply = { ...pending, reference: ref, state: payment, received }
    await lookup(view, ref)
    assert(view.textContent.includes(text))
    assert(!view.field('dealer-deposit-address'))
    assert(!view.field('dealer-deposit-amount'))
  }
  assert(calls.every(([, , body]) => body.action === 'status'))
})

test('inconsistent responses cannot change the payment destination, price, or credited order', () => {
  assert.equal(checkDeposit(pending, request), pending)
  for (const change of [
    { reference: 'c'.repeat(32) }, { amount: '3.500001' }, { currency: 'USD' }, { received: '0.01' },
    { id: 'o_fake' }, { address: '0x' + '0'.repeat(40) }, { address: '0x' + '7'.repeat(40) },
    { expiresAt: pending.expiresAt + 1 }, { accepted: '3.5' }, { state: 'unknown' },
    { state: 'delivered', received: '3.49' }, { state: 'delivered', received: '4', accepted: '4' },
  ]) assert.throws(() => checkDeposit({ ...pending, ...change }, request, pending), { code: 'uncertain' })
  const done = { ...pending, state: 'delivered', received: '3.55', accepted: '3.5' }
  assert.equal(checkDeposit(done, request, pending), done)
  assert.throws(() => checkDeposit(pending, request, done), { code: 'uncertain' })
})

test('ledger preserves case and hyphens while blocking credentials before navigation or network access', async (t) => {
  const { draw, calls, routes, state } = browser(t)
  state.reply = { balance: '10', rows: [], next: null }
  const q = 'D-Order_' + 'X'.repeat(56)
  const params = { dealer: dealer.id, q }
  const ledger = await draw(params)
  assert.deepEqual(calls, [['GET', path + '/ledger?q=' + q, undefined]])
  const form = ledger.field('ledger-search')
  const input = form.elements.namedItem('q')
  assert.equal(input.value, q)
  for (const value of [
    creds.key, creds.key.toUpperCase(), creds.secret, peer.id, 'a'.repeat(64), 'F'.repeat(64),
    'admin_key', 'wc_token', 'dealer_test', 'shop_key', 'staff_key', 'wrong/route', '-first', q + 'x',
  ]) {
    input.value = value
    form.submit()
    await setImmediate()
    await assert.rejects(draw({ ...params, q: value }), { code: 'not_found' })
  }
  await assert.rejects(draw({ dealer: peer.id, q }), { code: 'not_found' })
  assert.deepEqual(routes, [])
  assert.equal(calls.length, 1)
  input.value = 'AA-1_b'
  form.submit()
  await setImmediate()
  assert.deepEqual(routes, ['dealers?dealer=' + dealer.id + '&q=AA-1_b'])
})

test('ledger CSV supports a ten-item maximum charge and quotes formula-like Dujiao references', () => {
  const charge = { kind: 'wholesale', amount: '-10000000', reference: '-A-B', at: 1, id: 'b_1' }
  assert.match(ledgerCSV('商店', [charge]), /,-10000000,"b_1","'-A-B"/)
  for (const amount of ['-10000000.000001', '-10000001', '-1e7', '+10000000'])
    assert.throws(() => ledgerCSV('商店', [{ ...charge, amount }]), { code: 'unavailable' })
})
