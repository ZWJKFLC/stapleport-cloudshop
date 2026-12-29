import assert from 'node:assert/strict'
import test from 'node:test'
import { all, one } from '../src/basic.js'
import { checkPayment, issuePayment } from '../src/payment/index.js'
import { basketCase } from './basket-fixture.js'
import { base, bscTether, enable, marketId, network, orderRow } from './multichain-fixture.js'
import { error, local, merchant, proof, purchase, store } from './shop-fixture.js'

const invoicePrice = '1.234567'
const assetUnits = (asset, micros) => BigInt(micros) * (asset.decimals === 6 ? 1n : 1000000000000n)
const ledgerUnits = (micros) => String(BigInt(micros) * 1000000000000n)

async function shop(t, price = invoicePrice) {
  const net = network(t, 'hosted')
  const s = await store(t, {
    options: { payments: undefined, clock: net.now, payment: { fetch: net.fetch, now: net.now } },
  })
  const { id } = await s.open(merchant({
    paymentMode: 'hosted', firstProduct: local({ price, codes: ['CARD-1', 'CARD-2'] }),
  }))
  await enable(s, [bscTether, base])
  return { s, net, id, db: s.env.DB }
}

async function checkout(shop, asset, body, micros) {
  const { s, net } = shop
  const buyer = proof()
  const terms = { ...body, marketId: marketId(asset) }
  const quote = await s.data('/api/quote', terms)
  assert.equal(quote.market.id, terms.marketId)
  assert.equal(quote.amount, terms.expectedAmount)
  const order = await s.order(buyer, terms)
  assert.equal(order.state, 'pending')
  assert.equal(order.amount, quote.amount)
  assert.deepEqual(order.market, quote.market)
  const saved = await orderRow(s, order)
  assert.equal(saved.market, terms.marketId)
  assert.equal(saved.amount, micros)
  assert.equal(saved.accepted, null)
  assert.equal(net.orders.size, 1)
  const [hosted] = net.orders.values()
  const due = assetUnits(asset, micros)
  assert.equal(hosted.order.expect_amount, String(due))
  assert.equal(hosted.order.token.decimals, asset.decimals)
  const fund = (amount = due, at = 19) => net.fund(asset, order.address, at, amount)
  const refreshAdmin = () => s.admin('orders/' + order.id + '/refresh', {})
  return { ...shop, buyer, terms, quote, order, due, fund, refreshAdmin }
}

async function retail(t, asset = base) {
  const market = await shop(t)
  return checkout(market, asset, purchase(market.id, { price: invoicePrice, expectedAmount: invoicePrice }), 1234567)
}

async function totals(db, sales, unswept, delivered) {
  const row = await one(db, 'SELECT sales,unswept,dust,delivered FROM totals WHERE id=1')
  assert.deepEqual({ ...row }, { sales, unswept, dust: 0, delivered })
}

async function codes(db, order, expected) {
  const rows = await all(db, 'SELECT state FROM codes WHERE owner=? ORDER BY seq', order.id)
  assert.deepEqual(rows.map((row) => row.state), expected)
}

async function undelivered({ s, buyer, order, db }, state, reason) {
  const pending = await s.lookup(buyer)
  assert.equal(pending.state, state)
  assert.deepEqual(pending.codes, [])
  const row = await orderRow(s, order)
  assert.equal(row.reason, reason)
  for (const key of ['accepted', 'verified', 'block_hash', 'sweep_due', 'tx', 'net']) assert.equal(row[key], null, key)
  assert.equal(row.swept, '0')
  await codes(db, order, ['held'])
  await totals(db, 0, 0, 0)
  assert.deepEqual((await s.admin('sweep')).rows, [])
}

test('a funded API status alone never releases stock and a finalized swept payment delivers only once', async (t) => {
  const sale = await retail(t)
  const { s, net, buyer, order, due, fund, db, terms } = sale
  const [hosted] = net.orders.values()
  Object.assign(hosted.order, { status: 'funded', live_received: String(due), arrived: true })
  net.at(1200)
  await s.refresh(buyer)
  await undelivered(sale, 'confirming', 'awaiting_finality')
  hosted.order.live_received = '0'
  fund(1n, 250)
  net.at(1260)
  await s.refresh(buyer)
  await undelivered(sale, 'partial', null)
  assert.equal((await orderRow(s, order)).received, ledgerUnits(1))
  fund(due - 1n, 320)
  const tx = net.sweep(base, order.address, 325)
  net.at(1300)
  await Promise.all([s.tick(), s.refresh(buyer)])
  const paid = await orderRow(s, order)
  assert.equal(paid.state, 'delivered')
  assert.equal(paid.accepted, ledgerUnits(1234567))
  assert.equal(paid.swept, paid.accepted)
  assert.equal(paid.tx, tx)
  assert.deepEqual((await s.order(buyer, terms)).codes, ['CARD-1'])
  assert.deepEqual((await s.refresh(buyer)).codes, ['CARD-1'])
  await codes(db, order, ['sent'])
  await totals(db, 1234567, 0, 1)
})

for (const asset of [base, bscTether]) {
  const name = asset.chainId + ' ' + asset.symbol

  test(name + ' keeps a high six-place price exact from Collect through delivery and net settlement', async (t) => {
    const price = '999999.999999'
    const micros = 999999999999
    const market = await shop(t, price)
    const { s, net, db, order, buyer, fund, refreshAdmin } = await checkout(
      market, asset, purchase(market.id, { price, expectedAmount: price }), micros,
    )
    fund()
    net.at(1200)
    const paid = await s.refresh(buyer)
    assert.equal(paid.received, price)
    assert.deepEqual(paid.codes, ['CARD-1'])
    const row = await orderRow(s, order)
    assert.equal(row.accepted, '999999999999000000000000')
    assert.equal(row.received, row.accepted)
    assert.equal(row.swept, '0')
    assert.equal(row.net, null)
    await totals(db, micros, micros, 1)
    const tx = net.sweep(asset, order.address, 1201)
    net.at(2400)
    await refreshAdmin()
    const settled = await orderRow(s, order)
    assert.equal(settled.accepted, row.accepted)
    assert.equal(settled.swept, row.received)
    assert.equal(settled.tx, tx)
    assert.equal(settled.net, asset.decimals === 6 ? '999999999997000000000000' : '999999999998999999999998')
    const detail = await s.details(order.id)
    assert.equal(detail.net, asset.decimals === 6 ? '999999.999997' : '999999.999998999999999998')
    assert.equal(detail.swept, price)
    await totals(db, micros, 0, 1)
  })

  test(name + ' applies tiers and coupon once across a basket and delivers every reserved line', async (t) => {
    const market = await shop(t, '5.25')
    const { s, net, db, id } = market
    const body = await basketCase(s, id)
    const stale = { ...body, marketId: marketId(asset), expectedAmount: '9.900001' }
    await error(s.request('/api/orders', stale, proof()), 409, 'price_changed')
    assert.equal(net.orders.size, 0)
    const { quote, order, fund, terms, buyer } = await checkout(market, asset, body, 9900002)
    assert.equal(quote.tierDiscount, '2.499998')
    assert.equal(quote.couponDiscount, '1.1')
    assert.equal(quote.discount, '3.599998')
    const lines = await all(db, 'SELECT qty,price,amount FROM cart_lines WHERE order_id=? ORDER BY position', order.id)
    assert.deepEqual(lines.map((r) => [r.qty, r.price, r.amount]), [[2, 5250000, 8000002], [1, 3000000, 3000000]])
    await codes(db, order, ['held', 'held', 'held'])
    fund()
    net.at(1200)
    await Promise.all([s.tick(), s.refresh(buyer)])
    const replay = await s.order(buyer, terms)
    assert.equal(replay.id, order.id)
    assert.deepEqual(replay.items.map((r) => r.codes), [['CARD-1', 'CARD-2'], ['SECOND-KEY']])
    assert.equal(replay.received, '9.900002')
    const row = await orderRow(s, order)
    assert.equal(row.price, 13500000)
    assert.equal(row.discount, 3599998)
    assert.equal(row.accepted, ledgerUnits(9900002))
    assert.equal(row.received, row.accepted)
    assert.equal((await one(db, 'SELECT used FROM coupons WHERE code=?', body.coupon)).used, 1)
    await codes(db, order, ['sent', 'sent', 'sent'])
    await totals(db, 9900002, 9900002, 1)
  })

  test(name + ' rejects a one-micro discount below the retail floor and honors the exact floor', async (t) => {
    const market = await shop(t, '0.200001')
    const { s, id, net, db } = market
    for (const [code, discount] of [['LOW', '0.100002'], ['EXACT', '0.100001']]) {
      await s.admin('coupon', { code, discount, limit: 1 })
    }
    const terms = purchase(id, { price: '0.200001', marketId: marketId(asset), coupon: 'LOW', expectedAmount: '0.1' })
    await error(s.request('/api/quote', terms), 409, 'invalid_coupon')
    await error(s.request('/api/orders', terms, proof()), 409, 'invalid_coupon')
    const valid = { ...terms, coupon: 'EXACT' }
    await error(s.request('/api/orders', { ...valid, expectedAmount: '0.099999' }, proof()), 400, 'bad_request')
    assert.equal(net.orders.size, 0)
    assert.equal((await one(db, 'SELECT count(*) AS n FROM orders')).n, 0)
    const { buyer, order, fund } = await checkout(market, asset, valid, 100000)
    fund()
    net.at(1200)
    assert.deepEqual((await s.refresh(buyer)).codes, ['CARD-1'])
    assert.equal((await orderRow(s, order)).accepted, ledgerUnits(100000))
    const coupons = await all(db, 'SELECT code,used FROM coupons ORDER BY code')
    assert.deepEqual(coupons.map((r) => [r.code, r.used]), [['EXACT', 1], ['LOW', 0]])
    await totals(db, 100000, 100000, 1)
  })
}

for (const [asset, delta, display, raw] of [
  [base, -1n, '1.234566', '1234566000000000000'],
  [base, 1n, '1.234568', '1234568000000000000'],
  [bscTether, -1n, '1.234566999999999999', '1234566999999999999'],
  [bscTether, 1n, '1.234567000000000001', '1234567000000000001'],
]) {
  test(asset.symbol + ' withholds delivery for ' + display + ' against 1.234567 through expiry', async (t) => {
    const sale = await retail(t, asset)
    const { s, net, fund, due, buyer, order, refreshAdmin } = sale
    fund(due + delta)
    net.at(1200)
    const first = await s.refresh(buyer)
    assert.equal(first.received, display)
    assert.equal((await orderRow(s, order)).received, raw)
    await undelivered(sale, delta < 0n ? 'partial' : 'review', delta < 0n ? null : 'overpaid')
    net.at(3000)
    await refreshAdmin()
    await undelivered(sale, 'review', delta < 0n ? 'underpaid' : 'overpaid')
    assert.equal((await orderRow(s, order)).received, raw)
  })
}

for (const [field, value] of [['market'], ['chainId', 1], ['token', bscTether.token], ['decimals', 18]]) {
  test('Base invoice with invalid ' + field + ' releases stock and coupon without exposing the address', async (t) => {
    const { s, id, db, net } = await shop(t)
    const buyer = proof()
    await s.admin('coupon', { code: 'ONE', discount: '0.000001', limit: 1 })
    const body = purchase(id, {
      price: invoicePrice, coupon: 'ONE', expectedAmount: '1.234566', marketId: marketId(base),
    })
    s.options.payments = {
      async issuePayment(input, options) {
        const invoice = await issuePayment(input, options)
        return { ...invoice, market: field === 'market' ? undefined : { ...invoice.market, [field]: value } }
      },
    }
    const rejected = await s.order(buyer, body)
    assert.equal(rejected.state, 'expired')
    assert.equal(rejected.address, null)
    assert.deepEqual(rejected.codes, [])
    assert.deepEqual(await s.order(buyer, body), rejected)
    assert.equal(net.orders.size, 1)
    const row = await orderRow(s, rejected)
    assert.equal(row.reason, 'payment_conflict')
    assert.equal(row.market, body.marketId)
    assert.equal(row.address, null)
    assert.equal(row.collect_id, null)
    assert.equal((await one(db, 'SELECT used FROM coupons')).used, 0)
    assert.equal((await one(db, "SELECT count(*) AS n FROM codes WHERE state='free' AND owner IS NULL")).n, 2)
    await totals(db, 0, 0, 0)
  })
}

function alterReceipt(s, change) {
  const seen = []
  s.options.payments = {
    async checkPayment(input, options) {
      const result = await checkPayment(input, options)
      seen.push(result)
      const copy = structuredClone(result)
      change(copy)
      return copy
    },
  }
  return seen
}

function invalidReceipt(label, change, collected = false) {
  test('Base USDC withholds local delivery for ' + label, async (t) => {
    const sale = await retail(t)
    const { s, net, order, buyer, fund, refreshAdmin } = sale
    fund()
    if (collected) net.sweep(base, order.address, 21)
    net.at(1200)
    const seen = alterReceipt(s, change)
    await s.refresh(buyer)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].state, collected ? 'collected' : 'funded')
    assert.equal(seen[0].received, '1234567')
    assert.equal(seen[0].verifiedFor.chainId, 8453)
    await undelivered(sale, 'review', 'receipt_conflict')
    s.options.payments = undefined
    await refreshAdmin()
    assert.deepEqual((await s.lookup(buyer)).codes, ['CARD-1'])
    await totals(sale.db, 1234567, collected ? 0 : 1234567, 1)
  })
}

const wrongProof = {
  mode: 'direct', treasury: '0x' + 'b'.repeat(40), hub: '0x' + 'd'.repeat(40),
  channel: 'e'.repeat(32), path: '0x' + 'f'.repeat(64),
  chainId: 1, token: bscTether.token, decimals: 18,
}
for (const [field, value] of Object.entries(wrongProof)) {
  invalidReceipt('missing verifiedFor.' + field, (r) => { delete r.verifiedFor[field] })
  invalidReceipt('wrong verifiedFor.' + field, (r) => { r.verifiedFor[field] = value }, true)
}
invalidReceipt('missing verifiedFor', (r) => { delete r.verifiedFor })
invalidReceipt('missing verifiedFor after collection', (r) => { delete r.verifiedFor }, true)
for (const key of ['received', 'swept', 'block', 'blockHash', 'time']) {
  invalidReceipt('missing ' + key, (r) => { delete r[key] })
}
for (const [label, fields, collected] of [
  ['a non-string amount', { received: 1234567 }],
  ['leading zeroes', { received: '01234567' }],
  ['a 79-digit amount', { received: '9'.repeat(79) }],
  ['an amount exceeding 30 ledger digits after normalization', { received: '1' + '0'.repeat(18) }],
  ['an oversized payout', { net: '9'.repeat(79) }, true],
  ['a conflicting deadline amount', { deadlineReceived: '1234566' }],
  ['a short payment marked funded', { received: '1234566' }],
  ['full collection marked funded', { swept: '1234567' }],
  ['a partial sweep marked collected', { swept: '1234566' }, true],
  ['a sweep exceeding the receipt', { swept: '1234568' }, true],
  ['a net payout exceeding the receipt', { net: '1234568' }, true],
  ['a payout without a transaction', { tx: null }, true],
]) invalidReceipt(label, (r) => Object.assign(r, fields), collected)

test('a later conflicting settlement keeps the delivered card, original receipt and entire unswept balance', async (t) => {
  const { s, db, net, buyer, order, fund, refreshAdmin } = await retail(t)
  fund()
  net.at(1200)
  assert.deepEqual((await s.refresh(buyer)).codes, ['CARD-1'])
  const before = await orderRow(s, order)
  const tx = net.sweep(base, order.address, 1201)
  net.at(2400)
  const seen = alterReceipt(s, (r) => { r.verifiedFor.decimals = 18 })
  await refreshAdmin()
  assert.equal(seen[0].state, 'collected')
  const conflict = await orderRow(s, order)
  assert.equal(conflict.sweep_issue, 'sweep_unavailable')
  for (const key of ['accepted', 'verified', 'received', 'swept', 'net', 'tx', 'block_hash', 'sweep_height']) {
    assert.equal(conflict[key], before[key], key)
  }
  await totals(db, 1234567, 1234567, 1)
  s.options.payments = undefined
  await refreshAdmin()
  const settled = await orderRow(s, order)
  assert.equal(settled.tx, tx)
  assert.equal(settled.swept, ledgerUnits(1234567))
  assert.equal(settled.net, ledgerUnits(1234565))
  assert.deepEqual((await s.lookup(buyer)).codes, ['CARD-1'])
  await codes(db, order, ['sent'])
  await totals(db, 1234567, 0, 1)
})
