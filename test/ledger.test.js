import test from 'node:test'
import assert from 'node:assert/strict'
import { all, id } from '../src/basic.js'
import { dealerLedger } from '../src/ledger.js'
import { ledgerCSV } from '../public/admin/dealers.js'
import { store, merchant, local, error } from './shop-fixture.js'

async function warehouse(t) {
  const shop = await store(t)
  const codes = Array.from({ length: 25 }, (_, n) => 'ONLY-FOR-TEST-' + n)
  const { id: productId } = await shop.open(
    merchant({ firstProduct: local({ wholesale: '0.000001', codes }) }),
  )
  const dealer = await shop.admin('dealer', { name: '零售商' })
  const path = 'dealers/' + dealer.id + '/ledger'
  const read = (params) => shop.admin(path + (params ? '?' + new URLSearchParams(params) : ''))
  const send = async (data, account = dealer) => {
    const res = await shop.remote(shop.origin + '/api/peer', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + account.secret,
        'x-dealer-key': account.key,
        'content-type': 'application/json',
      },
      body: JSON.stringify(data),
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  async function topup(reference = id(), account = dealer) {
    const data = { amount: '1.000001', reference }
    const order = await send({ ...data, action: 'topup' }, account)
    return { order, confirm: () => send({ ...data, action: 'status' }, account) }
  }
  const purchase = (orderId) =>
    send({ action: 'purchase', productId, skuId: productId, orderId, cost: '0.000001', currency: 'USDT' })
  return { shop, dealer, path, read, topup, purchase }
}

test('ledger reports confirmed face value and a single charge per purchase, with no fulfilment or payment data', async (t) => {
  const { shop, dealer, read, topup, purchase } = await warehouse(t)
  const { order, confirm } = await topup()
  assert.deepEqual(await read(), { balance: '0', rows: [], next: null })
  shop.sim.fund(order.address)
  shop.sim.step()
  await confirm()
  const posted = shop.sim.clock()
  const credit = {
    id: order.id,
    reference: order.reference,
    at: posted,
    kind: 'deposit',
    amount: '+1.000001',
  }
  assert.deepEqual(await read(), { balance: '1.000001', rows: [credit], next: null })
  shop.sim.step()
  const reference = id('o_')
  const sale = await purchase(reference)
  assert.equal((await purchase(reference)).remoteId, sale.remoteId)
  const debit = { id: sale.remoteId, reference, at: shop.sim.clock(), kind: 'wholesale', amount: '-0.000001' }
  await shop.admin('dealers/' + dealer.id + '/status', { active: false })
  const page = await read()
  assert.deepEqual(page, { balance: '1', rows: [debit, credit], next: null })
  for (const secret of [dealer.key, dealer.secret, shop.key, order.address, sale.code]) {
    assert(!JSON.stringify(page).includes(secret))
  }
  for (const item of page.rows)
    for (const q of [item.id, item.reference]) {
      assert.deepEqual(await read({ q }), { balance: '1', rows: [item], next: null })
    }
})

test('dealer-specific exact matches include ID and reference collisions, never another account', async (t) => {
  const { shop, read, topup, purchase } = await warehouse(t)
  const other = await shop.admin('dealer', { name: '另一家' })
  const ref = id()
  const a = await topup(ref)
  const b = await topup(ref, other)
  for (const { order } of [a, b]) shop.sim.fund(order.address)
  shop.sim.step()
  await a.confirm()
  await b.confirm()
  const debit = await purchase(a.order.id)
  assert.deepEqual(
    (await read({ q: ref })).rows.map((row) => row.id),
    [a.order.id],
  )
  assert.deepEqual(
    (await read({ q: a.order.id })).rows.map((row) => row.id),
    [a.order.id, debit.remoteId],
  )
  assert.deepEqual((await read({ q: b.order.id })).rows, [])
  assert.deepEqual((await read({ q: ref.slice(0, -1) })).rows, [])
  assert.deepEqual(
    (await shop.admin('dealers/' + other.id + '/ledger')).rows.map((row) => row.id),
    [b.order.id],
  )
})

test('stable time and ID pagination merges more than 21 rows from each side while new entries arrive', async (t) => {
  const { shop, read, topup, purchase } = await warehouse(t)
  const deposits = []
  for (let i = 0; i < 24; i++) {
    const record = await topup()
    shop.sim.fund(record.order.address)
    deposits.push(record)
  }
  shop.sim.step()
  for (const item of deposits) await item.confirm()
  const ids = deposits.map(({ order }) => order.id)
  for (let i = 0; i < 24; i++) ids.push((await purchase(id('o_'))).remoteId)
  const first = await read()
  assert.equal(first.balance, '24')
  assert.equal(first.rows.length, 20)
  assert.equal(first.next, first.rows[19].at + '.' + first.rows[19].id)
  shop.sim.step()
  const newer = await purchase(id('o_'))
  const second = await read({ cursor: first.next })
  const third = await read({ cursor: second.next })
  assert.equal(second.balance, '23.999999')
  assert.equal(second.rows.length, 20)
  assert.equal(third.rows.length, 8)
  assert.equal(third.next, null)
  const combined = [...first.rows, ...second.rows, ...third.rows]
  assert.equal(new Set(combined.map((row) => row.at)).size, 1)
  assert.deepEqual(
    combined.map((row) => row.id),
    ids.sort().reverse(),
  )
  assert.equal((await read()).rows[0].id, newer.remoteId)
})

test('ledger is merchant-only and rejects malformed or ambiguous filters', async (t) => {
  const { shop, path } = await warehouse(t)
  const url = '/api/admin/' + path
  await error(shop.request(url), 401, 'unauthorized')
  await error(shop.request(url, {}, 'admin'), 404, 'not_found')
  await error(
    shop.request('/api/admin/dealers/' + id('d_') + '/ledger', undefined, 'admin'),
    404,
    'not_found',
  )
  for (const query of [
    'cursor=abc',
    'cursor=1.',
    'cursor=1.o_a&cursor=2.o_b',
    'q=a&q=b',
    'q=%20',
    'q=%27',
    'q=' + id() + id() + 'a',
  ]) {
    await error(shop.request(url + '?' + query, undefined, 'admin'), 400, 'bad_request')
  }
})

test('both ledger scans seek by dealer and time using the ordered indexes with bounded reads', async (t) => {
  const { shop, dealer } = await warehouse(t)
  const db = shop.env.DB
  const calls = []
  const tracked = {
    prepare: (query) => ({
      bind(...args) {
        calls.push({ query, args })
        return db.prepare(query).bind(...args)
      },
    }),
    batch: (statements) => db.batch(statements),
  }
  for (const params of [{}, { cursor: shop.sim.clock() + '.' + id('o_') }, { q: id('b_') }]) {
    calls.length = 0
    await dealerLedger({ db: tracked }, dealer.id, new URLSearchParams(params))
    assert.equal(calls.length, 3)
    for (const [index, { query, args }] of calls.slice(1).entries()) {
      const plan = (await all(db, 'EXPLAIN QUERY PLAN ' + query, ...args)).map((row) => row.detail).join('\n')
      assert.doesNotMatch(plan, /\bSCAN\b|USE TEMP B-TREE FOR ORDER BY/i)
      if (params.q) {
        assert.match(plan, /reference=\?/)
        assert.match(plan, /id=\?/)
      } else {
        assert.match(query, /LIMIT 21$/)
        assert.match(plan, index ? /dealer_debits/ : /dealer_credits/)
        if (params.cursor) assert.match(plan, index ? /\bcreated\b/ : /\bverified\b/)
      }
    }
  }
})

test('page CSV protects spreadsheet cells, preserves numeric charges and excludes confidential fields', () => {
  const deposit = {
    id: 'o_1',
    reference: '1'.repeat(32),
    at: 1000,
    kind: 'deposit',
    amount: '+7.000001',
    proof: 'private-proof',
  }
  const debit = {
    id: 'b_1',
    reference: 'o_2',
    at: 2000,
    kind: 'wholesale',
    amount: '-0.000001',
    code: 'private-code',
  }
  const csv = ledgerCSV('  =1+1,"商铺"\r\n', [deposit, debit])
  assert(csv.startsWith('\ufeff分销商,'))
  assert.equal(csv.trimEnd().split('\r\n').length, 3)
  assert(csv.includes('"\'  =1+1,""商铺""  "'))
  assert(
    csv.includes('1970-01-01T00:00:01.000Z,预存入账,7.000001,"o_1","\'11111111111111111111111111111111"'),
  )
  assert(csv.includes('供货扣款,-0.000001,"b_1","o_2"'))
  assert(!csv.includes('private-'))
  for (const name of ['=2+3', '\t+1', '-2', '@A1', '＝1', '\ufeff@A1', '\u200b-2']) {
    assert(ledgerCSV(name, [deposit]).split('\r\n')[1].startsWith('"\''))
  }
  for (const amount of ['+1+2', '-1+2', '+1,2', '+1e10', '-1', '+0.0000001']) {
    assert.throws(() => ledgerCSV('店铺', [{ ...deposit, amount }]))
  }
})
