import test from 'node:test'
import assert from 'node:assert/strict'
import { tables } from '../migrations/0001.js'
import { referralSchema } from '../migrations/referrals.js'
import { id, run, sql } from '../src/basic.js'
import { referralOrders, referrals } from '../src/referrals.js'
import { basketCase } from './basket-fixture.js'
import { database } from './database.js'
import { base, bscTether, enable } from './multichain-fixture.js'
import { error, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'

const input = { name: 'Editorial', active: true, percent: '2.75' }
const stats = async (s) => (await s.admin('referrals')).sources
const csvPath = (ref) => '/api/admin/referrals/' + ref + '/orders.csv'
async function setup(t, extra) {
  const s = await store(t)
  const { id: product } = await s.open(merchant({ firstProduct: local({
    codes: ['ONE-SECRET', 'TWO-SECRET', 'THREE-SECRET', 'FOUR-SECRET'], ...extra,
  }) }))
  const { id: referral } = await s.admin('referrals', input)
  return { s, product, referral }
}
async function pay(s, order, buyer) {
  s.sim.fund(order.address)
  s.sim.step()
  return s.refresh(buyer)
}

test('merchant-only sources enforce percentages, names, version checks and the lifetime limit', async (t) => {
  const { s, referral } = await setup(t)
  const path = '/api/admin/referrals'
  await error(s.request(path), 401, 'unauthorized')
  await error(s.request(csvPath(referral)), 401, 'unauthorized')
  await error(s.request(path + '?x=1', undefined, 'admin'), 400, 'bad_request')
  const post = (data) => s.request(path, { ...input, ...data }, 'admin')
  for (const bad of [
    { active: 1 }, { percent: 0 }, { percent: '-1' }, { percent: '100' }, { percent: '1.000' },
    { name: '' }, { name: 'x\ny' }, { name: 'a'.repeat(49) }, { version: 1 }, { id: referral },
    { id: referral, version: 1.5 }, { id: 'other', version: 1 },
  ]) await error(post(bad), 400, 'bad_request')
  await error(post({ name: ' editorial ' }), 409, 'conflict')
  const change = { id: referral, version: 1, percent: '99.99' }
  const updates = await Promise.all([post(change), post(change)])
  assert.deepEqual(updates.map((r) => r.status).sort(), [200, 409])
  assert.equal((await stats(s))[0].percent, '99.99')
  for (let n = 1; n < 100; n++)
    await s.admin('referrals', { ...input, name: 'draft' + n, percent: '0.00', active: false })
  await error(post({ name: 'overflow' }), 409, 'shop_limit')
  assert.equal((await stats(s)).length, 100)
})

test('referral CSV distinguishes retail denomination after market migration without changing legacy rows', async (t) => {
  const { s, product, referral } = await setup(t)
  await s.order(proof(), purchase(product, { referral }))
  const csv = async () => (await s.request(csvPath(referral), undefined, 'admin')).text()
  const original = await csv()
  assert.match(original, /状态,应付 \(USDT\),下单佣金比例/)
  await enable(s, [bscTether, base])
  const migrated = original.replace('应付 (USDT)', '应付标价 (USDT)')
  assert.equal(await csv(), migrated)
  await enable(s, [bscTether])
  assert.equal(await csv(), migrated)
})

test('a paid basket counts once at the original rate after discounts, even when paused and retried', async (t) => {
  const { s, product, referral } = await setup(t)
  const body = { ...await basketCase(s, product), referral }
  const buyer = proof()
  const [pending, copy] = await Promise.all([s.order(buyer, body), s.order(buyer, body)])
  assert.equal(pending.id, copy.id)
  assert.equal((await s.order(buyer, { ...body, referral: id('r_') })).id, pending.id)
  const [initial] = await stats(s)
  const totals = (r) => [r.orders, r.delivered, r.amount, r.estimate]
  assert.deepEqual(totals(initial), [1, 0, '0', '0'])
  await s.admin('referrals', { ...input, id: referral, version: 1, active: false, percent: '6' })
  const delivered = await pay(s, pending, buyer)
  assert.equal(delivered.state, 'delivered')
  assert.equal(delivered.amount, '9.900002')
  await s.refresh(buyer)
  const [report] = await stats(s)
  assert.deepEqual(totals(report), [1, 1, '9.900002', '0.27225'])
  assert.equal(report.percent, '6')
  const publicData = JSON.stringify([pending, delivered, await s.data('/api/shop'), await s.lookup(buyer)])
  for (const value of [input.name, referral, 'estimate', 'referral']) assert(!publicData.includes(value))
  const csv = await s.request(csvPath(referral), undefined, 'admin')
  assert.equal(csv.headers.get('x-report-rows'), '1')
  assert.equal(csv.headers.get('cache-control'), 'private, no-store')
  const output = await csv.text()
  assert(output.includes('"' + pending.id + '"'))
  assert(output.includes('"已交付","9.900002","2.75","0.27225"'))
  for (const value of [referral, pending.address, buyer, 'ALL10', 'SECRET', 'GUIDE', input.name]) {
    assert(!output.includes(value))
  }
  const other = proof()
  const untracked = purchase(product, { referral })
  const later = await s.order(other, untracked)
  await s.admin('referrals', { ...input, id: referral, version: 2 })
  assert.equal((await s.order(other, untracked)).id, later.id)
  await pay(s, later, other)
  assert.deepEqual(totals((await stats(s))[0]), totals(report))
})

test('invalid, unknown or missing referrals never prevent purchase or claim attribution on retry', async (t) => {
  const { s, product, referral } = await setup(t)
  for (const value of [{}, id('r_'), referral + 'x', undefined]) {
    const buyer = proof()
    const order = await s.order(buyer, purchase(product, { referral: value }))
    assert.equal((await s.order(buyer, purchase(product, { referral }))).id, order.id)
    assert.equal((await pay(s, order, buyer)).state, 'delivered')
  }
  assert.equal((await stats(s))[0].orders, 0)
  await error(s.request('/api/orders', purchase(product, { referral }), proof()), 409, 'out_of_stock')
  assert.equal((await stats(s))[0].orders, 0)
})

test('only delivery credits manual orders, while paid, expired and overpaid orders report zero', async (t) => {
  const { s, product, referral } = await setup(t, { codes: [], fulfillment: 'manual', prompt: '选择格式' })
  const body = purchase(product, { referral, answer: 'Private request' })
  const first = await s.order(proof(), body)
  s.sim.step(first.expiresAt - s.sim.clock() + 1)
  await s.admin('orders/' + first.id + '/refresh', {})
  const excess = proof()
  const second = await s.order(excess, body)
  s.sim.fund(second.address, { received: '5250000000000000001' })
  s.sim.step()
  assert.equal((await s.refresh(excess)).state, 'review')
  const buyer = proof()
  const third = await s.order(buyer, body)
  assert.equal((await pay(s, third, buyer)).state, 'paid')
  assert.equal((await stats(s))[0].estimate, '0')
  await s.admin('orders/' + third.id + '/deliver', { key: s.key, content: 'Private result' })
  const [r] = await stats(s)
  assert.deepEqual([r.orders, r.delivered, r.amount, r.estimate], [3, 1, '5.25', '0.144375'])
  const csv = await (await s.request(csvPath(referral), undefined, 'admin')).text()
  assert(!csv.includes('Private'))
  assert(csv.includes('"已过期","5.25","2.75","0"') && csv.includes('"待复核","5.25","2.75","0"'))
})

test('referral CSV uses a strict descending cursor that tolerates new orders while downloading', async (t) => {
  const db = database()
  t.after(() => db.close())
  const ctx = { db }
  await db.batch([...tables, ...referralSchema].map((q) => sql(db, q)))
  const { id: source } = await referrals(ctx, input)
  const add = async (i) => {
    const key = 'o_' + i
    await run(db, `INSERT INTO orders(id,proof,name,amount,price,qty,origin,payment_mode,channel,treasury,created,expires,updated)
      VALUES(?,?,'private',5250000,5250000,1,'local','direct',?,?,1,2,1)`, key, key, key, treasury)
    await run(db, 'INSERT INTO referral_orders(order_id,source,bps) VALUES(?,?,0)', key, source)
  }
  for (let i = 1; i <= 503; i++) await add(i)
  const get = (q) => referralOrders(ctx, source, new URLSearchParams(q))
  const first = await get('')
  assert.equal(first.headers.get('x-report-next'), '4')
  assert.equal(first.headers.get('x-report-rows'), '500')
  const page = await first.text()
  assert(page.includes('"o_503"') && page.includes('"o_4"') && !page.includes('"o_3"'))
  await add(504)
  const last = await get('cursor=4')
  assert(!last.headers.has('x-report-next'))
  assert.equal(last.headers.get('x-report-rows'), '3')
  assert.deepEqual((await last.text()).match(/o_\d+/g), ['o_3', 'o_2', 'o_1'])
  for (const q of ['cursor=1&cursor=2', 'cursor=', 'cursor=1e2', 'cursor=0', 'cursor=9007199254740992', 'other=1'])
    await assert.rejects(get(q), { code: 'bad_request' })
  await assert.rejects(referralOrders(ctx, id('r_'), new URLSearchParams()), { code: 'not_found' })
})
