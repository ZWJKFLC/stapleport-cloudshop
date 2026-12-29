import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { local, merchant, proof, purchase, store } from '../../test/shop-fixture.js'
import { bscTether as token, base, enable, marketId, network } from '../../test/multichain-fixture.js'

globalThis.fetch = async () => { throw Error('External fetch is disabled for this test') }

export async function replay(t, { mode, first, deduplicate, expectedMonths }) {
  const net = network(t, mode)
  const second = first === 'B' ? 'A' : 'B'
  const calls = []
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const constraint = deduplicate ? 'PRIMARY KEY' : 'NOT NULL'
  db.exec(`CREATE TABLE grants (order_id TEXT ${constraint}, account TEXT NOT NULL) STRICT`)
  const grant = db.prepare(
    'INSERT INTO grants VALUES (?, ?)' + (deduplicate ? ' ON CONFLICT(order_id) DO NOTHING' : '')
  )
  const owner = id => db.prepare('SELECT account FROM grants WHERE order_id=?').get(id)?.account
  const months = name => db.prepare('SELECT count(*) n FROM grants WHERE account=?').get(name).n

  async function receiver(_, { headers, body }) {
    const { orderId, answers, sku } = JSON.parse(body)
    const key = new Headers(headers).get('Idempotency-Key')
    const account = answers[0].value
    calls.push({ key, orderId, account, sku })
    if (key !== orderId || sku !== 'MONTH') throw Error('Unexpected order')
    grant.run(orderId, account)
    if (calls.filter(c => c.orderId === orderId).length === 1) {
      throw Error('Lost response after the renewal was recorded')
    }
    const original = owner(orderId)
    if (original !== account) throw Error('Account changed on retry')
    return Response.json({ orderId, content: 'Renewed ' + original })
  }
  const shop = await store(t, {
    env: {
      SHOP_FULFILLMENT_URL: 'https://billing.example.org/renew',
      SHOP_FULFILLMENT_SECRET: randomBytes(32).toString('hex'),
      SHOP_RPC_URL: 'https://rpc-56.example.org/api/rpc',
      SHOP_RPC_URL_8453: 'https://rpc-8453.example.org/api/rpc',
    },
    options: {
      clock: net.now, payments: undefined, payment: { fetch: net.fetch, now: net.now },
      fulfillmentFetch: receiver,
    },
  })
  await shop.login()
  const firstProduct = local({
    name: 'One month', category: 'Plans', price: '49', codes: [],
    fulfillment: 'api', apiSku: 'MONTH',
    fields: [{ label: 'Account', type: 'text', required: true }],
  })
  const { id } = await shop.admin('shop', merchant({ paymentMode: mode, firstProduct }))
  await enable(shop, [token, base])
  const [product] = (await shop.dash()).products
  const keys = { A: proof(), B: proof() }
  const order = {}
  for (const name of ['A', 'B']) {
    order[name] = await shop.order(keys[name], purchase(id, {
      price: '49', expectedAmount: '49', marketId: marketId(token),
      answers: [name], version: product.version,
    }))
  }
  for (const o of Object.values(order)) {
    assert.match(o.address, /^0x[0-9a-f]{40}$/i)
    assert.equal(o.market.chainId, 56)
    assert.equal(o.market.symbol, 'USDT')
  }
  assert.notEqual(order.A.id, order.B.id)
  assert.notEqual(order.A.address, order.B.address)
  const cent = 10n ** BigInt(token.decimals - 2)
  const read = name => shop.lookup(keys[name])
  async function check(at) {
    net.at(at)
    await Promise.all([shop.refresh(keys.A), shop.refresh(keys.B)])
  }

  const samples = []
  async function observe() {
    const out = []
    for (const name of ['A', 'B']) {
      const state = await read(name)
      const attempts = calls.filter(c => c.account === name).length
      out.push([name, state.state, state.received || '0', attempts, months(name)])
    }
    samples.push(out)
  }
  const grants = () => [months(first), months(second)]
  await observe()
  assert.deepEqual(grants(), [0, 0])
  assert.equal(calls.length, 0)

  net.fund(token, order[first].address, 19, 4900n * cent)
  net.fund(token, order[second].address, 20, 4899n * cent)
  await check(50)
  await observe()
  assert.equal((await read(second)).state, 'partial')
  assert.equal((await read(second)).received, '48.99')
  assert.equal((await read(first)).state, 'paid')
  assert.equal((await read(first)).apiStatus, 'retrying')
  assert.equal(owner(order[first].id), first)
  assert.deepEqual(grants(), [1, 0])
  assert.equal(calls.length, 1)

  net.at(120)
  await Promise.all([shop.tick(), shop.tick()])
  await observe()
  assert.equal((await read(first)).state, 'delivered')
  assert.equal((await read(first)).delivery, 'Renewed ' + first)
  assert.equal((await read(second)).state, 'partial')
  assert.deepEqual(grants(), [expectedMonths, 0])
  assert.equal(calls.length, 2)

  net.fund(token, order[second].address, 130, cent)
  await check(160)
  await observe()
  assert.equal((await read(second)).state, 'paid')
  assert.equal((await read(second)).apiStatus, 'retrying')
  assert.deepEqual(grants(), [expectedMonths, 1])
  assert.equal(calls.length, 3)

  for (const at of [235, 310, 385]) {
    net.at(at)
    await Promise.all([shop.tick(), shop.refresh(keys.A), shop.refresh(keys.B)])
  }
  await observe()
  assert.deepEqual(grants(), [expectedMonths, expectedMonths])
  assert.equal(calls.length, 4)
  for (const account of ['A', 'B']) {
    const orderId = order[account].id
    const expected = { key: orderId, orderId, account, sku: 'MONTH' }
    assert.deepEqual(calls.filter(c => c.orderId === orderId), [expected, expected])
    assert.equal(owner(orderId), account)
    assert.equal((await read(account)).state, 'delivered')
    assert.equal((await read(account)).delivery, 'Renewed ' + account)
  }
  return { mode, first, deduplicate, samples }
}
