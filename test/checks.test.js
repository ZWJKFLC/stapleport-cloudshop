import assert from 'node:assert/strict'
import test from 'node:test'
import { one } from '../src/basic.js'
import { error, merchant, store, treasury } from './shop-fixture.js'
import { database } from './database.js'
import { scheduleTable } from '../migrations/0001.js'

const health = 'https://api.stapleport.com/api/health'
const rpc = 'https://bsc-dataseed.bnbchain.org/'
const delegated = 'https://nodes.vendor.org/read-only'

async function checked(t, mode = 'hosted', db) {
  const requests = []
  let reply = { status: 'ok', chains: [56] }
  const s = await store(t, {
    db,
    env: { SHOP_RPC_URL: delegated },
    options: {
      payment: {
        fetch: async (url, init) => {
          requests.push({ url, method: init.method, body: init.body })
          if (url === health) return Response.json(reply)
          throw new Error('do not expose node details')
        },
      },
    },
  })
  const testRun = () => s.admin('checks', {})
  return {
    s,
    requests,
    testRun,
    setup: () => s.open(merchant({ paymentMode: mode })),
    service(data) {
      reply = data
    },
  }
}

test('only a logged-in merchant can check a previously configured shop', async (t) => {
  const { s, requests, testRun } = await checked(t)
  const path = '/api/admin/checks'
  await error(s.request(path, {}), 401, 'unauthorized')
  await s.login()
  await error(s.request(path, {}, 'admin'), 409, 'shop_required')
  await s.admin('shop', merchant())
  await error(s.request(path, undefined, 'admin'), 404, 'not_found')
  await error(s.request(path, {}, 'admin', { origin: 'https://elsewhere.example' }), 403, 'forbidden')
  assert.deepEqual(requests, [])
  const report = await testRun()
  assert.deepEqual(report, {
    ok: true,
    mode: 'hosted',
    treasury,
    service: 'ok',
    chain: { ok: false },
    lastRunAt: null,
    checkedAt: s.sim.clock(),
    schedule: 'missing',
  })
  assert.equal(requests.length, 2)
  assert.deepEqual(
    requests.find((req) => req.url === health),
    { url: health, method: 'GET', body: undefined },
  )
  const chain = requests.find((req) => req.url === rpc)
  assert.deepEqual(
    JSON.parse(chain.body).map((r) => r.method),
    ['eth_chainId', 'eth_getBlockByNumber'],
  )
  assert.equal((await s.dash()).orders.length, 0)
  assert.equal(s.sim.records.size, 0)
})

test('health requires BSC support and never echoes third-party data', async (t) => {
  const { setup, service, testRun } = await checked(t)
  await setup()
  for (const body of [
    { status: 'ok', chains: [1] },
    { status: 'ok', chains: '56' },
    { status: 'failed', chains: [56] },
    null,
  ]) {
    service(body)
    const report = await testRun()
    assert.equal(report.service, 'failed')
    assert.deepEqual(report.chain, { ok: false })
  }
})

for (const mode of ['direct', 'delegated']) {
  test(mode + ' checks use only the saved RPC, with no hosted registration or service check', async (t) => {
    const { s, requests, setup } = await checked(t, mode)
    await setup()
    const report = await s.admin('checks', {
      rpcUrl: 'https://ignored.example/',
      mode: 'hosted',
      treasury: 'ignored',
    })
    assert.equal(report.service, 'unused')
    assert.equal(report.mode, mode)
    assert.equal(report.treasury, treasury)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, mode === 'direct' ? rpc : delegated)
    assert.equal((await s.dash()).orders.length, 0)
    assert.ok(!JSON.stringify(report).includes('vendor.org'))
  })
}

test('only completed scheduled invocations record activity, at most once every five minutes', async (t) => {
  const { s, setup, testRun } = await checked(t, 'direct')
  await setup()
  const start = s.sim.clock()
  assert.equal((await testRun()).schedule, 'missing')
  assert.equal(await s.tick(), false)
  const a = await testRun()
  assert.equal(a.lastRunAt, start)
  assert.equal(a.schedule, 'recent')
  s.sim.step(299999)
  await s.tick()
  assert.equal((await testRun()).lastRunAt, start)
  s.sim.step(1)
  await s.tick()
  const b = await testRun()
  assert.equal(b.lastRunAt, start + 300000)
  s.sim.step(600000)
  assert.equal((await testRun()).schedule, 'recent')
  s.sim.step(1)
  assert.equal((await testRun()).schedule, 'stale')
  await s.tick()
  assert.equal((await testRun()).schedule, 'recent')
  assert.equal((await one(s.env.DB, 'SELECT count(*) n FROM schedule_run')).n, 1)
})

test('the first scheduled run also supports a v1 shop created before scheduled checks', async (t) => {
  const db = database()
  t.after(() => db.close())
  let initial = true
  const connection = {
    prepare: (statement) => db.prepare(initial && statement === scheduleTable ? 'SELECT 1' : statement),
    batch: (statements) => db.batch(statements),
  }
  const { s, setup, testRun } = await checked(t, 'direct', connection)
  await setup()
  initial = false
  assert.equal((await testRun()).schedule, 'missing')
  await s.tick()
  assert.equal((await testRun()).schedule, 'recent')
  assert.equal((await s.dash()).shop.treasury, treasury)
})
