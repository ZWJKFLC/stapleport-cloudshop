import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { getAddress } from 'viem'
import { quickLogin } from '../public/admin/quick.js'
import { Element } from './basket-browser-fixture.js'

const address = '0x' + 'a'.repeat(40)
const selected = getAddress(address)
const signature = '0x' + 'cd'.repeat(65)
const nonce = 'af'.repeat(32)
const key = 'admin_' + 'b2'.repeat(32)
const code = 'claim_' + 'c3'.repeat(32)
const origin = 'https://merchant.example'
const issued = Date.parse('2027-01-15T08:00:00.000Z')
const valid = {
  ok: true,
  expires: issued + 300000,
  message: [
    'merchant.example wants you to sign in with your Ethereum account:',
    selected,
    '',
    'Claim administrator access to this new CloudShop store. No transaction or spending approval.',
    '',
    'URI: https://merchant.example/admin',
    'Version: 1',
    'Chain ID: 56',
    'Nonce: ' + nonce,
    'Issued At: 2027-01-15T08:00:00.000Z',
    'Expiration Time: 2027-01-15T08:05:00.000Z',
  ].join('\n'),
}

class Control extends Element {
  isConnected = true
  classList = { add() {}, remove() {} }
  get tagName() {
    return this.tag.toUpperCase()
  }
  get lastChild() {
    return this.children.at(-1)
  }
  append(...items) {
    super.append(
      ...items.map((item) => {
        if (item instanceof Element) return item
        const node = new Element('text')
        node.textContent = String(item)
        return node
      }),
    )
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  querySelector(selector) {
    const attr = /^\[([\w-]+)=([\w-]+)\]$/.exec(selector)
    if (attr) return this.nodes.find((node) => node.attrs[attr[1]] === attr[2])
    return super.querySelector(selector)
  }
  scrollIntoView() {}
}

async function view(t, activation = { stage: 'claim', wallet: true }, demo = false) {
  const app = new Control('div')
  const find = (id) => app.field(id)
  const api = []
  const rpc = []
  const routes = []
  const state = {
    now: issued + 1000,
    eth_requestAccounts: [address],
    eth_accounts: [selected],
    eth_chainId: '0x38',
    personal_sign: signature,
    '/activation': activation,
    '/wallet/challenge': valid,
    '/wallet/claim': { ok: true, key },
    '/activate': { ok: true, key },
    '/login': { ok: true },
  }
  const provider = {
    async request({ method, params }) {
      rpc.push([method, params])
      const value = await state[method]
      if (value instanceof Error) throw value
      return value
    },
  }
  globalThis.window = { ethereum: provider }
  globalThis.location = new URL(origin + '/admin#telegram')
  globalThis.Node = Control
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: (selector) =>
      selector === '#app [aria-busy=true]' && app.querySelector('[aria-busy=true]'),
  })
  t.mock.method(Date, 'now', () => state.now)
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    api.push([url, options.method, options.body && JSON.parse(options.body)])
    const data = await state[url.slice('/api/admin'.length)]
    return data instanceof Response ? data : Response.json(data)
  })
  const close = quickLogin(app, {
    demo,
    sync: (route) => routes.push(route),
    manual: () => routes.push('manual'),
  })
  t.after(() => {
    close()
    delete globalThis.document
    delete globalThis.Node
    delete globalThis.location
    delete globalThis.window
  })
  await setImmediate()
  async function submit(id = 'wallet-claim-form') {
    find(id).submit()
    await setImmediate()
  }
  return { app, find, routes, api, rpc, state, submit, close }
}

for (const [stage, wallet, demo] of [
  ['claim', false],
  ['claim', 'true'],
  ['claim', true, true],
  ['active', true],
  ['manual', true],
]) {
  test('wallet activation stays off for ' + JSON.stringify({ stage, wallet, demo }), async (t) => {
    const { find, rpc, routes } = await view(t, { stage, wallet }, demo)
    assert.equal(find('wallet-claim'), undefined)
    assert.equal(find('manual-claim'), undefined)
    if (stage === 'manual') assert.deepEqual(routes, ['manual'])
    else assert.ok(find('login'))
    assert.deepEqual(rpc, [])
  })
}

test('explicit wallet claim signs only the approved SIWE and requires the normal key backup', async (t) => {
  const { app, find, api, rpc, routes, submit } = await view(t)
  assert.equal(find('wallet-claim').textContent, '用收款钱包认领')
  assert.match(find('manual-claim').textContent, /Data Studio.*shop_activation.*activation_code/)
  assert.deepEqual(rpc, [])
  assert.deepEqual(api, [['/api/admin/activation', 'GET', undefined]])
  await submit()
  assert.deepEqual(rpc, [
    ['eth_requestAccounts', []],
    ['eth_chainId', []],
    ['eth_accounts', []],
    ['eth_chainId', []],
    ['personal_sign', ['0x' + Buffer.from(valid.message).toString('hex'), address]],
    ['eth_accounts', []],
    ['eth_chainId', []],
  ])
  assert.deepEqual(api.slice(1), [
    ['/api/admin/wallet/challenge', 'POST', { address }],
    ['/api/admin/wallet/claim', 'POST', { address, signature }],
  ])
  const output = find('quick-key')
  assert.equal(output.type, 'password')
  assert.equal(output.value, key)
  assert.equal(find('wallet-claim'), undefined)
  assert.doesNotMatch(app.textContent, /admin_b2|cdcdcd|afafaf/)
  await submit('activation-backup')
  assert.equal(api.length, 3)
  assert.deepEqual(routes, [])
  const backup = app.querySelector('[name=backedUp]')
  backup.checked = true
  backup.events.change()
  await submit('activation-backup')
  assert.equal(output.value, '')
  assert.deepEqual(routes, ['overview'])
  assert.deepEqual(api.at(-1), ['/api/admin/login', 'POST', { key }])
  assert.equal(location.href, origin + '/admin#telegram')
})

test('no insecure context, altered message, wrong origin, unrelated permission or stale challenge is signed', async (t) => {
  const { app, find, api, rpc, state, submit } = await view(t)
  location.protocol = 'http:'
  await submit()
  assert.match(app.textContent, /HTTPS/)
  location.protocol = 'https:'
  location.pathname = '/checkout'
  await submit()
  assert.deepEqual(rpc, [])
  location.pathname = '/admin/'
  const changed = (part, replacement) => ({ ...valid, message: valid.message.replace(part, replacement) })
  for (const challenge of [
    changed('merchant.example wants', 'different.example wants'),
    changed(selected, '0x' + '1'.repeat(40)),
    changed('No transaction or spending approval.', 'Approve unlimited spending.'),
    changed(origin, 'https://different.example'),
    changed('/admin', '/admin?access=all'),
    changed('Version: 1', 'Version: 2'),
    changed('Chain ID: 56', 'Chain ID: 1'),
    changed(nonce, nonce.toUpperCase()),
    changed(nonce, nonce.slice(1)),
    changed('08:00:00', '07:55:00'),
    changed('08:05:00', '08:15:00'),
    changed('\n', '\r\n'),
    { ...valid, message: valid.message + '\n' },
    { ...valid, message: [valid.message] },
    { ...valid, expires: String(valid.expires) },
    { ...valid, expires: valid.expires + 10000 },
  ]) {
    state['/wallet/challenge'] = challenge
    await submit()
    assert.match(find('wallet-claim-form').textContent, /认领消息与本店不符/)
  }
  state['/wallet/challenge'] = valid
  state.now = valid.expires
  await submit()
  assert.match(find('wallet-claim-form').textContent, /已过期/)
  assert.ok(!rpc.some(([method]) => method === 'personal_sign'))
  assert.ok(!api.some(([path]) => path.endsWith('/claim')))
})

test('a missing wallet, rejection, disconnection, wrong network and invalid signature leave manual activation available', async (t) => {
  const { app, find, api, state, submit } = await view(t)
  const provider = window.ethereum
  window.ethereum = undefined
  await submit()
  assert.match(app.textContent, /未检测到钱包/)
  window.ethereum = provider
  const deny = (code) => Object.assign(new Error('PRIVATE-ERROR'), { code })
  for (const [method, response, expected] of [
    ['eth_requestAccounts', deny(4001), /已取消/],
    ['eth_requestAccounts', deny(4100), /未授权连接/],
    ['eth_requestAccounts', [], /未授权连接/],
    ['eth_requestAccounts', ['0x' + '0'.repeat(40)], /非零/],
    ['eth_chainId', '0x1', /切换至 BSC/],
    ['personal_sign', deny(4001), /已取消/],
    ['personal_sign', deny(4900), /已断开/],
    ['personal_sign', deny(4200), /不支持/],
    ['personal_sign', deny(-32002), /待处理/],
    ['personal_sign', deny('other'), /钱包请求未完成/],
    ['personal_sign', [signature], /有效的钱包签名/],
  ]) {
    const original = state[method]
    state[method] = response
    await submit()
    assert.match(find('wallet-claim-form').textContent, expected)
    assert.doesNotMatch(app.textContent, /PRIVATE-ERROR/)
    assert.equal(find('manual-claim').inert, false)
    state[method] = original
  }
  assert.ok(!api.some(([path]) => path.endsWith('/claim')))
  find('quick-key').value = code
  await submit('login')
  assert.deepEqual(api.at(-1), ['/api/admin/activate', 'POST', { code }])
  assert.equal(find('quick-key').value, key)
})

test('a pending wallet blocks duplicate and manual submissions, and vice versa', async (t) => {
  const { find, api, rpc, state, submit } = await view(t)
  const signing = Promise.withResolvers()
  state.personal_sign = signing.promise
  await submit()
  assert.match(find('wallet-claim-form').textContent, /再签名/)
  assert.equal(find('manual-claim').inert, true)
  assert.equal(find('login').querySelector('fieldset').disabled, true)
  find('quick-key').value = code
  await submit()
  await submit('login')
  assert.equal(api.length, 2)
  assert.equal(rpc.filter(([method]) => method === 'eth_requestAccounts').length, 1)
  signing.reject({ code: 4001 })
  await setImmediate()
  assert.equal(find('manual-claim').inert, false)
  assert.equal(find('login').querySelector('fieldset').disabled, false)
  const pending = Promise.withResolvers()
  state['/activate'] = pending.promise
  await submit('login')
  assert.equal(find('wallet-claim-form').querySelector('fieldset').disabled, true)
  await submit()
  assert.equal(rpc.filter(([method]) => method === 'eth_requestAccounts').length, 1)
  pending.resolve({ ok: true, key })
  await setImmediate()
  assert.ok(find('activation-backup'))
})

for (const phase of ['/wallet/challenge', 'personal_sign']) {
  test(
    'an account, chain, provider, page or time change stops the claim while awaiting ' + phase,
    async (t) => {
      const { api, rpc, state, submit, find } = await view(t)
      const provider = window.ethereum
      const value = state[phase]
      for (const [change, warning] of [
        [() => (state.eth_accounts = ['0x' + '2'.repeat(40)]), /地址已变化/],
        [() => (state.eth_chainId = '0x1'), /切换至 BSC/],
        [() => (window.ethereum = { ...provider }), /钱包或地址已变化/],
        [() => (location.pathname = '/'), /HTTPS/],
        [() => (state.now = valid.expires), /已过期/],
      ]) {
        const pending = Promise.withResolvers()
        state[phase] = pending.promise
        await submit()
        change()
        pending.resolve(value)
        await setImmediate()
        assert.match(find('wallet-claim-form').textContent, warning)
        assert.equal(find('manual-claim').inert, false)
        window.ethereum = provider
        location.pathname = '/admin'
        state.eth_accounts = [address]
        state.eth_chainId = '0x38'
        state.now = issued + 1000
      }
      assert.ok(!api.some(([path]) => path.endsWith('/claim')))
      if (phase === '/wallet/challenge') assert.ok(!rpc.some(([method]) => method === 'personal_sign'))
    },
  )
}

for (const phase of ['eth_requestAccounts', '/wallet/challenge', 'personal_sign', '/wallet/claim']) {
  test('closing the page discards late ' + phase + ' results', async (t) => {
    const { app, api, rpc, state, submit, close } = await view(t)
    const value = state[phase]
    const pending = Promise.withResolvers()
    state[phase] = pending.promise
    await submit()
    const count = [api.length, rpc.length]
    close()
    pending.resolve(value)
    await setImmediate()
    assert.deepEqual([api.length, rpc.length], count)
    assert.equal(app.querySelector('input'), undefined)
    assert.doesNotMatch(app.textContent, /管理钥匙|admin_b2/)
  })
}

test('switching away and back during signing still cancels the attempt and removes listeners', async (t) => {
  const { api, state, submit, find } = await view(t)
  const provider = Object.assign(new EventEmitter(), window.ethereum)
  window.ethereum = provider
  for (const [event, changed, restored] of [
    ['chainChanged', '0x1', '0x38'],
    ['accountsChanged', [], [address]],
    ['disconnect'],
  ]) {
    const pending = Promise.withResolvers()
    state.personal_sign = pending.promise
    await submit()
    provider.emit(event, changed)
    if (restored) provider.emit(event, restored)
    pending.resolve(signature)
    await setImmediate()
    assert.match(find('wallet-claim-form').textContent, /钱包或地址已变化/)
    assert.deepEqual(provider.eventNames(), [])
    assert.ok(!api.some(([path]) => path.endsWith('/claim')))
  }
  state.personal_sign = signature
  await submit()
  assert.deepEqual(provider.eventNames(), [])
  assert.ok(find('activation-backup'))
})

test('an unanswered signing request times out and any delayed signature is ignored', async (t) => {
  const { api, state, submit, find } = await view(t)
  const pending = Promise.withResolvers()
  state.personal_sign = pending.promise
  let expire
  const schedule = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    if (delay === valid.expires - state.now) expire = callback
    else return schedule(callback, delay)
  })
  await submit()
  expire()
  await setImmediate()
  assert.match(find('wallet-claim-form').textContent, /已过期/)
  assert.equal(find('manual-claim').inert, false)
  pending.resolve(signature)
  await setImmediate()
  assert.equal(api.length, 2)
})

test('claim failures use local guidance, never expose unknown details and never retry automatically', async (t) => {
  const { find, api, rpc, state, submit } = await view(t)
  const fail = (error) => Response.json({ error, detail: key }, { status: 403 })
  for (const [error, warning] of [
    ['wallet_mismatch', /与本店不匹配/],
    ['invalid_address', /非零 EVM/],
    ['activation_unavailable', /目前无法认领/],
    ['uncertain', /尚未签名/],
  ]) {
    state['/wallet/challenge'] = fail(error)
    await submit()
    assert.match(find('wallet-claim-form').textContent, warning)
    assert.doesNotMatch(find('wallet-claim-form').textContent, /admin_b2|SHOP_TREASURY/)
  }
  assert.ok(!rpc.some(([method]) => method === 'personal_sign'))
  state['/wallet/challenge'] = valid
  for (const [response, warning] of [
    [fail('wallet_expired'), /已过期/],
    [fail('uncertain'), /重发认领码/],
    [{ ok: true, key: [key] }, /未收到完整/],
    [fail(key), /操作未完成/],
  ]) {
    state['/wallet/claim'] = response
    const before = api.length
    await submit()
    assert.equal(api.length - before, 2)
    assert.equal(find('activation-backup'), undefined)
    assert.match(find('wallet-claim-form').textContent, warning)
    assert.doesNotMatch(find('wallet-claim-form').textContent, /admin_b2/)
    assert.equal(find('manual-claim').inert, false)
  }
})
