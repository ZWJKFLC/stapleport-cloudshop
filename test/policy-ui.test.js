import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { encodeFunctionData, hashTypedData, parseAbi, toHex } from 'viem'
import { Element } from './basket-browser-fixture.js'
import { preparePolicy, policyRuleHash, validatePolicyContext } from '../src/payment/policy-terms.js'
import { ordersPage } from '../public/admin/orders.js'
import { settingsPage } from '../public/admin/shop.js'
import { marketCatalog, chainTag } from '../public/admin/sweep-markets.js'
import { HUB, pad, word } from '../public/admin/sweep-tx.js'
import {
  cancellationData, canPreparePolicy, checkedPreparation, emptyDigest, localPolicy, matchesAuthorization,
  policyBudget, policyContext, PolicyError, policyExecutor, policyUsage, previewPolicyLimits, validateLimits,
} from '../public/admin/policy-data.js'
import { bpsToPercent, percentToBps, smallOrder } from '../public/admin/policy-limits.js'
import { connectPolicyWallet } from '../public/admin/policy-wallet.js'

const routes = {
  1: ['0x7a250d5630b4cf539739df2c5dacb4c659f2488d', '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'],
  56: ['0x10ed43c718714eb63d5aa57b78b54704e256024e', '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'],
  8453: ['0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24', '0x4200000000000000000000000000000000000006'],
  42161: ['0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24', '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'],
}
const abi = parseAbi([
  'function leanPolicyState(address treasury,address token,bytes32 shopId)',
  'function cancelLeanPolicy(address token,bytes32 shopId,uint256 nonce)',
])
const treasury = '0x' + '1'.repeat(40)
const other = '0x' + '2'.repeat(40)
const shopId = '0x' + '3'.repeat(64)
const nonce = '9007199254740993'
const signature = '0x' + '4'.repeat(130)
const salts = [1, 2, 3, 4, 5].map((n) => toHex(n, { size: 32 }))

function sample(market = marketCatalog[2], allowDeferred = true, rule = {}) {
  const time = Math.floor(Date.now() / 1000)
  const { chainId, token, decimals, symbol } = market
  const [router, wrapped] = routes[chainId]
  const input = {
    maxFee: rule.maxFee ?? '0.02', minNet: rule.minNet ?? '0.08', totalCap: '0.05', maxGasAdvance: '0.000000123456789123',
    slots: salts.length, maxBps: 150, deadline: time + 3600, allowDeferred,
  }
  const valid = validatePolicyContext({
    success: true, nonce, time, activeDigest: emptyDigest, spentToken: '0', usedMask: '0',
    scope: {
      deployment: 'mainnet', chainId, sourceChainId: chainId, token, symbol, decimals, router, wrapped,
      hub: HUB, treasury, executor: policyExecutor, shopId,
    },
    document: {
      chainId, token, decimals, version: 2, issuedAt: time - 600, expiresAt: time + 7200, active: true,
      ttl: 150, previewGas: 700000, maxBidWei: '1000000000', minGross: '0.10', maxFee: '0.02',
      minNet: '0.08', reserveBps: 400, markupBps: 100, flat: '0.00005', ...rule,
    },
  }, market, treasury, shopId, time)
  const context = policyContext(structuredClone({
    ok: true, market, treasury, current: null, ...valid,
    ruleHashImmediate: policyRuleHash(valid, false), ruleHashDeferred: policyRuleHash(valid, true),
  }), market, treasury)
  const response = structuredClone({
    ok: true, ...preparePolicy(valid, input, salts), challenge: '5'.repeat(32), expiresAt: Date.now() + 300000,
  })
  const prepared = checkedPreparation(context, input, response)
  const current = { enabled: true, policy: prepared.policy, digest: prepared.digest, allowDeferred }
  return { market, context, response, input, prepared, current }
}

test('all hosted markets use the checked network, typed data, fee units, consent and cancellation arguments', () => {
  for (const market of marketCatalog) {
    for (const allowDeferred of [false, true]) {
      const { context, input, response, prepared, current } = sample(market, allowDeferred)
      assert.equal(hashTypedData(JSON.parse(prepared.data)), prepared.digest)
      assert.equal(prepared.allowDeferred, allowDeferred)
      assert.equal(prepared.policy.maxTokenIn, String(2n * 10n ** BigInt(market.decimals - 2)))
      assert.equal(prepared.policy.maxGasAdvance, '123456789123')
      assert.throws(() => checkedPreparation(context, { ...input, allowDeferred: !allowDeferred }, response), PolicyError)
      assert.equal(matchesAuthorization(current, prepared), true)
      assert.equal(matchesAuthorization({ ...current, enabled: false }, prepared), false)
      assert.equal(matchesAuthorization({ ...current, allowDeferred: !allowDeferred }, prepared), false)
      assert.equal(cancellationData(prepared.policy), encodeFunctionData({
        abi, functionName: 'cancelLeanPolicy', args: [market.token, shopId, BigInt(nonce)],
      }))
    }
  }
})

test('cap, ratio, slots, native fee, precision and time checks precede wallet access', () => {
  const { context, input } = sample()
  for (const override of [
    { maxFee: '0.020001' }, { maxFee: '0.0000001' }, { maxFee: '0' }, { minNet: '0.079999' },
    { totalCap: '0.01' }, { totalCap: '-1' }, { totalCap: '' }, { totalCap: undefined },
    { maxGasAdvance: '1e5' }, { maxGasAdvance: '0' },
    { maxBps: 0 }, { maxBps: 10001 }, { slots: 0 }, { slots: 257 }, { slots: 1.5 },
    { allowDeferred: 'true' }, { deadline: context.time + 1800 }, { deadline: context.document.expiresAt + 1 },
  ]) assert.throws(() => validateLimits(context, { ...input, ...override }), PolicyError)
  validateLimits(context, { ...input, maxBps: 10000, slots: 256, deadline: context.document.expiresAt })
})

test('editable percentages round-trip each integer basis point exactly and never round invalid shares', () => {
  for (let bps = 1; bps <= 10000; bps++) assert.equal(percentToBps(bpsToPercent(bps)), bps)
  assert.equal(bpsToPercent('1500'), '15')
  assert.equal(bpsToPercent('150'), '1.5')
  assert.equal(percentToBps('100.00'), 10000)
  assert.equal(percentToBps('14.29'), 1429)
  for (const text of ['', '0', '0.00', '0.001', '15.009', '100.01', '1e1', '1,5', '-15', ' 15', '15%', 15, null])
    assert.equal(percentToBps(text), null)
  for (const bps of ['0', '001', '1e2', '15.0', 0.5, 10001, [1500], null]) assert.equal(bpsToPercent(bps), '')
})

test('the sample limit uses each token precision and the strictest amount, share or net constraint', () => {
  for (const market of marketCatalog) {
    const { context } = sample(market)
    const scale = 10n ** BigInt(market.decimals - 6)
    const preview = (changes) => previewPolicyLimits(context, { ...smallOrder, ...changes })
    assert.deepEqual(preview({}), {
      cap: 15000n * scale, net: 85000n * scale, share: 15000n * scale, room: 15000n * scale, covered: null,
    })
    assert.equal(preview({ maxFee: '0.012' }).net, 88000n * scale)
    assert.equal(preview({ minNet: '0.099999' }).cap, scale)
    assert.equal(preview({ totalCap: '' }).covered, null)
    assert.equal(preview({ totalCap: '0.044999' }).covered, 2n)
    const gross = 100001n * scale
    const cap = gross * 149n / 10000n
    const result = preview({ maxBps: 149, sampleAmount: '0.100001' })
    assert.equal(result.cap, cap)
    assert.equal(result.net, gross - cap)
    assert.equal(policyBudget(context, '0.015', 256), '3.84')
    const smallest = '0.' + '0'.repeat(market.decimals - 1) + '1'
    assert.equal(policyBudget(context, smallest, 256), '0.' + '0'.repeat(market.decimals - 3) + '256')
    for (const changes of [
      { sampleAmount: '0.099999' }, { sampleAmount: '0.1000001' }, { sampleAmount: '10000000.000001' },
      { minNet: '0.10' }, { minNet: '0.11' }, { minNet: '0.079999' }, { maxFee: '0.020001' },
      { totalCap: '0.01499' }, { maxBps: 0 }, { maxBps: 10001 }, { maxBps: 1.2 },
    ]) assert.throws(() => preview(changes), PolicyError)
    for (const count of [0, 257, 1.2]) assert.throws(() => policyBudget(context, '0.015', count), PolicyError)
  }
})

test('registration blocks swapped scopes, altered EIP-712 data, same nonce and stale challenges', () => {
  const { market, context, input, response, current } = sample()
  for (const override of [
    { treasury: other }, { token: other }, { hub: other }, { executor: other }, { chainId: 56 },
    { deployment: undefined }, { sourceChainId: 8453 }, { symbol: 'USDT' }, { decimals: 18 },
  ]) assert.throws(() => policyContext({ ...context, scope: { ...context.scope, ...override } }, market, treasury), PolicyError)
  for (const override of [
    { time: context.time - 120 }, { nonce: -1 }, { activeDigest: current.digest }, { spentToken: '2' },
    { ruleHashImmediate: context.ruleHashDeferred }, { treasury: other }, { market: marketCatalog[0] },
  ]) assert.throws(() => policyContext({ ...context, ...override }, market, treasury), PolicyError)
  for (const change of [
    (data) => { data.primaryType = 'Permit' },
    (data) => { data.domain.chainId = 56 },
    (data) => { data.domain.name = 'Other' },
    (data) => { data.domain.version = '3' },
    (data) => { data.domain.verifyingContract = other },
    (data) => { data.types.LeanPolicy.reverse() },
    (data) => { data.types.EIP712Domain[0].type = 'address' },
    (data) => { data.message.unexpected = '0' },
    (data) => { data.message.ruleHash = context.ruleHashImmediate },
    (data) => { data.message.root = emptyDigest },
    (data) => { data.message.shopId = '0x' + '6'.repeat(64) },
    ...['token', 'treasury', 'executor', 'router'].map((key) => (data) => { data.message[key] = other }),
    ...['maxBps', 'slots', 'maxTokenIn', 'maxGasAdvance', 'minTreasuryOut', 'totalTokenCap', 'nonce',
      'deadline', 'validAfter'].map((key) => (data) => { data.message[key] = '9' }),
  ]) {
    const changed = structuredClone(response)
    change(changed.typedData)
    assert.throws(() => checkedPreparation(context, input, changed), PolicyError)
  }
  for (const override of [{ challenge: '' }, { digest: emptyDigest }, { expiresAt: 1 }])
    assert.throws(() => checkedPreparation(context, input, { ...response, ...override }), PolicyError)
  assert.throws(() => checkedPreparation({ ...context, current }, input, response), PolicyError)
})

test('local record survives unavailable upstream. Remaining limits reflect only confirmed on-chain use', () => {
  const { market, context, current } = sample()
  assert.equal(localPolicy({ ok: true, market, treasury, current }, market, treasury), current)
  const snapshot = { ...context, current, activeDigest: current.digest, spentToken: '500', usedMask: '21' }
  assert.deepEqual(policyUsage(snapshot), { remaining: 49500n, unused: 2 })
  assert.equal(policyUsage({ ...snapshot, nonce: '99' }), null)
  assert.equal(policyUsage({ ...snapshot, activeDigest: shopId }), null)
  assert.throws(() => policyUsage({ ...snapshot, spentToken: '50001' }), PolicyError)
  assert.throws(() => policyUsage({ ...snapshot, usedMask: '32' }), PolicyError)
})

function installWallet(t) {
  const { market, prepared } = sample()
  const listeners = new Map()
  const calls = []
  const state = {
    chain: chainTag(market), addresses: [treasury], live: true, changes: 0,
    result: '0x' + word(BigInt(nonce)) + word(0).repeat(3) + pad(prepared.policy.router),
  }
  const provider = {
    on(name, fn) { listeners.set(name, fn) },
    removeListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name) },
    async request({ method, params }) {
      calls.push(method)
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return state.addresses
      if (method === 'eth_chainId') return state.chain
      if (method === 'eth_call') {
        const data = encodeFunctionData({ abi, functionName: 'leanPolicyState', args: [treasury, market.token, shopId] })
        assert.deepEqual(params, [{ to: HUB, data }, 'latest'])
        return state.result
      }
      assert.equal(method, 'eth_signTypedData_v4')
      assert.deepEqual(params, [treasury, prepared.data])
      state.onSign?.()
      return signature
    },
  }
  const location = { origin: 'https://shop.test', protocol: 'https:', pathname: '/admin' }
  for (const [key, value] of Object.entries({ location, window: { ethereum: provider } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  const connect = () => connectPolicyWallet(prepared, market, () => state.live, () => state.changes++)
  return { connect, calls, listeners, state, location }
}

test('signing requires explicit trusted action, then rechecks the same wallet, chain and nonce', async (t) => {
  const { connect, calls, listeners } = installWallet(t)
  const wallet = await connect()
  await assert.rejects(wallet.sign({ isTrusted: false }), PolicyError)
  assert(!calls.includes('eth_signTypedData_v4'))
  assert.equal(await wallet.sign({ isTrusted: true }), signature)
  assert.equal(calls.filter((item) => item === 'eth_signTypedData_v4').length, 1)
  assert.equal(calls.filter((item) => item === 'eth_call').length, 3)
  wallet.close()
  assert.equal(listeners.size, 0)
  await assert.rejects(wallet.sign({ isTrusted: true }), PolicyError)
})

test('reject insecure pages, wrong account, network and previous policy usage before signing', async (t) => {
  const { connect, calls, listeners, location, state } = installWallet(t)
  location.protocol = 'http:'
  await assert.rejects(connect(), PolicyError)
  location.protocol = 'https:'
  location.pathname = '/'
  await assert.rejects(connect(), PolicyError)
  location.pathname = '/admin'
  assert.equal(calls.length, 0)
  state.addresses = [other]
  await assert.rejects(connect(), PolicyError)
  state.addresses = [treasury]
  state.chain = '0x38'
  await assert.rejects(connect(), PolicyError)
  state.chain = '0x1'
  const wallet = await connect()
  state.result = '0x' + word(1) + state.result.slice(66)
  await assert.rejects(wallet.sign({ isTrusted: true }), PolicyError)
  wallet.close()
  assert(!calls.includes('eth_signTypedData_v4'))
  assert.equal(listeners.size, 0)
})

test('discard the response if a wallet or page change occurs in the signing prompt', async (t) => {
  const { connect, listeners, state } = installWallet(t)
  for (const invalidate of [
    () => listeners.get('accountsChanged')([other]),
    () => listeners.get('chainChanged')('0x38'),
    () => listeners.get('disconnect')(),
    () => { state.live = false },
  ]) {
    const wallet = await connect()
    state.onSign = invalidate
    await assert.rejects(wallet.sign({ isTrusted: true }), PolicyError)
    wallet.close()
    assert.equal(listeners.size, 0)
  }
  assert.equal(state.changes, 3)
})

test('use the validated market when checking a fresh local response after an ambiguous result', () => {
  const { context, current, prepared } = sample()
  const saved = localPolicy(structuredClone({ ...context, current }), context.market, treasury)
  assert.equal(matchesAuthorization(saved, prepared), true)
  assert.throws(() => localPolicy({ ...context, current, treasury: other }, context.market, treasury), PolicyError)
})

class Control extends Element {
  isConnected = true
  checked = false
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  classList = { add() {}, remove() {} }
  get tagName() { return this.tag.toUpperCase() }
  getAttribute(name) { return this.attrs[name] }
  removeAttribute(name) { delete this.attrs[name] }
  prepend(node) { this.children.unshift(node) }
  scrollIntoView() {}
  querySelector(selector) {
    const pair = /^\[(\w+)=(\w+)\]$/.exec(selector)
    if (!pair) return super.querySelector(selector)
    return this.nodes.find((item) => (pair[1] === 'value' ? item.value : item.attrs[pair[1]]) === pair[2])
  }
}

function adminPage(t, ...results) {
  const calls = []
  const dialogs = []
  const ctx = {
    data: {
      shop: { name: '示例', treasury, paymentMode: 'hosted' }, retailMinimum: '0.1',
      paymentMarkets: {
        choices: marketCatalog, enabled: [marketCatalog[0].id], supported: marketCatalog.map((m) => m.id), version: 0,
      },
    },
    params: new URLSearchParams(),
  }
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
    body: {
      append(dialog) {
        dialog.showModal = () => {
          dialogs.push(dialog.textContent)
          dialog.returnValue = ctx.allow ? 'allow' : 'cancel'
          dialog.events.close()
        }
        dialog.remove = () => {}
      },
    },
  }
  for (const [key, value] of Object.entries({ Node: Control, document })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([options.method, path, options.body && JSON.parse(options.body)])
    const result = await results.shift()
    return result instanceof Response ? result : Response.json(result)
  })
  return { ctx, calls, dialogs }
}

async function submit(form) {
  form.submit()
  await setImmediate()
}

test('policy settings are optional and hidden for demo, direct, delegated and legacy shops', async (t) => {
  const market = marketCatalog[0]
  const { context } = sample(market)
  const { ctx, calls } = adminPage(t, context)
  for (const mode of ['direct', 'delegated']) {
    ctx.data.shop.paymentMode = mode
    assert.doesNotMatch(settingsPage(ctx).textContent, /限额归集授权/)
  }
  ctx.data.shop.paymentMode = 'hosted'
  ctx.data.retailMinimum = '1'
  assert.doesNotMatch(settingsPage(ctx).textContent, /限额归集授权/)
  ctx.data.retailMinimum = '0.1'
  ctx.demo = true
  assert.doesNotMatch(settingsPage(ctx).textContent, /限额归集授权/)
  ctx.demo = false
  assert.match(settingsPage(ctx).textContent, /限额归集授权（可选）/)
  const view = await settingsPage(ctx, 'policy')
  const query = view.field('policy-query')
  assert.equal(calls.length, 0)
  assert(!view.field('policy-prepare'))
  await submit(query)
  assert.deepEqual(calls, [['POST', '/api/admin/collection/policy/context', { marketId: market.id }]])
  assert.match(view.textContent, /官方费用规则/)
  const prepare = view.field('policy-prepare')
  assert.equal(prepare.elements.namedItem('allowDeferred').checked, false)
  assert.equal(prepare.elements.namedItem('key').value, '')
  const select = query.elements.namedItem('marketId')
  select.value = marketCatalog[1].id
  select.events.change()
  assert(!view.field('policy-prepare'))
  assert.equal(calls.length, 1)
})

test('the small-order preset is local to the selected market and never fills a budget or consent', async (t) => {
  const { ctx, calls, dialogs } = adminPage(t, ...marketCatalog.map((market) => sample(market).context))
  ctx.data.paymentMarkets.enabled = marketCatalog.map((market) => market.id)
  const view = await settingsPage(ctx, 'policy')
  const query = view.field('policy-query')
  const select = query.elements.namedItem('marketId')
  for (const [index, market] of marketCatalog.entries()) {
    select.value = market.id
    select.events.change()
    assert(!view.field('policy-prepare'))
    await submit(query)
    const target = view.field('policy-prepare')
    const input = (name) => target.elements.namedItem(name)
    const preset = target.field('policy-small')
    const preview = target.field('policy-preview')
    const symbol = market.chainId === 42161 && market.symbol === 'USDT' ? 'USD₮0' : market.symbol
    assert.equal(preset.attrs.type, 'button')
    assert(preset.textContent.includes('0.10 ' + symbol))
    for (const name of ['maxFee', 'minNet', 'sampleAmount', 'maxPercent', 'maxBps']) assert.equal(input(name).value, '')
    preset.events.click()
    for (const [name, value] of Object.entries(smallOrder)) assert.equal(input(name).value, String(value))
    assert.equal(input('maxPercent').value, '15')
    for (const name of ['totalCap', 'slots', 'maxGasAdvance', 'deadline', 'key']) assert.equal(input(name).value, '')
    assert.equal(input('allowDeferred').checked, false)
    assert(preview.textContent.includes('0.015 ' + symbol))
    assert(preview.textContent.includes('0.085 ' + symbol))
    assert.match(preview.textContent, /未同意延后归集/)
    assert.equal(target.field('policy-budget').disabled, true)
    input('maxPercent').input('1.5')
    assert.equal(input('maxBps').value, '150')
    assert.match(preview.textContent, /0\.0015 .*0\.0985 /)
    input('maxBps').input('1429')
    assert.equal(input('maxPercent').value, '14.29')
    assert.match(preview.textContent, /0\.01429 .*0\.08571 /)
    input('maxPercent').input('14.291')
    assert.equal(input('maxBps').value, '')
    assert.doesNotMatch(preview.textContent, /0\.01429 /)
    input('maxBps').input('10001')
    assert.equal(input('maxPercent').value, '')
    assert.match(preview.textContent, /核对费用占比/)
    input('allowDeferred').checked = true
    input('allowDeferred').events.change()
    preset.events.click()
    assert.match(preview.textContent, /已同意延后归集/)
    input('minNet').input('0.1')
    assert.match(preview.textContent, /没有可用的扣费空间/)
    input('sampleAmount').input('0.12')
    assert.match(preview.textContent, /0\.015 .*0\.105 /)
    assert.equal(calls.length, index + 1)
    assert.equal(dialogs.length, 0)
  }
})

test('presets incompatible with the official floor or fee limits stay disabled without changing manual input', async (t) => {
  const market = marketCatalog[2]
  const cases = [
    [{ minGross: '0.100001' }, /低于本期最低订单额/],
    [{ maxFee: '0.014999' }, /单笔费用上限不能高于/],
    [{ minNet: '0.085001' }, /单笔最低净收不能低于/],
  ]
  const { ctx, calls } = adminPage(t, ...cases.map(([rule]) => sample(market, false, rule).context))
  ctx.data.paymentMarkets.enabled = [market.id]
  const view = await settingsPage(ctx, 'policy')
  for (const [, reason] of cases) {
    await submit(view.field('policy-query'))
    const target = view.field('policy-prepare')
    const preset = target.field('policy-small')
    assert.equal(preset.disabled, true)
    assert.match(target.textContent, reason)
    const input = (name) => target.elements.namedItem(name)
    input('maxFee').input('0.01')
    input('minNet').input('0.09')
    input('maxPercent').input('5')
    input('sampleAmount').input('0.2')
    preset.events.click()
    assert.equal(input('maxFee').value, '0.01')
    assert.equal(input('minNet').value, '0.09')
    assert.equal(input('maxBps').value, '500')
    assert.equal(input('sampleAmount').value, '0.2')
    assert.match(target.field('policy-preview').textContent, /0\.01 USDC.*0\.19 USDC/)
  }
  assert.equal(calls.length, cases.length)
})

function gasReference(context, fields = {}) {
  const checkedAt = context.time * 1000
  return {
    ok: true, market: context.market, amount: '0.1', checkedAt,
    preview: {
      state: 'quoted', version: context.document.version, quotedAt: checkedAt - 1000, expiresAt: checkedAt + 30000,
      block: 1234, cost: '0.01', networkWei: '123456789123', ...fields,
    },
  }
}

test('a manual gas reference uses a fixed sample without sending private inputs or requesting again on edits', async (t) => {
  const contexts = marketCatalog.map((market) => sample(market).context)
  const { ctx, calls } = adminPage(t, ...contexts.flatMap((context) => [context, gasReference(context)]))
  ctx.data.paymentMarkets.enabled = marketCatalog.map((market) => market.id)
  const view = await settingsPage(ctx, 'policy')
  const query = view.field('policy-query')
  const select = query.elements.namedItem('marketId')
  for (const [i, market] of marketCatalog.entries()) {
    select.value = market.id
    select.events.change()
    assert(!view.field('policy-gas-preview'))
    await submit(query)
    const form = view.field('policy-prepare')
    const input = (name) => form.elements.namedItem(name)
    const gas = input('maxGasAdvance')
    const lookup = form.field('policy-gas-quote')
    const result = form.field('policy-gas-preview')
    const symbol = market.chainId === 42161 && market.symbol === 'USDT' ? 'USD₮0' : market.symbol
    input('key').value = 'secret-local-only'
    input('maxFee').input('0.011')
    input('sampleAmount').input('100.01')
    gas.input('0.000000123456789123')
    assert.equal(lookup.attrs.type, 'button')
    assert.equal(result.textContent, '')
    assert.equal(calls.length, i * 2 + 1)
    await lookup.events.click()
    assert.deepEqual(calls.at(-1), ['POST', '/api/admin/collection/estimate', {
      marketId: market.id, amount: '0.1', maxFee: '0.015', maxBps: 1500, minNet: '0.085',
    }])
    assert(result.textContent.includes('约 0.01 ' + symbol))
    assert.match(result.textContent, /仅供参考.*有效至/)
    assert.equal(gas.value, '0.000000123456789123')
    assert.equal(input('key').value, 'secret-local-only')
    assert.equal(input('maxFee').value, '0.011')
    assert.equal(input('allowDeferred').checked, false)
    gas.input('0.000000246913578246')
    assert(result.textContent.includes('约 0.02 ' + symbol))
    gas.input('0.000000000000000001')
    assert(result.textContent.includes('不足 0.000001 ' + symbol))
    for (const value of ['0', '', '1e-6', '0.0000000000000000001']) {
      gas.input(value)
      assert.doesNotMatch(result.textContent, /约 |不足 /)
    }
    assert.equal(calls.length, i * 2 + 2)
  }
})

test('gas cost conversion uses exact 18-decimal values and expires against the server check time', async (t) => {
  const now = 1800000000000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  t.mock.method(performance, 'now', () => Date.now() - now)
  const { context } = sample(marketCatalog[0])
  const quote = (cost) => gasReference(context, { cost, networkWei: '900719925474099312345' })
  const { ctx, calls } = adminPage(t, context, quote('0.123456499999999999'), quote('0.1234565'))
  const view = await settingsPage(ctx, 'policy')
  await submit(view.field('policy-query'))
  const gas = view.field('policy-prepare').elements.namedItem('maxGasAdvance')
  const lookup = view.field('policy-gas-quote')
  const result = view.field('policy-gas-preview')
  gas.input('900.719925474099312345')
  await lookup.events.click()
  assert.match(result.textContent, /约 0\.123456 USDT/)
  await lookup.events.click()
  t.mock.timers.tick(29999)
  assert.match(result.textContent, /约 0\.123457 USDT/)
  t.mock.timers.tick(1)
  gas.input('1')
  assert.match(result.textContent, /已过期/)
  assert.doesNotMatch(result.textContent, /USDT/)
  assert.equal(calls.length, 3)
})

test('invalid, mismatched, expired and unavailable gas quotes never retain an earlier conversion', async (t) => {
  const { context } = sample(marketCatalog[0])
  const quote = gasReference(context)
  const now = quote.checkedAt
  const bad = [
    { ...quote, market: marketCatalog[1] }, { ...quote, amount: '0.11' }, { ...quote, checkedAt: now - 6000 },
    { ...quote, preview: null }, Response.json({ error: 'network' }, { status: 503 }),
    ...[
      { state: 'paused' }, { version: context.document.version + 1 }, { block: 0 },
      { cost: '0' }, { cost: '0.0000000000000000001' }, { cost: '1e-6' },
      { networkWei: '0' }, { networkWei: 12 }, { networkWei: '-1' }, { networkWei: (1n << 256n).toString() },
      { networkWei: undefined }, { quotedAt: now + 5001 }, { expiresAt: now },
      { expiresAt: now + context.document.ttl * 1000 + 1 },
    ].map((fields) => gasReference(context, fields)),
  ]
  const { ctx } = adminPage(t, context, quote, ...bad)
  const view = await settingsPage(ctx, 'policy')
  await submit(view.field('policy-query'))
  const gas = view.field('policy-prepare').elements.namedItem('maxGasAdvance')
  const lookup = view.field('policy-gas-quote')
  const result = view.field('policy-gas-preview')
  gas.input('0.000000123456789123')
  await lookup.events.click()
  assert.match(result.textContent, /约 0\.01 USDT/)
  for (const _ of bad) {
    await lookup.events.click()
    assert.doesNotMatch(result.textContent, /USDT/)
    assert.match(result.textContent, /无法核对|已过期/)
    assert.equal(gas.value, '0.000000123456789123')
    assert.equal(lookup.disabled, false)
  }
})

test('a pending gas lookup ignores repeated clicks and discards late results after a market switch', async (t) => {
  const { context } = sample(marketCatalog[0])
  let finish
  const pending = new Promise((resolve) => { finish = resolve })
  const { ctx, calls } = adminPage(t, context, pending)
  const view = await settingsPage(ctx, 'policy')
  const query = view.field('policy-query')
  await submit(query)
  const lookup = view.field('policy-gas-quote')
  const output = view.field('policy-gas-preview')
  const waiting = lookup.events.click()
  assert.equal(lookup.disabled, true)
  await lookup.events.click()
  assert.equal(calls.length, 2)
  const select = query.elements.namedItem('marketId')
  select.value = marketCatalog[1].id
  select.events.change()
  output.isConnected = false
  finish(gasReference(context))
  await waiting
  assert(!view.field('policy-gas-preview'))
  assert.doesNotMatch(output.textContent, /有效至/)
})

test('budget and deadline shortcuts require a click and only the original grant fields reach preparation', async (t) => {
  const market = marketCatalog[2]
  const { context, input, response } = sample(market, false)
  const { ctx, calls, dialogs } = adminPage(t, context, response)
  ctx.data.paymentMarkets.enabled = [market.id]
  const view = await settingsPage(ctx, 'policy')
  await submit(view.field('policy-query'))
  const form = view.field('policy-prepare')
  const field = (name) => form.elements.namedItem(name)
  const shortcut = (text) => form.nodes.find((node) => node.tag === 'button' && node.textContent === text)
  const budget = form.field('policy-budget')
  const preview = form.field('policy-preview')
  form.field('policy-small').events.click()
  shortcut('10 笔').events.click()
  assert.equal(field('slots').value, '10')
  assert.equal(field('totalCap').value, '')
  assert.equal(budget.disabled, false)
  budget.events.click()
  assert.equal(field('totalCap').value, '0.15')
  assert.match(preview.textContent, /10 \/ 10 笔/)
  field('totalCap').input('0.031')
  field('slots').input('20')
  assert.match(preview.textContent, /2 \/ 20 笔/)
  assert.equal(field('totalCap').value, '0.031')
  assert.equal(shortcut('1 天').disabled, true)
  form.field('policy-expiry').events.click()
  assert.equal(Date.parse(field('deadline').value), context.document.expiresAt * 1000)
  field('maxGasAdvance').input(input.maxGasAdvance)
  assert.match(form.textContent, /123,456,789,123 wei/)
  form.field('policy-small').events.click()
  assert.equal(field('maxGasAdvance').value, input.maxGasAdvance)
  assert.equal(field('totalCap').value, '0.031')
  assert.equal(field('slots').value, '20')
  assert.equal(Date.parse(field('deadline').value), context.document.expiresAt * 1000)
  assert.equal(field('allowDeferred').checked, false)
  field('slots').input(String(input.slots))
  field('minNet').input(input.minNet)
  field('maxFee').input(input.maxFee)
  field('totalCap').input(input.totalCap)
  field('maxPercent').input('1.50')
  field('sampleAmount').input('0.123456')
  const date = new Date(input.deadline * 1000)
  field('deadline').value = new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
  const key = 'admin_' + '7'.repeat(64)
  field('key').value = key
  field('maxBps').value = '151'
  await submit(form)
  assert.equal(field('key').value, '')
  assert.equal(calls.length, 1)
  assert.match(form.textContent, /核对费用占比/)
  field('maxPercent').input('1.5')
  field('key').value = key
  await submit(form)
  assert.equal(field('key').value, '')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], ['POST', '/api/admin/collection/policy/prepare', { marketId: market.id, key, ...input }])
  assert.equal(dialogs.length, 1)
  assert.match(dialogs[0], /1\.50% · 150 基点.*不同意延后归集/)
  assert(!dialogs[0].includes(key))
})

test('an outage still allows a confirmed local stop with explicit standard-hosting consent', async (t) => {
  const market = marketCatalog[0]
  const { context, current } = sample(market)
  const outage = () => Response.json({ error: 'policy_unavailable' }, { status: 503 })
  const stopped = { ...current, enabled: false }
  const { ctx, calls, dialogs } = adminPage(t,
    outage(), { ...context, current }, { ok: true, current: stopped }, outage(), { ...context, current: stopped })
  const view = await settingsPage(ctx, 'policy')
  await submit(view.field('policy-query'))
  const change = view.field('policy-change')
  assert.match(view.textContent, /尚未核对链上状态/)
  assert.match(view.textContent, /费用条件可能不同/)
  assert(!view.field('policy-prepare'))
  const key = 'admin_' + '7'.repeat(64)
  const secret = change.elements.namedItem('key')
  secret.value = key
  await submit(change)
  assert.equal(secret.value, '')
  assert.equal(calls.length, 2)
  assert.equal(dialogs.length, 0)
  change.elements.namedItem('consent').checked = true
  secret.value = key
  await submit(change)
  assert.equal(dialogs.length, 1)
  assert.equal(calls.length, 2)
  ctx.allow = true
  secret.value = key
  await submit(change)
  assert.deepEqual(calls[2], ['POST', '/api/admin/collection/policy/disable', {
    key, marketId: market.id, digest: current.digest, acknowledgeStandard: true,
  }])
  assert.match(view.textContent, /本店已停用/)
  assert(!view.field('policy-change'))
})

test('unconfirmed registrations cannot be restored or replaced under the wrong nonce or digest', async (t) => {
  const market = marketCatalog[0]
  const { context, current, input, response } = sample(market)
  const pending = { ...current, enabled: false, pending: true }
  const local = { ...context, current: pending }
  const registered = { ...local, registeredNonce: nonce, registeredDigest: current.digest }
  const conflict = { ...registered, registeredDigest: shopId }
  const upstreamOnly = { ...registered, current: null }
  assert.throws(() => policyContext({ ...local, registeredNonce: nonce }, market, treasury), PolicyError)
  assert.throws(() => policyContext({ ...local, registeredDigest: current.digest }, market, treasury), PolicyError)
  assert.throws(() => checkedPreparation(upstreamOnly, input, response), PolicyError)
  assert.equal(canPreparePolicy(local), true)
  assert.equal(canPreparePolicy(registered), false)
  assert.equal(canPreparePolicy(conflict), false)
  assert.equal(policyUsage(local), null)
  assert.equal(policyUsage(conflict), null)
  assert.equal(policyUsage(registered).unused, 5)
  const { ctx } = adminPage(t, conflict, local, upstreamOnly, registered)
  const view = await settingsPage(ctx, 'policy')
  const query = view.field('policy-query')
  await submit(query)
  assert.match(view.textContent, /登记结果待核对.*新单暂缓/)
  assert.match(view.textContent, /改用常规托管/)
  assert(!view.field('policy-prepare') && !view.field('policy-restore'))
  await submit(query)
  assert(view.field('policy-prepare') && !view.field('policy-restore'))
  await submit(query)
  assert(!view.field('policy-prepare'))
  assert(view.field('policy-cancellation'))
  await submit(query)
  assert(view.field('policy-change') && view.field('policy-restore') && !view.field('policy-prepare'))
  assert.match(view.textContent, /成功建单即占用名额.*不会自动返还/)
})

test('paid undelivered orders display read-only reconciliation and no collection shortcut until delivery', async (t) => {
  const id = 'sample_hold'
  const hold = { treasury, channel: 'b'.repeat(32), path: '0x' + 'c'.repeat(64), expired: false }
  const order = {
    id, address: other, treasury, state: 'review', paymentMode: 'hosted', settlement: 'unswept',
    amount: '1', accepted: '1', received: '1', createdAt: Date.now(), expiresAt: Date.now(), source: 'peer',
    market: marketCatalog[4], name: '示例', quantity: 1,
  }
  const legacy = { ...order }
  delete legacy.market
  const { ctx, calls } = adminPage(t,
    { order: { ...order, collectionHold: hold } },
    { order: { ...legacy, collectionHold: { ...hold, expired: true } } },
    { order: { ...order, collectionHold: { ...hold, treasury: other } } },
    { order: { ...order, collectionHold: { ...hold, verified: false, expired: true } } },
    { order: { ...order, state: 'delivered', fee: '0.001', reason: 'policy_superseded' } },
  )
  const waiting = await ordersPage(ctx, id)
  assert.match(waiting.textContent, /交付前不会自动归集/)
  assert.match(waiting.textContent, /Base · USDC · 链 ID 8453/)
  assert(waiting.textContent.includes(hold.path) && waiting.textContent.includes(hold.channel))
  assert.doesNotMatch(waiting.textContent, /前往资金归集|人工处理退款/)
  const expired = await ordersPage(ctx, id)
  assert.match(expired.textContent, /超过 7 天交付期.*联系买家人工处理退款/)
  assert.match(expired.textContent, /BSC · USDT · 链 ID 56/)
  assert.doesNotMatch(expired.textContent, /前往资金归集/)
  const invalid = await ordersPage(ctx, id)
  assert.match(invalid.textContent, /归集核账信息不完整/)
  const unverified = await ordersPage(ctx, id)
  assert.match(unverified.textContent, /尚未核收.*迟付、少付或多付/)
  assert.doesNotMatch(unverified.textContent, /超过 7 天交付期/)
  const delivered = await ordersPage(ctx, id)
  assert.match(delivered.textContent, /前往资金归集/)
  assert.match(delivered.textContent, /已核实归集费0\.001 USDC/)
  assert.match(delivered.textContent, /原归集已被替代/)
  assert.doesNotMatch(delivered.textContent, /原链核账/)
  assert(calls.every(([method, path]) => method === 'GET' && path === '/api/admin/orders/' + id))
})
