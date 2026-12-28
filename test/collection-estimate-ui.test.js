import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { collectionEstimate } from '../public/admin/collection-estimate.js'
import { settingsPage } from '../public/admin/shop.js'
import { BSC_USDT as bsc, marketCatalog } from '../public/admin/sweep-markets.js'
import { Element } from './basket-browser-fixture.js'

const base = marketCatalog.find((item) => item.chainId === 8453)
const arb = marketCatalog.find((item) => item.chainId === 42161 && item.symbol === 'USDT')
const now = 1800000000000
const live = { state: 'eligible', minimum: '0.09', shareBps: 150, quotedAt: now }
const preview = {
  state: 'quoted', version: 3, quotedAt: now, expiresAt: now + 30000, block: 243,
  cost: '0.0007', reserve: '0.0001', markup: '0.0002', totalFee: '0.001',
  maxFee: '0.015', minGross: '0.1', minNet: '0.085',
  minimum: '0.1', estimatedNet: '0.099', reason: 'ok',
}
const quote = { ok: true, market: bsc, checkedAt: now, amount: '0.1', live, preview }
const payload = { marketId: bsc.id, amount: '0.1', maxFee: '0.02', maxBps: 150, minNet: '0.08' }
const formDefaults = { marketId: bsc.id, amount: '0.1', maxFee: '0.02', maxPercent: '1.5', minNet: '0.08' }
const unavailable = { state: 'unavailable', minimum: null, shareBps: null, quotedAt: null }

class Control extends Element {
  isConnected = true
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  classList = { add() {}, remove() {} }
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
    const pair = /^\[(\w+)=(\w+)\]$/.exec(selector)
    if (!pair) return super.querySelector(selector)
    return this.nodes.find((item) => (pair[1] === 'value' ? item.value : item.attrs[pair[1]]) === pair[2])
  }
  scrollIntoView() {}
}

function environment(t, ...responses) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const calls = []
  const ctx = {
    data: {
      paymentMarkets: { version: 0, choices: marketCatalog, enabled: [bsc.id], supported: [bsc.id] },
      shop: {
        name: '书店', treasury: '0x' + '1'.repeat(40), paymentMode: 'hosted', support: 'owner@example.test',
      },
      retailMinimum: '0.1',
    },
  }
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ Node: Control, document })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before)
      else delete globalThis[key]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, options.method, JSON.parse(options.body)])
    const result = await responses.shift()
    return result instanceof Response ? result : Response.json(result)
  })
  const form = settingsPage(ctx).field('collection-estimate')
  const input = (name) => form.elements.namedItem(name)
  const output = form.querySelector('[role=status]')
  const error = form.querySelector('[role=alert]')
  return { ctx, calls, form, input, output, error }
}

async function run(form) {
  form.submit()
  await setImmediate()
}

test('only eligible hosted shops offer an explicit one-off query with seven options before activation', async (t) => {
  const { ctx, calls, form, input, output } = environment(t, quote)
  assert.match(settingsPage(ctx).textContent, /收款网络与币种（可选）.*试算自动归集门槛/)
  assert.match(form.textContent, /不会建单、授权或扣款.*不限制开单.*不保证自动归集/)
  assert.match(form.textContent, /本次试算上限.*150 基点等于 1\.50%/)
  assert.equal(input('marketId').querySelectorAll('option').length, 7)
  assert.match(input('marketId').textContent, /Base · USDC（未开通）.*Arbitrum One · USD₮0（未开通）/)
  for (const [name, value] of Object.entries(formDefaults)) assert.equal(input(name).value, value)
  assert.deepEqual(calls, [])
  await run(form)
  assert.deepEqual(calls, [['/api/admin/collection/estimate', 'POST', payload]])
  assert.match(output.textContent, /当前官方门槛.*达到当前门槛.*0\.09 USDT.*1\.50%/)
  assert.match(output.textContent, /下发规则试算.*规则版本 3.*满足本次试算条件.*0\.001 USDT.*0\.099 USDT/)
  assert.match(output.textContent, /成本0\.0007 USDT.*缓冲0\.0001 USDT.*加价0\.0002 USDT/)
  assert.match(output.textContent, /单笔费用上限0\.015 USDT.*最低净收0\.085 USDT.*#243/)
  assert.match(output.textContent, /执行前须重新计算/)
  for (const mode of ['direct', 'delegated']) {
    ctx.data.shop.paymentMode = mode
    const note = collectionEstimate(ctx)
    assert(!note.querySelector('form'))
    assert.match(note.textContent, /无需查询官方门槛.*自有 Worker.*启用自动归集.*延后条件.*Gas 钱包支付/)
    assert.equal(note.querySelector('a').attrs.href, '#sweep')
  }
  delete ctx.data.paymentMarkets
  assert.equal(collectionEstimate(ctx), null)
  assert.doesNotMatch(settingsPage(ctx).textContent, /试算自动归集门槛/)
  assert.equal(calls.length, 1)
})

test('the selected market, amount and personal limits stay independent of actual hosted availability', async (t) => {
  const { calls, input, form, output } = environment(t, {
    ...quote, market: arb, amount: '0.1',
    live: { ...live, state: 'below_threshold', minimum: '1.5' }, preview: null,
  }, { ...quote, market: base, preview: { state: 'paused' } })
  input('marketId').input(arb.id)
  input('amount').input('0.100000')
  input('maxFee').input('0.000001')
  input('minNet').input('0')
  input('maxPercent').input('100')
  assert(form.textContent.includes(arb.token))
  assert.match(form.textContent, /100\.00%/)
  assert.deepEqual(calls, [])
  await run(form)
  assert.deepEqual(calls[0][2], { marketId: arb.id, amount: '0.100000', maxFee: '0.000001', minNet: '0', maxBps: 10000 })
  assert.match(output.textContent, /Arbitrum One · USD₮0.*低于当前门槛.*1\.5 USD₮0.*暂未提供/)
  assert.doesNotMatch(output.textContent, /预计净收|USDT/)
  input('marketId').input(base.id)
  assert.match(output.textContent, /参数已更改/)
  await run(form)
  assert.match(output.textContent, /Base · USDC.*达到当前门槛.*试算已暂停/)
  assert.doesNotMatch(output.textContent, /Arbitrum|预计净收/)
})

test('the small order example retains the chosen asset, clears stale results and never submits by itself', async (t) => {
  const { calls, form, input, output } = environment(t, { ...quote, market: base }, { ...quote, market: base })
  input('marketId').input(base.id)
  assert.match(form.textContent, /订单标价USDC/)
  await run(form)
  assert.match(output.textContent, /预计净收/)
  const preset = form.field('estimate-small')
  assert.equal(preset.attrs.type, 'button')
  preset.events.click()
  assert.equal(calls.length, 1)
  assert.equal(input('maxPercent').value, '15')
  assert.match(output.textContent, /参数已更改/)
  assert.equal(form.querySelector('details').open, true)
  await run(form)
  assert.deepEqual(calls[1][2], { marketId: base.id, amount: '0.10', maxFee: '0.015', maxBps: 1500, minNet: '0.085' })
  assert.match(output.textContent, /0\.099 USDC/)
  input('marketId').input(arb.id)
  assert.match(form.textContent, /订单标价USD₮0/)
  assert.doesNotMatch(output.textContent, /预计净收/)
})

test('Arbitrum shows the L1 share inside cost and rejects missing or mismatched fee portions', async (t) => {
  const response = (arbitrum) => ({ ...quote, market: arb, preview: { ...preview, arbitrum } })
  const { form, input, output } = environment(t,
    response({ execution: '0.00068', l1Data: '0.00002' }),
    response({ execution: '0.0007', l1Data: '0' }),
    response({ execution: '0.0007', l1Data: '0.00002' }), response(undefined))
  input('marketId').input(arb.id)
  await run(form)
  assert.match(output.textContent, /试算手续费0\.001 USD₮0.*预计净收0\.099 USD₮0/)
  assert.match(output.textContent, /链上成本0\.0007 USD₮0.*L2 执行费0\.00068 USD₮0.*L1 数据费0\.00002 USD₮0.*已计入/)
  await run(form)
  assert.match(output.textContent, /L1 数据费<0\.000001 USD₮0/)
  for (let n = 0; n < 2; n++) {
    await run(form)
    assert.match(output.textContent, /暂时无法核对试算报价/)
    assert.doesNotMatch(output.textContent, /预计净收|L1 数据费/)
  }
})

test('unsafe amounts, unknown markets and invalid basis points never leave the form', async (t) => {
  const { calls, input, form, error, ctx } = environment(t, {
    ...quote, amount: '10000000', live: unavailable, preview: null,
  })
  for (const [name, bad] of Object.entries({
    marketId: ['unknown', '56/' + base.token],
    amount: ['0.099999', '-1', '0.0000001', '01', '1e3', '10000000.000001', ''],
    maxFee: ['0', '-2', '10000001', '1.0000001'],
    maxPercent: ['0', '100.01', '0.001', '1e1', '-2', ''],
    minNet: ['-1', '0.0000001', '10000000.000001'],
  })) {
    for (const value of bad) {
      input(name).input(value)
      await run(form)
      assert(error.textContent, name + ' ' + value)
    }
    input(name).input(formDefaults[name])
  }
  ctx.demo = true
  await run(form)
  assert.deepEqual(calls, [])
  ctx.demo = false
  for (const name of ['amount', 'maxFee', 'minNet']) input(name).input('10000000')
  input('maxPercent').input('0.01')
  assert.match(form.textContent, /0\.01%/)
  await run(form)
  assert.equal(calls.length, 1)
  assert.equal(error.textContent, '')
})

test('live service states and all fee limits explain unavailability without inventing net proceeds', async (t) => {
  const cases = [
    ['absolute_cap', /费用超过单笔上限/],
    ['share_cap', /费用占比超过/],
    ['min_net', /低于最低净收/],
    ['min_gross', /低于规则的最低订单/],
  ]
  const negative = cases.map(([reason]) => ({
    ...quote, live: { ...unavailable, state: 'limited', shareBps: 200, quotedAt: now },
    preview: { ...preview, reason, minimum: reason === 'absolute_cap' ? null : '2', estimatedNet: null },
  }))
  const { form, output } = environment(t, ...negative,
    { ...quote, live: { ...unavailable, state: 'manual' }, preview: null },
    { ...quote, live: unavailable, preview: { state: 'unavailable' } })
  for (const [, reason] of cases) {
    await run(form)
    assert.match(output.textContent, reason)
    assert.match(output.textContent, /链上费用受限.*2\.00%/)
    assert.doesNotMatch(output.textContent, /预计净收|满足本次试算条件/)
  }
  await run(form)
  assert.match(output.textContent, /当前需自行归集/)
  await run(form)
  assert.match(output.textContent, /暂时无法核对官方门槛.*暂时无法核对试算报价/)
})

test('overlapping clicks, late responses, changed fields and detached forms cannot restore an old quote', async (t) => {
  const earlier = Promise.withResolvers()
  const later = Promise.withResolvers()
  const { calls, form, input, output, error } = environment(t, earlier.promise, quote, later.promise)
  form.submit()
  await run(form)
  assert.equal(calls.length, 1)
  input('amount').input('0.2')
  input('amount').input('0.1')
  earlier.resolve(quote)
  await setImmediate()
  assert.doesNotMatch(output.textContent, /当前官方门槛|预计净收/)
  await run(form)
  assert.match(output.textContent, /预计净收/)
  input('minNet').input('0.09')
  assert.doesNotMatch(output.textContent, /预计净收/)
  form.submit()
  form.isConnected = false
  later.resolve(Response.json({ error: 'rate_limited' }, { status: 429 }))
  await setImmediate()
  assert.equal(error.textContent, '')
  assert.equal(calls.length, 3)
})

test('official and preview quotes expire independently without an automatic refresh', async (t) => {
  const { calls, form, output } = environment(t, quote)
  await run(form)
  t.mock.timers.tick(30000)
  assert.match(output.textContent, /达到当前门槛.*试算报价已过期/)
  assert.doesNotMatch(output.textContent, /预计净收/)
  t.mock.timers.tick(90000)
  assert.match(output.textContent, /官方门槛报价已过期.*试算报价已过期/)
  assert.doesNotMatch(output.textContent, /达到当前门槛/)
  assert.equal(calls.length, 1)
})

test('a slow request does not consume the lifetime of quotes checked at the end of the request', async (t) => {
  const response = Promise.withResolvers()
  const { form, output, calls } = environment(t, response.promise)
  t.mock.method(performance, 'now', () => Date.now() - now)
  await run(form)
  t.mock.timers.tick(3000)
  const checkedAt = now + 3000
  response.resolve({
    ...quote, checkedAt,
    live: { ...live, quotedAt: checkedAt - 119000 },
    preview: { ...preview, quotedAt: checkedAt, expiresAt: checkedAt + 2000 },
  })
  await setImmediate()
  assert.match(output.textContent, /达到当前门槛.*预计净收/)
  t.mock.timers.tick(1000)
  assert.match(output.textContent, /官方门槛报价已过期.*预计净收/)
  t.mock.timers.tick(999)
  assert.match(output.textContent, /预计净收/)
  t.mock.timers.tick(1)
  assert.match(output.textContent, /官方门槛报价已过期.*试算报价已过期/)
  assert.doesNotMatch(output.textContent, /达到当前门槛|预计净收/)
  assert.equal(calls.length, 1)
})

test('server time keeps fresh quotes visible on a fast clock and rejects expired quotes on a slow clock', async (t) => {
  const checkedAt = now - 3600000
  const { form, output } = environment(t, {
    ...quote, checkedAt,
    live: { ...live, quotedAt: checkedAt },
    preview: { ...preview, quotedAt: checkedAt, expiresAt: checkedAt + 30000 },
  }, { ...quote, checkedAt: now + 120000 })
  await run(form)
  assert.match(output.textContent, /达到当前门槛.*预计净收/)
  await run(form)
  assert.match(output.textContent, /官方门槛报价已过期.*试算报价已过期/)
  assert.doesNotMatch(output.textContent, /达到当前门槛|试算手续费|预计净收/)
})

test('a BSC fee keeps all 18 decimal places and an otherwise valid quote cannot exceed a personal limit', async (t) => {
  const exact = {
    ...preview, cost: '0.000700000000000001', totalFee: '0.001000000000000001',
    estimatedNet: '0.098999999999999999',
  }
  const response = { ...quote, preview: exact }
  const { form, input, output } = environment(t, response, response)
  await run(form)
  assert.match(output.textContent, /0\.001000000000000001 USDT.*0\.098999999999999999 USDT/)
  input('maxFee').input('0.001')
  await run(form)
  assert.match(output.textContent, /暂时无法核对试算报价/)
  assert.doesNotMatch(output.textContent, /预计净收|满足本次试算条件/)
})

test('mismatches, stale amounts, bad fee arithmetic and provider errors leave no misleading result', async (t) => {
  const { form, output, error } = environment(t,
    { ...quote, market: base },
    { ...quote, amount: '0.2' },
    { ...quote, preview: { ...preview, totalFee: '0.003' } },
    Response.json({ error: 'estimate_unavailable', info: 'private' }, { status: 503 }),
    Response.json({ error: 'rate_limited' }, { status: 429 }))
  for (let n = 0; n < 2; n++) {
    await run(form)
    assert.match(error.textContent, /未能核对网络、币种或订单金额/)
    assert.equal(output.textContent, '')
  }
  await run(form)
  assert.match(output.textContent, /达到当前门槛.*暂时无法核对试算报价/)
  assert.doesNotMatch(output.textContent, /预计净收/)
  await run(form)
  assert.equal(output.textContent, '')
  assert.match(error.textContent, /暂时无法获取归集试算/)
  assert.ok(!error.textContent.includes('private'))
  await run(form)
  assert.match(error.textContent, /操作频繁/)
})
