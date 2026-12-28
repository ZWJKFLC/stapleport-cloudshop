import assert from 'node:assert/strict'
import test from 'node:test'
import { merchant, error, proof, purchase, store } from './shop-fixture.js'
import { one } from '../src/basic.js'

const sample = (extra = {}) => ({
  sku: 'REF-01',
  price: '5.25',
  name: '设备参考书',
  category: '指南',
  description: '随附示例',
  codes: ['DEMO-ONLY-01'],
  ...extra,
})
const route = '/api/admin/migration'
const prepared = async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const add = (patch) => s.admin('migration', sample(patch))
  const send = (patch) => s.request(route, sample(patch), 'admin')
  return { s, add, send }
}

test('spreadsheet upload never publishes new products or exposes the private source SKU', async (t) => {
  const { s, add } = await prepared(t)
  const first = await add()
  assert.equal(first.added, 1)
  assert.equal(first.created, true)
  assert.deepEqual((await s.data('/api/shop')).products, [])
  assert.equal((await s.request('/p/' + first.id)).status, 404)
  assert.deepEqual(await add(), { ok: true, id: first.id, added: 0, created: false })
  const row = (await s.dash()).products[0]
  assert.deepEqual([row.source, row.stock, row.active, row.migrationSku], ['local', 1, false, 'REF-01'])
  await s.admin('product', { ...sample({ codes: [] }), id: first.id, active: true })
  const fresh = await add({ codes: ['DEMO-ONLY-02', 'DEMO-ONLY-01'] })
  assert.deepEqual(fresh, { ok: true, id: first.id, added: 1, created: false })
  const storefront = await s.data('/api/shop')
  assert.equal(storefront.products[0].stock, 2)
  assert.doesNotMatch(JSON.stringify(storefront), /migrationSku|REF-01|DEMO-ONLY/)
  assert.deepEqual((await s.data('/api/shop?summary=1')).products, [])
  await error(s.request('/api/shop?summary=1&sku=1'), 400, 'bad_request')
  const token = proof()
  const order = await s.order(token, purchase(first.id))
  s.sim.fund(order.address)
  s.sim.step()
  assert.deepEqual((await s.refresh(token)).codes, ['DEMO-ONLY-01'])
  assert.equal((await add()).added, 0)
  assert.equal((await s.dash()).products[0].stock, 1)
  const mirror = await add({ sku: 'ref-01' })
  assert.equal(mirror.created, true)
  assert.equal(mirror.added, 0)
  assert.notEqual(first.id, mirror.id)
})

test('the import endpoint requires a session, exact headings and one valid batch', async (t) => {
  const { s, send } = await prepared(t)
  await error(s.request(route, sample()), 401, 'unauthorized')
  for (const patch of [
    { sku: 'x/x' },
    { sku: 'z'.repeat(49) },
    { name: '' },
    { category: undefined },
    { description: null },
    { active: true },
    { price: '0.099999' },
    { codes: [] },
    { codes: 'demo' },
    { codes: ['test', 'abc\nx'] },
    { codes: Array(26).fill('sample') },
  ]) {
    await error(send(patch), 400, 'bad_request')
  }
  assert.deepEqual((await s.dash()).products, [])
})

test('retries with the same SKU cannot overwrite previous product details or revive used stock', async (t) => {
  const { s, send, add } = await prepared(t)
  const attempts = await Promise.all([send(), send()])
  assert.ok(attempts.every((r) => r.status === 200 || r.status === 409))
  assert.ok(attempts.some((r) => r.status === 200))
  for (const patch of [{ price: '4' }, { name: '改名' }, { category: '其它' }, { description: '更新' }]) {
    await error(send({ ...patch, codes: ['EXAMPLE-2'] }), 409, 'conflict')
  }
  const retry = await add({ price: '5.250000', codes: ['EXAMPLE-2'] })
  assert.deepEqual([retry.created, retry.added], [false, 1])
  const rows = (await s.dash()).products
  assert.equal(rows.length, 1)
  assert.equal(rows[0].stock, 2)
})

test('a product edit between preview and commit prevents the whole batch from entering stock', async (t) => {
  const { s, send, add } = await prepared(t)
  const { id } = await add()
  const db = s.env.DB
  const batch = db.batch.bind(db)
  db.batch = async (statements) => {
    db.batch = batch
    await s.admin('product', { ...sample({ codes: [], name: '新名称' }), id, active: false })
    return batch(statements)
  }
  await error(send({ codes: ['EXAMPLE-2', 'EXAMPLE-3'] }), 409, 'conflict')
  assert.equal((await one(db, 'SELECT stock FROM products WHERE id=?', id)).stock, 1)
})
