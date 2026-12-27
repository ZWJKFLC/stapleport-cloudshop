import test from 'node:test'
import assert from 'node:assert/strict'
import { all } from '../src/basic.js'
import { margins } from '../src/costs.js'
import { basketCase } from './basket-fixture.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'

const snapshot = async (s) => (await s.admin('costs')).items
const edit = ({ id, version, productVersion }, unitCost) => ({ id, version, productVersion, unitCost })
const save = (s, ...items) => s.admin('costs', { items })
const submit = (s, ...items) => s.request('/api/admin/costs', { items }, 'admin')
async function setup(t) {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ codes: ['A', 'B', 'C', 'D'] }) }))
  return { s, id }
}
async function complete(s, order, buyer) {
  s.sim.fund(order.address)
  s.sim.step()
  const result = await s.refresh(buyer)
  assert.equal(result.state, 'delivered')
  return result
}

test('only the owner may change local unit costs, with bounded decimal inputs and all-or-none versions', async (t) => {
  const { s, id } = await setup(t)
  const path = '/api/admin/costs'
  await error(s.request(path), 401, 'unauthorized')
  await error(s.request(path, { items: [] }, proof()), 401, 'unauthorized')
  await error(s.request(path + '?x', undefined, 'admin'), 400, 'bad_request')
  const [a] = await snapshot(s)
  assert.equal(a.unitCost, null)
  assert.equal(a.version, 0)
  const input = edit(a, '0')
  for (const bad of ['0.0000001', '.1', '01', undefined, 0, '-1', '1000000.000001', '1e3', '']) {
    await error(submit(s, edit(a, bad)), 400, 'bad_request')
  }
  for (const items of [[], [input, input], [null], [{ ...input, note: 'no' }], Array(51).fill(input)]) {
    await error(submit(s, ...items), 400, 'bad_request')
  }
  await s.admin('product', local({ fulfillment: 'manual', codes: [], capacity: 2 }))
  const other = (await snapshot(s)).find((p) => p.id !== id)
  const change = edit(other, '1000000')
  assert.deepEqual(await save(s, input), { ok: true, updated: 1 })
  await error(submit(s, change, input), 409, 'conflict')
  const current = await snapshot(s)
  assert.equal(current.find((p) => p.id !== id).unitCost, null)
  const zero = current.find((p) => p.id === id)
  assert.equal(zero.unitCost, '0')
  assert.equal(zero.productVersion, a.productVersion)
  await s.admin('product', local({ id, name: 'Renamed', codes: [] }))
  await error(submit(s, edit(zero, null), change), 409, 'conflict')
  const original = (await snapshot(s)).find((p) => p.id === id)
  assert.deepEqual(await save(s, change, edit(original, null)), { ok: true, updated: 2 })
  const result = await snapshot(s)
  assert.equal(result.find((p) => p.id !== id).unitCost, '1000000')
  assert.equal(result.find((p) => p.id === id).unitCost, null)
  await error(submit(s, edit(a, '4')), 409, 'conflict')
})

test('simultaneous edits only affect future orders, preserving losses, a zero cost and absent history', async (t) => {
  const { s, id } = await setup(t)
  const [a] = await snapshot(s)
  const old = proof()
  await complete(s, await s.order(old, purchase(id)), old)
  const saveCost = () => submit(s, edit(a, '7.123456'))
  const results = await Promise.all([saveCost(), saveCost()])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const buyer = proof()
  const order = await s.order(buyer, purchase(id, { version: a.productVersion }))
  await save(s, edit((await snapshot(s))[0], '0'))
  const unchanged = await s.order(buyer, purchase(id))
  assert.equal(unchanged.id, order.id)
  const delivered = await complete(s, order, buyer)
  const report = await s.admin('reports')
  assert.deepEqual(report.channels, [
    { mode: 'hosted', orders: 2, issued: 2, verified: 2, delivered: 2, sales: '10.5' },
  ])
  assert.deepEqual(report.profit, {
    delivered: 2, covered: 1, missing: 1, foreign: 0, sales: '5.25', cost: '7.123456',
    gross: '-1.873456', commission: '0', afterCommission: '-1.873456',
    products: [{ productId: id, name: a.name, variant: null, quantity: 1, sales: '5.25',
      cost: '7.123456', gross: '-1.873456' }],
  })
  for (const path of ['/api/shop', '/', '/p/' + id, '/llms.txt']) {
    assert.doesNotMatch(await (await s.request(path)).text(), /unitCost|7\.123456/)
  }
  assert.doesNotMatch(JSON.stringify(delivered), /unitCost|7\.123456/)
  const third = proof()
  const free = await s.order(third, purchase(id))
  const before = await s.admin('reports')
  assert.equal(before.profit.covered, 1)
  assert.equal(before.channels[0].orders, 3)
  await complete(s, free, third)
  const after = await s.admin('reports')
  assert.equal(after.profit.covered, 2)
  assert.equal(after.profit.gross, '3.376544')
  assert.equal(after.profit.missing, 1)
})

test('a single missing cart cost excludes the whole sale until the next fully costed checkout', async (t) => {
  const { s, id } = await setup(t)
  const body = await basketCase(s, id)
  const [first] = (await snapshot(s)).filter((p) => p.id === id)
  await save(s, edit(first, '0.9'))
  const buyer = proof()
  await complete(s, await s.order(buyer, body), buyer)
  const other = (await snapshot(s)).find((p) => p.id !== id)
  await save(s, edit(other, '2.7'))
  const report = await s.admin('reports')
  assert.equal(report.profit.covered, 0)
  assert.equal(report.profit.missing, 1)
  assert.deepEqual(report.profit.products, [])
  assert.equal(report.profit.sales, '0')
  assert.equal(report.totals.sales, '9.900002')
})

test('a discounted basket freezes each cost and counts its source commission exactly once', async (t) => {
  const { s, id } = await setup(t)
  const body = await basketCase(s, id)
  const { id: referral } = await s.admin('referrals', { name: 'Shop', active: true, percent: '2.75' })
  await save(s, ...(await snapshot(s)).map((p) => edit(p, p.id === id ? '2.123456' : '3')))
  const buyer = proof()
  const order = await s.order(buyer, { ...body, referral })
  await save(s, ...(await snapshot(s)).map((p) => edit(p, null)))
  await complete(s, order, buyer)
  assert.equal((await all(s.env.DB, 'SELECT 1 FROM order_costs WHERE order_id=?', order.id)).length, 2)
  const { profit, channels } = await s.admin('reports')
  assert.equal(profit.covered, 1)
  assert.equal(profit.sales, '9.900002')
  assert.equal(profit.cost, '7.246912')
  assert.equal(profit.gross, '2.65309')
  assert.equal(profit.commission, '0.27225')
  assert.equal(profit.afterCommission, '2.38084')
  assert.equal(profit.products.length, 2)
  assert.equal(profit.products[0].cost, '4.246912')
  assert.equal(profit.products[1].cost, '3')
  assert.equal(profit.products[1].variant, '年版')
  assert.equal(channels[0].orders, 1)
  assert.deepEqual((await s.admin('reports?product=' + id)).profit, profit)
})

test('supplier quotes retain 18 decimals, foreign currency and unverified payments are excluded', () => {
  const m = margins()
  const row = {
    origin: 'dujiao', state: 'delivered', amount: '1200000', qty: 1, verified: 1, issued: 1,
    product: 'A', name: 'A', currency: 'USDT', cost: '1.200000000000000001', payment_mode: 'delegated',
  }
  m.record(row)
  m.record({ ...row, currency: 'CNY', cost: '9999999999999.20' })
  m.record({ ...row, state: 'creating', issued: 0, verified: null, payment_mode: 'direct' })
  m.record({ ...row, state: 'paid', payment_mode: 'direct' })
  m.record({ ...row, state: 'review', verified: null })
  const { profit, channels } = m.result()
  assert.equal(profit.gross, '-0.000000000000000001')
  assert.equal(profit.sales, '1.2')
  assert.equal(profit.covered, 1)
  assert.equal(profit.foreign, 1)
  assert.equal(profit.delivered, 2)
  assert.deepEqual(channels, [
    { mode: 'delegated', orders: 3, issued: 3, verified: 2, delivered: 2, sales: '2.4' },
    { mode: 'direct', orders: 2, issued: 1, verified: 1, delivered: 0, sales: '1.2' },
  ])
})
