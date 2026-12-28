import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { checkReport, checksPanel } from '../public/admin/checks.js'
import { marketCatalog } from '../src/markets.js'
import { Element } from './basket-browser-fixture.js'

const bsc = marketCatalog[0]
const arb = marketCatalog.find((item) => item.chainId === 42161 && item.symbol === 'USDT')
const base = marketCatalog.find((item) => item.chainId === 8453)
const shop = { paymentMode: 'hosted', treasury: '0x' + '1'.repeat(40) }
const report = {
  ok: true, mode: 'hosted', treasury: shop.treasury, service: 'ok',
  checkedAt: 1800000000000, lastRunAt: 1799999700000, schedule: 'recent',
  chain: { ok: true, block: 300, time: 1799999999000 },
}

class Control extends Element {
  isConnected = true
  get tagName() {
    return this.tag.toUpperCase()
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  classList = { add() {}, remove() {} }
  scrollIntoView() {}
  querySelector(selector) {
    if (selector === '[role=alert]') return this.nodes.find((item) => item.attrs.role === 'alert')
    if (selector === '[type=submit]') return this.nodes.find((item) => item.attrs.type === 'submit')
    return super.querySelector(selector)
  }
}

function environment(t, ...responses) {
  const calls = []
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ Node: Control, document })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, options.method, JSON.parse(options.body)])
    const response = await responses.shift()
    return response instanceof Response ? response : Response.json(response)
  })
  return calls
}

test('legacy checks keep their empty POST body and single BSC status', async (t) => {
  const calls = environment(t, report)
  const panel = checksPanel(shop)
  assert.equal(panel.querySelector('button').textContent, '检查运行状态')
  panel.field('checks').submit()
  await setImmediate()
  assert.deepEqual(calls, [['/api/admin/checks', 'POST', {}]])
  assert.match(panel.textContent, /各项检查正常.*BSC 56 · USDT.*正常 · BSC 已启用/)
})

test('each enabled payment option checks only that market, with no parallel or automatic probes', async (t) => {
  const delayed = Promise.withResolvers()
  const calls = environment(t, delayed.promise, { ...report, market: arb })
  const panel = checksPanel({ ...shop, markets: [bsc, base, arb] })
  const buttons = panel.querySelectorAll('button')
  assert.deepEqual(buttons.map((item) => item.textContent),
    ['检查 BSC · USDT', '检查 Base · USDC', '检查 Arbitrum One · USD₮0'])
  const output = panel.nodes.find((item) => item.attrs.role === 'status')
  assert.deepEqual(calls, [])
  const first = buttons[1].events.click()
  await buttons[0].events.click()
  assert.equal(calls.length, 1)
  assert.match(output.textContent, /正在检查 Base · USDC/)
  delayed.resolve({ ...report, market: base })
  await first
  assert.match(output.textContent, /Base · USDC 检查正常.*Base 8453 · USDC.*正常 · Base 已启用/)
  assert(output.textContent.includes(base.token))
  assert.doesNotMatch(output.textContent, /BSC|USDT/)
  await buttons[2].events.click()
  assert.deepEqual(calls, [base, arb].map((market) => ['/api/admin/checks', 'POST', { marketId: market.id }]))
  assert.match(output.textContent, /Arbitrum One · USD₮0 检查正常.*Arbitrum One 42161 · USD₮0/)
  assert(output.textContent.includes(arb.token))
  assert(!output.textContent.includes(base.token))
  assert.doesNotMatch(output.textContent, /BSC|USDT|Base/)
})

test('a missing, unexpected or mismatched market cannot produce a successful report', async (t) => {
  const calls = environment(t, { ...report, market: base }, { ...report, market: arb })
  const current = { ...shop, markets: [base, arb] }
  const panel = checksPanel(current)
  const button = panel.querySelector('button')
  await button.events.click()
  assert.match(panel.textContent, /检查正常/)
  await button.events.click()
  assert.equal(calls.length, 2)
  assert.doesNotMatch(panel.textContent, /检查正常/)
  assert.match(panel.textContent, /暂时无法读取数据/)
  for (const key of ['id', 'chainId', 'token', 'decimals', 'symbol', 'network']) {
    const broken = { ...base, [key]: undefined }
    assert.throws(() => checkReport({ ...report, market: broken }, current, false, base), { code: 'unavailable' })
  }
  assert.throws(() => checkReport(report, current, false, base), { code: 'unavailable' })
  assert.throws(() => checkReport({ ...report, market: arb }, shop), { code: 'unavailable' })
  assert(!checksPanel({ ...shop, markets: [{ ...base, token: bsc.token }] }).field('checks'))
})

test('hosted and delegated failures refer only to the checked network and token', async (t) => {
  const failed = { ...report, market: arb, chain: { ok: false }, service: 'failed' }
  const calls = environment(t, failed, {
    ...failed, mode: 'delegated', service: 'unused', lastRunAt: null, schedule: 'missing',
  })
  const current = { ...shop, markets: [arb] }
  const panel = checksPanel(current)
  await panel.querySelector('button').events.click()
  assert.match(panel.textContent, /无法核对 Arbitrum One 最终区块、USD₮0.*官方收款服务.*Arbitrum One/)
  assert.doesNotMatch(panel.textContent, /BSC|USDT/)
  const quick = checksPanel({ ...current, paymentMode: 'delegated' }, true)
  await quick.querySelector('button').events.click()
  assert.equal(calls.length, 2)
  assert.match(quick.textContent, /独立 RPC.*Arbitrum One.*再检查该网络.*ShopStore.*本方案无需使用/)
  assert.doesNotMatch(quick.textContent, /BSC|USDT|D1/)
})
