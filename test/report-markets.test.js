import assert from 'node:assert/strict'
import test from 'node:test'
import { reports, reportParams } from '../public/admin/reports.js'
import { ordersFile } from '../public/admin/reports-csv.js'
import { requestReport } from '../public/admin/reports-query.js'
import { ordersCsv, salesReport } from '../src/reports.js'
import { Element } from './basket-browser-fixture.js'
import { markets } from './market-fixture.js'
import { base, bscTether, enable, marketId, supplierShop } from './multichain-fixture.js'
import { error, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'

const filters = (asset) => new URLSearchParams({ market: marketId(asset) })
const coupon = 'REPORT'
const baseKey = marketId(base)
const bscKey = marketId(bscTether)
const eth = markets.find((m) => m.chainId === 1 && m.symbol === 'USDC')
const bsc = markets.find((m) => m.chainId === 56 && m.symbol === 'USDC')
const arb = markets.find((m) => m.chainId === 42161 && m.symbol === 'USDT')

test('legacy reports keep their contract and migrated retail orders join BSC USDT', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const token = proof()
  const order = await s.order(token, purchase(id))
  s.sim.fund(order.address)
  s.sim.step()
  assert.equal((await s.refresh(token)).state, 'delivered')
  const before = await s.admin('reports')
  assert.equal(before.totals.received, '5.25')
  assert(!('markets' in before))
  assert(!('market' in before.orders[0]))
  assert(!('market' in before.filters))
  const csv = await s.request('/api/admin/reports/orders.csv', undefined, 'admin')
  assert.match(await csv.text(), /应付 \(USDT\),实付 \(USDT\),成交额 \(USDT\)/)
  for (const suffix of ['', '/orders.csv']) {
    const path = '/api/admin/reports' + suffix + '?' + filters(bscTether)
    await error(s.request(path, undefined, 'admin'), 400, 'bad_request')
  }

  await enable(s, [bscTether, base])
  const stale = { db: s.env.DB, clock: s.sim.clock, marketSchema: false }
  for (const get of [salesReport, ordersCsv]) {
    await assert.rejects(get(stale), { status: 409, code: 'market_changed' })
  }
  const report = await s.admin('reports?' + filters(bscTether))
  assert.deepEqual(report.totals, before.totals)
  assert.equal(report.orders[0].market.id, bscKey)
  assert.equal(report.orders[0].unswept, '5.25')
  assert.deepEqual(report.markets, [{
    market: report.orders[0].market, orders: 1, verified: 1, sales: '5.25',
    received: '5.25', swept: '0', unswept: '5.25', net: null, netOrders: 0,
  }])
  const file = await s.request('/api/admin/reports/orders.csv?' + filters(bscTether), undefined, 'admin')
  assert.equal(file.headers.get('x-report-market'), bscKey)
  assert.match(await file.text(), /"5.25","BSC","56","USDT","0x[a-f0-9]{40}","18","5.25"/)
  const empty = await s.admin('reports?' + filters(base))
  assert.equal(empty.totals.orders, 0)
  assert.deepEqual(empty.markets, [])
})

async function mixed(t) {
  const { s, net } = await supplierShop(t, 'hosted')
  const codes = Array.from({ length: 10 }, (_, index) => 'private-code-' + index)
  const { id } = await s.admin('product', local({ codes }))
  await s.admin('coupon', { code: coupon, discount: '0.25', limit: 10 })
  let start = 0
  async function sale(asset, state) {
    net.at(start)
    const token = proof()
    const order = await s.order(token, purchase(id, { coupon, expectedAmount: '5', marketId: marketId(asset) }))
    const due = 5n * 10n ** BigInt(asset.decimals)
    net.fund(asset, order.address, start + 19, state === 'partial' ? due - 1n : due)
    if (state === 'full') net.sweep(asset, order.address, start + 22)
    if (state === 'split') net.sweep(asset, order.address, start + 22, 1n)
    net.at(start + 1150)
    const paid = await s.refresh(token)
    assert.equal(paid.state, state === 'partial' ? 'partial' : 'delivered')
    start += 1200
  }
  await sale(bscTether, 'full')
  await sale(base, 'full')
  await sale(eth, 'split')
  await sale(arb, 'waiting')
  await sale(bsc, 'partial')
  await enable(s, [bscTether])
  return { s, id }
}

test('receipts, coupon earnings and sweep evidence stay separate by token and network after disabling', async (t) => {
  const { s, id } = await mixed(t)
  const report = await s.admin('reports')
  assert.equal(report.filters.market, null)
  assert.deepEqual(report.orders.map((row) => row.market.id), [bsc, arb, eth, base, bscTether].map(marketId))
  const { totals, coupons } = report
  assert.equal(totals.sales, '20')
  assert.equal(totals.discount, '1')
  assert.equal(totals.netOrders, 2)
  for (const key of ['received', 'swept', 'net']) assert.equal(totals[key], null)
  const rows = Object.fromEntries(report.markets.map(({ market, ...item }) => [market.id, item]))
  assert.deepEqual(rows[bscKey], {
    orders: 1, verified: 1, sales: '5', received: '5', swept: '5', unswept: '0',
    net: '4.999999999999999998', netOrders: 1,
  })
  assert.deepEqual(rows[baseKey], { ...rows[bscKey], net: '4.999998' })
  assert.deepEqual(rows[marketId(eth)], {
    orders: 1, verified: 1, sales: '5', received: '5', swept: '0.000001', unswept: '4.999999',
    net: null, netOrders: 0,
  })
  assert.deepEqual(rows[marketId(bsc)], {
    orders: 1, verified: 0, sales: '0', received: '4.999999999999999999', swept: '0', unswept: '0',
    net: null, netOrders: 0,
  })
  assert.equal(report.orders[0].unswept, null)
  assert.equal(coupons[0].unconfirmed, 1)
  assert.equal(coupons[0].received, null)
  assert.equal(coupons[0].sales, '20')
  const paid = Object.fromEntries(coupons[0].markets.map((row) => [row.market.id, row.received]))
  assert.deepEqual(paid, { [bscKey]: '5', [baseKey]: '5', [marketId(eth)]: '5', [marketId(arb)]: '5' })
  const params = new URLSearchParams({ product: id, status: 'verified', market: baseKey })
  const headers = { 'X-Report-Coupon': coupon }
  const filtered = await s.data('/api/admin/reports?' + params, undefined, 'admin', headers)
  assert.equal(filtered.filters.market, baseKey)
  assert.equal(filtered.totals.orders, 1)
  assert.equal(filtered.totals.received, null)
  assert.equal(filtered.markets[0].net, '4.999998')
  assert.equal(filtered.coupons[0].markets[0].market.id, baseKey)
  const csv = await s.request('/api/admin/reports/orders.csv?' + params, undefined, 'admin', headers)
  assert.equal(csv.headers.get('x-report-market'), baseKey)
  assert.equal(csv.headers.get('x-report-rows'), '1')
  assert.equal(csv.headers.get('x-report-scope'), 'coupon')
  const text = await csv.text()
  assert.match(text, /应付标价 \(USDT\),收款网络,链 ID,收款币种,代币合约,代币精度,实付 \(收款币\)/)
  assert(text.includes('"Base","8453","USDC","' + base.token + '","6","5","5","已归集","5","0","4.999998"'))
  assert(!text.includes(treasury))
  assert.doesNotMatch(text, /private-code|wc_|Ethereum|BSC|实付 \(USDT\)/)
})

test('report UI labels networks, retains disabled assets and refuses mismatched report and CSV scopes', async (t) => {
  const { s } = await mixed(t)
  const data = await s.dash()
  globalThis.Node = Element
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
  }
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
  })
  let stale = false
  t.mock.method(globalThis, 'fetch', (url, init) =>
    s.request(stale ? url.split('?')[0] : url, undefined, 'admin', init.headers))
  const view = await reports({ data, params: new URLSearchParams() })
  const groups = view.nodes.filter((node) => node.attrs['data-market'])
  assert.equal(groups.length, 5)
  assert.match(groups.find((n) => n.attrs['data-market'] === baseKey).textContent, /4.999998 USDC/)
  assert.match(groups.find((n) => n.attrs['data-market'] === marketId(arb)).textContent, /Arbitrum One · USD₮0/)
  assert.match(groups.find((n) => n.attrs['data-market'] === bscKey).querySelector('.margin-long').textContent,
    /4.999999999999999998 USDT/)
  const options = view.querySelectorAll('option').map((node) => node.value)
  for (const asset of markets) assert(options.includes(marketId(asset)))
  assert.match(view.querySelector('.report-coupon').textContent, /Base · USDC/)
  const params = filters(base)
  const scoped = await reports({ data, params })
  assert.equal(scoped.querySelectorAll('.report-order').length, 1)
  assert.match(scoped.querySelector('.report-order').textContent, /钱包净额 \(USDC\)4.999998/)
  const file = await ordersFile(params, 1, undefined, coupon)
  assert((await file.text()).includes(base.token))
  stale = true
  await assert.rejects(requestReport(params), { code: 'conflict' })
  await assert.rejects(requestReport(params, coupon), { code: 'conflict' })
  await assert.rejects(ordersFile(params, 5), { code: 'conflict' })
})

test('report market filters reject ambiguous or unregistered network and token pairs', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  await enable(s, [bscTether, base])
  const unknown = 'market=56/' + base.token
  for (const query of ['market=', 'market=USDC', 'market=' + baseKey.toUpperCase(), filters(base) + '&' + filters(base), unknown]) {
    if (query !== unknown) assert.throws(() => reportParams(new URLSearchParams(query)), { code: 'bad_request' })
    for (const suffix of ['', '/orders.csv']) {
      await error(s.request('/api/admin/reports' + suffix + '?' + query, undefined, 'admin'), 400, 'bad_request')
    }
  }
})
