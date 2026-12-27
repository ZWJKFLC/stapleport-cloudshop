import assert from 'node:assert/strict'
import test from 'node:test'
import { tables } from '../migrations/0001.js'
import { inventorySchema } from '../migrations/inventory.js'
import { id, one, run, sql, tag } from '../src/basic.js'
import { packedCode } from '../src/catalog.js'
import { inventoryPath } from '../public/admin/inventory.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'

const route = '/api/admin/inventory'
const list = (s, params = {}) =>
  s.admin('inventory' + (Object.keys(params).length ? '?' + new URLSearchParams(params) : ''))
const search = async (s, code) => (await s.admin('inventory/lookup', { code })).match
const change = (s, action, target) => s.admin('inventory/' + action, target)
const refuse = (s, action, target) => error(s.request(route + '/' + action, target, 'admin'), 409, 'conflict')
const counts = (batch) => [batch.total, batch.free, batch.held, batch.sent, batch.disabled]

async function stocked(t, codes) {
  const s = await store(t)
  const { id: productId } = await s.open(merchant({ firstProduct: local({ codes, wholesale: '1' }) }))
  const batch = (await list(s)).batches[0].id
  const scope = { productId, batch }
  const stock = async () => {
    const item = (await s.dash()).products.find((p) => p.id === productId)
    const publicItem = (await s.data('/api/shop')).products.find((p) => p.id === productId)
    assert.equal(item.stock, publicItem.stock)
    return [item.stock, item.held, item.sold]
  }
  return { s, productId, batch, all: { ...scope, all: true }, item: (seq) => ({ ...scope, seq }), stock }
}

test('only merchants can search exact codes, without returning plaintext, vault data or tags', async (t) => {
  const secret = 'DEMO-ONLY-兑换码-001'
  const { s, productId, batch, all } = await stocked(t, [secret])
  await error(s.request(route), 401, 'unauthorized')
  for (const action of ['disable', 'restore', 'lookup']) {
    await error(s.request(route + '/' + action, all), 401, 'unauthorized')
    const crossSite = s.request(route + '/' + action, all, 'admin', { origin: 'https://elsewhere.example' })
    await error(crossSite, 403, 'forbidden')
  }
  await error(s.request(route + '/lookup', undefined, 'admin'), 404, 'not_found')
  await error(s.request(route + '/lookup?q=x', { code: secret }, 'admin'), 400, 'bad_request')
  const hit = await s.request(route + '/lookup', { code: ' ' + secret + ' ' }, 'admin')
  assert.equal(hit.status, 200)
  assert.match(hit.headers.get('cache-control'), /no-store/)
  const response = await hit.json()
  assert.deepEqual(response.match, {
    productId, name: local().name, batch, seq: 1, state: 'free', createdAt: s.sim.clock(),
  })
  const raw = await one(s.env.DB, 'SELECT fingerprint,sealed FROM codes')
  const output = JSON.stringify([response, await list(s), await list(s, { batch })])
  for (const value of [secret, raw.fingerprint, raw.sealed, 'fingerprint', 'sealed', 'owner'])
    assert(!output.includes(value))
  for (const code of [secret.slice(0, -1), secret.toLowerCase(), 'absent'])
    assert.equal(await search(s, code), null)
  const bad = [
    {}, { code: 'a\nb' }, { code: ' ' }, { code: 1 }, { code: 'x'.repeat(501) }, { code: secret, all: true },
  ]
  for (const data of bad) await error(s.request(route + '/lookup', data, 'admin'), 400, 'bad_request')
  const storefront = JSON.stringify(await s.data('/api/shop'))
  assert.doesNotMatch(storefront, /batch|fingerprint|sealed|disabled|DEMO-ONLY/)
})

test('retries and other products never take over a batch, even after disabling a code', async (t) => {
  const { s, productId, batch, item } = await stocked(t, ['demo-A', 'demo-B', ' demo-A '])
  const add = (codes) => s.admin('stock', { id: productId, codes })
  const first = (await list(s)).batches[0]
  assert.deepEqual(counts(first), [2, 2, 0, 0, 0])
  assert.equal((await add(['demo-A', 'demo-B'])).added, 0)
  assert.deepEqual((await list(s)).batches, [first])
  s.sim.step()
  assert.deepEqual(await change(s, 'disable', item(1)), { ok: true, changed: 1 })
  const results = await Promise.all([add(['demo-A', 'demo-C']), add(['demo-C', 'demo-B'])])
  assert.equal(results.reduce((sum, r) => sum + r.added, 0), 1)
  const other = await s.admin('product', local({ codes: ['demo-A', 'demo-D'] }))
  assert.equal(other.added, 1)
  const migrated = await s.admin('migration', {
    sku: 'old-item', name: '旧站商品', category: '', description: '', price: '2', codes: ['demo-D', 'demo-E'],
  })
  assert.equal(migrated.added, 1)
  assert.equal((await search(s, 'demo-E')).productId, migrated.id)
  assert.equal((await search(s, 'demo-D')).productId, other.id)
  assert.equal((await search(s, 'demo-A')).state, 'disabled')
  const history = (await list(s, { product: productId })).batches
  assert.equal(history.length, 2)
  assert.equal(history[1].id, batch)
  assert.equal(history[1].createdAt, first.createdAt)
  assert.equal(history[0].createdAt, s.sim.clock())
  assert.deepEqual(history.map(counts), [[1, 1, 0, 0, 0], [2, 1, 0, 0, 1]])
  assert.deepEqual((await list(s, { state: 'disabled' })).batches, [history[1]])
  await refuse(s, 'disable', { ...item(2), productId: other.id })
  await refuse(s, 'disable', { ...item(2), batch: history[0].id })
  await refuse(s, 'restore', item(2))
  assert.deepEqual(await change(s, 'restore', item(1)), { ok: true, changed: 1 })
  assert.equal((await search(s, 'demo-A')).state, 'free')
})

test('batch changes skip pending and sold units, preserve fulfilment and keep reserved totals exact', async (t) => {
  const { s, productId, batch, all, item, stock } = await stocked(t, ['A-1', 'A-2', 'A-3', 'A-4', 'A-5'])
  const a = proof()
  const paid = await s.order(a, purchase(productId))
  s.sim.fund(paid.address)
  s.sim.step()
  assert.deepEqual((await s.refresh(a)).codes, ['A-1'])
  const b = proof()
  const pending = await s.order(b, purchase(productId, { quantity: 2 }))
  assert.deepEqual(await change(s, 'disable', all), { ok: true, changed: 2 })
  assert.deepEqual(await stock(), [0, 2, 1])
  assert.deepEqual(counts((await list(s, { batch })).batch), [5, 0, 2, 1, 2])
  assert.equal((await search(s, 'A-1')).orderId, paid.id)
  assert.equal((await search(s, 'A-2')).orderId, pending.id)
  assert.equal((await search(s, 'A-4')).state, 'disabled')
  for (const seq of [1, 2]) {
    await refuse(s, 'disable', item(seq))
    await refuse(s, 'restore', item(seq))
  }
  await error(s.request('/api/orders', purchase(productId), proof()), 409, 'out_of_stock')
  const held = (await list(s, { batch, state: 'held' })).items
  assert.deepEqual(held.map((c) => c.seq), [2, 3])
  for (const query of [
    "UPDATE codes SET owner='blocked_'||seq WHERE seq=2",
    "UPDATE codes SET state='free',owner=NULL WHERE seq=2",
    "UPDATE codes SET state='sent' WHERE seq=2",
    "UPDATE codes SET state='free',owner=NULL WHERE seq=1",
    "UPDATE codes SET state='sent' WHERE seq=4",
    "UPDATE codes SET owner=(SELECT owner FROM codes WHERE seq=2) WHERE seq=4",
  ]) await assert.rejects(run(s.env.DB, query), /invalid_inventory/)
  assert.deepEqual(await stock(), [0, 2, 1])
  s.sim.fund(pending.address)
  s.sim.step()
  assert.deepEqual((await s.refresh(b)).codes, ['A-2', 'A-3'])
  assert.deepEqual(await stock(), [0, 0, 3])
  assert.deepEqual(await change(s, 'restore', all), { ok: true, changed: 2 })
  assert.deepEqual(await stock(), [2, 0, 3])
  assert.deepEqual((await s.lookup(a)).codes, ['A-1'])
  assert.deepEqual((await s.lookup(b)).codes, ['A-2', 'A-3'])
})

test('an interruption on the second code rolls back receipt, both codes, inventory and sales', async (t) => {
  const { s, productId, stock, item, batch } = await stocked(t, ['PAIR-A', 'PAIR-B', 'SPARE'])
  const token = proof()
  const order = await s.order(token, purchase(productId, { quantity: 2 }))
  const db = s.env.DB
  await change(s, 'disable', item(3))
  await run(db, `CREATE TRIGGER interrupt_second BEFORE UPDATE OF state ON codes
    WHEN NEW.state='sent' AND EXISTS (SELECT 1 FROM codes WHERE owner=NEW.owner AND state='sent')
      AND EXISTS (SELECT 1 FROM codes WHERE seq=3 AND state='held')
    BEGIN SELECT RAISE(ABORT,'interrupted'); END`)
  s.sim.fund(order.address)
  s.sim.step()
  const delayed = await s.refresh(token)
  assert.equal(delayed.state, 'pending')
  assert.deepEqual(delayed.codes, [])
  assert.equal((await one(db, 'SELECT verified FROM orders WHERE id=?', order.id)).verified, null)
  const totals = () => one(db, 'SELECT pending,delivered,sales FROM totals')
  assert.deepEqual(Object.values(await totals()), [1, 0, 0])
  assert.deepEqual(await stock(), [0, 2, 0])
  assert.deepEqual(counts((await list(s, { batch })).batch), [3, 0, 2, 0, 1])
  await change(s, 'restore', item(3))
  s.sim.step(60000)
  assert.deepEqual((await s.refresh(token)).codes, ['PAIR-A', 'PAIR-B'])
  assert.deepEqual(Object.values(await totals()), [0, 1, 10500000])
  assert.deepEqual(await stock(), [1, 0, 2])
})

test('state filters keep full mixed batch counts when matches cross the page boundary', async (t) => {
  const { s, productId, batch, item } = await stocked(t, ['sold', 'reserved', 'disabled', 'free'])
  const buyer = proof()
  const paid = await s.order(buyer, purchase(productId))
  s.sim.fund(paid.address)
  s.sim.step()
  assert.equal((await s.refresh(buyer)).state, 'delivered')
  const pending = await s.order(proof(), purchase(productId))
  await change(s, 'disable', item(3))
  const mixed = (await list(s)).batches[0]
  assert.deepEqual(counts(mixed), [4, 1, 1, 1, 1])
  const other = await s.admin('product', local({ codes: ['b-free', 'b-disabled'] }))
  const blocked = await search(s, 'b-disabled')
  await change(s, 'disable', { productId: other.id, batch: blocked.batch, seq: blocked.seq })
  const targets = []
  for (let n = 0; n < 20; n++) {
    const codes = ['new-free-' + n, 'new-disabled-' + n]
    assert.equal((await s.admin('stock', { id: productId, codes })).added, 2)
    const match = await search(s, codes[1])
    const target = { productId, batch: match.batch, seq: match.seq }
    await change(s, 'disable', target)
    targets.unshift(target)
  }
  for (const state of ['held', 'sent']) {
    assert.deepEqual(await list(s, { state }), { batches: [mixed], next: null })
    assert.deepEqual(await list(s, { state, cursor: batch }), { batches: [], next: null })
    assert.deepEqual(await list(s, { product: other.id, state }), { batches: [], next: null })
    const detail = await list(s, { state, batch, product: productId })
    assert.deepEqual(detail.batch, mixed)
    assert.deepEqual(detail.items.map((row) => row.orderId), [state === 'held' ? pending.id : paid.id])
  }
  for (const state of ['free', 'disabled']) {
    const first = await list(s, { state })
    assert.deepEqual(first.batches.map((row) => row.id), targets.map((target) => target.batch))
    assert.equal(first.next, targets.at(-1).batch)
    const last = await list(s, { state, cursor: first.next })
    assert.deepEqual(last.batches.map((row) => row.id), [blocked.batch, batch])
    assert.equal(last.next, null)
    const scoped = await list(s, { product: productId, state, cursor: first.next })
    assert.deepEqual(scoped, { batches: [mixed], next: null })
  }
  for (const target of targets.slice(0, 2)) await change(s, 'restore', target)
  const sparse = await list(s, { state: 'disabled' })
  assert.equal(sparse.next, null)
  assert.deepEqual(sparse.batches.map((row) => row.id), [
    ...targets.slice(2).map((target) => target.batch), blocked.batch, batch,
  ])
  const scoped = await list(s, { state: 'disabled', product: productId, cursor: targets.at(-1).batch })
  assert.deepEqual(scoped, { batches: [mixed], next: null })
  await error(s.request(route + '?batch=' + batch + '&product=' + other.id, undefined, 'admin'), 404, 'not_found')
})

test('a reservation acquired immediately before the disable statement wins and expires normally', async (t) => {
  const { s, productId, all, stock } = await stocked(t, ['WAIT-1', 'WAIT-2'])
  const token = proof()
  const db = s.env.DB
  const batch = db.batch.bind(db)
  db.batch = async (queries) => {
    db.batch = batch
    await s.order(token, purchase(productId))
    return batch(queries)
  }
  assert.deepEqual(await change(s, 'disable', all), { ok: true, changed: 1 })
  assert.deepEqual(await stock(), [0, 1, 0])
  s.sim.step(31 * 60000)
  assert.equal((await s.refresh(token)).state, 'expired')
  assert.deepEqual(await stock(), [1, 0, 0])
  assert.equal((await search(s, 'WAIT-1')).state, 'free')
  assert.equal((await search(s, 'WAIT-2')).state, 'disabled')
})

test('a concurrent checkout and two disable requests can allocate the last unit only once', async (t) => {
  const { s, productId, all, item, stock } = await stocked(t, ['LAST'])
  const buyer = proof()
  const requests = await Promise.all([
    s.request('/api/orders', purchase(productId), buyer),
    s.request(route + '/disable', all, 'admin'),
    s.request(route + '/disable', item(1), 'admin'),
  ])
  assert.deepEqual(requests.map((res) => res.status).sort(), [200, 409, 409])
  assert.deepEqual(await stock(), [0, Number(requests[0].ok), 0])
  if (requests[0].ok) {
    const order = await s.lookup(buyer)
    assert.equal((await search(s, 'LAST')).orderId, order.id)
  } else {
    assert.equal((await search(s, 'LAST')).state, 'disabled')
    assert.equal((await s.dash()).orders.length, 0)
  }
})

test('upgrade groups legacy stock by product, preserving ownership and later imports', async (t) => {
  const s = await store(t)
  const db = s.env.DB
  const ctx = { env: s.env, db, clock: s.sim.clock }
  await db.batch(tables.map((q) => sql(db, q)))
  await run(db, 'INSERT INTO app_meta(id,version,key_tag) VALUES(1,1,?)', await tag(ctx, 'schema', 'v1'))
  await run(db, `CREATE TRIGGER stock_moved AFTER UPDATE OF state ON codes
    BEGIN SELECT RAISE(ABORT,'legacy_trigger'); END`)
  await run(db, `INSERT INTO shop(id,name,headline,notice,support,treasury,open,payment_mode,created,updated)
    VALUES(1,?,'','','',?,1,'hosted',1,1)`, merchant().name, merchant().treasury)
  assert.equal((await one(db, 'SELECT version FROM app_meta WHERE id=1')).version, 1)
  const [a, b, remote] = [id('p_'), id('p_'), id('p_')]
  const pending = id('o_')
  const sold = id('o_')
  for (const pid of [a, b])
    await run(db, `INSERT INTO products(id,name,category,description,price,active,origin,
      stock,held,sold,created,updated)
      VALUES(?, 'Local', '', '', 5250000, 1, 'local', 1, ?, ?, 1, 1)`, pid, +(pid === a), +(pid === a))
  await run(db, `INSERT INTO orders(id,proof,product,name,amount,price,qty,origin,payment_mode,channel,
      treasury,created,expires,updated,state)
    VALUES(?,?,?,'Local',5250000,5250000,1,'local','hosted',?,?,1,2,1,'pending')`,
    pending, id(), a, id(), merchant().treasury)
  await run(db, 'UPDATE totals SET pending=1 WHERE id=1')
  await run(db, `INSERT INTO suppliers(id,name,kind,origin,credentials,tag,currency,updated)
    VALUES('source','Upstream','peer','https://supplier.example','','fixture','USDT',1)`)
  await run(db, `INSERT INTO products(id,name,category,description,price,active,origin,supplier,upstream,sku,
      cost,currency,created,updated)
    VALUES(?,'Remote','','',5250000,1,'peer','source','source','remote','1','USDT',1,1)`, remote)
  for (const [pid, raw, state, owner] of [
    [a, 'PRE-1', 'free', null],
    [b, 'PRE-2', 'free', null],
    [a, 'PRE-3', 'held', pending],
    [a, 'PRE-4', 'sent', sold],
    [remote, 'REMOTE-5', 'sent', id('o_')],
  ]) {
    const packed = await packedCode(ctx, pid, raw)
    await run(db, 'INSERT INTO codes(product,fingerprint,sealed,state,owner) VALUES(?,?,?,?,?)',
      pid, ...packed, state, owner)
  }
  await s.login()
  const groups = (await list(s)).batches
  assert.deepEqual(groups.map((g) => [g.id, g.productId, g.createdAt]), [[2, b, null], [1, a, null]])
  assert.deepEqual(groups.map(counts), [[1, 1, 0, 0, 0], [3, 1, 1, 1, 0]])
  for (const state of ['sent', 'held']) {
    assert.deepEqual(await list(s, { state }), { batches: [groups[1]], next: null })
    assert.deepEqual(await list(s, { state, product: a, cursor: 2 }), { batches: [groups[1]], next: null })
  }
  assert.equal(await search(s, 'REMOTE-5'), null)
  assert.equal((await search(s, 'PRE-4')).orderId, sold)
  assert.equal((await search(s, 'PRE-3')).orderId, pending)
  await refuse(s, 'disable', { productId: remote, batch: 5, seq: 5 })
  assert.equal((await s.admin('stock', { id: a, codes: ['PRE-1', 'NEW-6'] })).added, 1)
  await db.batch(inventorySchema.map((q) => sql(db, q)))
  assert.equal((await search(s, 'NEW-6')).batch, 6)
  assert.deepEqual((await list(s)).batches.slice(1), groups)
  assert.equal((await change(s, 'disable', { productId: a, batch: 1, all: true })).changed, 1)
  await run(db, "UPDATE orders SET state='expired' WHERE id=?", pending)
  assert.deepEqual(counts((await list(s, { batch: 1 })).batch), [3, 1, 0, 1, 1])
  assert.equal((await search(s, 'PRE-3')).state, 'free')
  assert.equal((await search(s, 'NEW-6')).state, 'free')
})

test('wholesale skips disabled codes, rolls back debit on depletion and never reissues a sold code', async (t) => {
  const { s, productId, all, item, stock } = await stocked(t, ['B2B-1', 'B2B-2'])
  const dealer = await s.admin('dealer', { name: 'Retail' })
  await run(s.env.DB, 'UPDATE dealers SET balance=2000000 WHERE id=?', dealer.id)
  const buy = (orderId = id()) =>
    s.remote(s.origin + '/api/peer', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + dealer.secret,
        'x-dealer-key': dealer.key,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        action: 'purchase', orderId, productId, skuId: productId, cost: '1', currency: 'USDT',
      }),
    })
  await change(s, 'disable', item(1))
  const first = id()
  assert.equal((await (await buy(first)).json()).code, 'B2B-2')
  assert.deepEqual(await stock(), [0, 0, 1])
  await error(buy(), 409, 'out_of_stock')
  assert.equal((await s.dash()).dealers[0].balance, '1')
  const match = await search(s, 'B2B-2')
  assert.equal(match.state, 'sent')
  assert.equal(match.wholesaleId, (await one(s.env.DB, 'SELECT id FROM wholesale_orders')).id)
  await refuse(s, 'restore', item(2))
  assert.equal((await change(s, 'restore', all)).changed, 1)
  await assert.rejects(
    run(s.env.DB, "UPDATE codes SET state='sent',owner=? WHERE seq=1", match.wholesaleId),
    /invalid_inventory/,
  )
  assert.equal((await (await buy(first)).json()).code, 'B2B-2')
  assert.equal((await (await buy()).json()).code, 'B2B-1')
  assert.equal((await s.dash()).dealers[0].balance, '0')
  assert.deepEqual(await stock(), [0, 0, 2])
})

test('inventory strictly validates filters and requires one explicit code or whole batch', async (t) => {
  const { s, productId, batch, all, item, stock } = await stocked(t, ['SCOPE'])
  for (const query of [
    'code=abc', 'state=free&state=sent', 'state=unknown', 'product=bad', 'batch=0', 'batch=-1',
    'cursor=1.5', 'cursor=9007199254740992', 'batch=01',
  ]) await error(s.request(route + '?' + query, undefined, 'admin'), 400, 'bad_request')
  await error(s.request(route + '?batch=10', undefined, 'admin'), 404, 'not_found')
  for (const target of [
    {}, { productId, batch }, { ...all, all: false }, { ...all, all: 'true' }, { ...all, seq: 1 },
    { ...all, productId: 'wrong' }, { ...all, batch: '1' }, { ...all, batch: 0 }, item(0), item(null),
    item('1'), item(1.5), item(Number.MAX_SAFE_INTEGER + 1),
  ]) await error(s.request(route + '/disable', target, 'admin'), 400, 'bad_request')
  assert.deepEqual(await stock(), [1, 0, 0])
  const view = { product: productId, state: 'disabled', batch, cursor: 8, page: 20, code: 'SCOPE' }
  assert.equal(inventoryPath(view), 'inventory/' + productId + '?batch=1&state=disabled&cursor=8&page=20')
  assert.throws(() => inventoryPath({ product: productId + '?code=SCOPE' }))
  assert.throws(() => inventoryPath({ batch: '1&code=SCOPE' }))
})

test('paging uses stable cursors and batch operations include all pages across a single variant', async (t) => {
  const s = await store(t)
  const codes = Array.from({ length: 25 }, (_, n) => 'FRESH-' + n)
  const group = '订阅'
  const { id: productId } = await s.open(merchant({ firstProduct: local({ codes, group, variant: '年卡' }) }))
  const other = await s.admin('product', local({ group, variant: '月卡', codes: ['MONTHLY'] }))
  const manual = await s.admin('product', local({ codes: [], fulfillment: 'manual', capacity: 8 }))
  assert.deepEqual((await list(s, { product: manual.id })).batches, [])
  const { id: batch } = (await list(s, { product: productId })).batches[0]
  const first = await list(s, { batch })
  assert.equal(first.batch.variant, '年卡')
  assert.equal((await search(s, 'MONTHLY')).variant, '月卡')
  assert.equal(first.items.length, 20)
  assert.equal(first.next, 20)
  const last = await list(s, { batch, cursor: first.next })
  assert.deepEqual(last.items.map((i) => i.seq), [21, 22, 23, 24, 25])
  assert.equal(last.next, null)
  const scope = { batch, productId, all: true }
  assert.equal((await change(s, 'disable', scope)).changed, 25)
  const disabled = await list(s, { state: 'disabled' })
  assert.equal(disabled.next, null)
  assert.deepEqual(disabled.batches.map(counts), [[25, 0, 0, 0, 25]])
  assert.equal((await search(s, 'MONTHLY')).state, 'free')
  const monthly = (await list(s, { product: other.id })).batches[0]
  assert.equal(monthly.free, 1)
  const otherScope = { batch: monthly.id, productId: other.id, all: true }
  assert.equal((await change(s, 'disable', otherScope)).changed, 1)
  const both = await list(s, { state: 'disabled' })
  assert.deepEqual(both.batches.map((row) => [row.variant, row.disabled]), [['月卡', 1], ['年卡', 25]])
  assert.deepEqual(await list(s, { state: 'disabled', cursor: monthly.id }), disabled)
  assert.equal((await change(s, 'restore', otherScope)).changed, 1)
  assert.equal((await list(s, { batch, state: 'free' })).items.length, 0)
  assert.equal((await change(s, 'restore', scope)).changed, 25)
  const add = (n) => s.admin('stock', { id: productId, codes: ['SAME-TIME-' + n] })
  for (let n = 0; n < 21; n++) await add(n)
  const page = await list(s, { product: productId })
  assert.equal(page.batches.length, 20)
  await add(21)
  const next = await list(s, { product: productId, cursor: page.next })
  assert.equal(next.next, null)
  assert.equal(next.batches.length, 2)
  assert.equal(next.batches[1].id, batch)
  assert.equal(new Set([...page.batches, ...next.batches].map((g) => g.id)).size, 22)
})
