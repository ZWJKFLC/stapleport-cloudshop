import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { database } from './database.js'
import { createSchema, upgradeRetail } from '../migrations/retail-v3.js'
import { createSchema as legacySchema } from '../migrations/upgrade.js'
import { enableMarkets } from '../migrations/payment-markets.js'
import { id, one, run, seal, unseal, WEEK } from '../src/basic.js'
import { defaultMarket, marketCatalog } from '../src/markets.js'
import { apiReady, apiStatus, apiTarget, nextApi, retryApi, runApi } from '../src/digital-api.js'

const configuration = () => ({
  SHOP_KEY: 'shop_' + id() + id(),
  SHOP_FULFILLMENT_URL: 'https://fulfill.example.com/v1/issue',
  SHOP_FULFILLMENT_SECRET: id() + id(),
})
const unavailable = { status: 409, code: 'api_unavailable' }
const conflict = { status: 409, code: 'conflict' }

async function order(t, { pending = false, manual = false, answer, answers, base = false, legacy = false } = {}) {
  const db = database()
  t.after(() => db.close())
  const env = configuration()
  const orderId = id('o_')
  const started = 1_800_000_000_000
  let now = started
  const calls = []
  const fixture = {
    ctx: {
      db, env, clock: () => now,
      fulfillmentFetch: async (url, init) => {
        const request = { url, ...init, data: JSON.parse(init.body), headers: new Headers(init.headers) }
        calls.push(request)
        return fixture.send(request)
      },
    },
    calls, orderId, db, env,
    send: () => Response.json({ orderId, content: '购买凭证 🌿' }),
    step: (ms) => { now += ms },
    status: () => apiStatus(fixture.ctx, orderId),
    work: () => runApi(fixture.ctx, orderId),
    next: () => nextApi(fixture.ctx),
    retry: () => retryApi(fixture.ctx, orderId),
    result: async () => {
      const { content } = await one(db, 'SELECT content FROM manual_orders WHERE order_id=?', orderId)
      return content && unseal(fixture.ctx, 'delivery:' + orderId, content)
    },
    verify: () => run(db, `UPDATE orders SET state='paid',verified=?,updated=?,block=10,block_time=?,block_hash=?,
      sweep_due=?,accepted=amount||'000000000000',received=amount||'000000000000' WHERE id=?`,
      now, now, started, '0x' + id() + id(), now + 300_000, orderId),
  }
  await db.batch((legacy ? legacySchema : createSchema).map((query) => db.prepare(query)))
  if (legacy) await run(db, "INSERT INTO app_meta(id,version,key_tag) VALUES(1,2,'fixture')")
  await run(db, `INSERT INTO shop(id,name,headline,notice,support,treasury,open,payment_mode,created,updated)
    VALUES(1,'shop','','','','seller',1,'hosted',?,?)`, started, started)
  const baseMarket = marketCatalog.find((entry) => entry.chainId === 8453)
  if (base) {
    await run(db, "INSERT INTO app_meta(id,version,key_tag) VALUES(1,3,'fixture')")
    await enableMarkets(db, 'fixture', { treasury: 'seller', paymentMode: 'hosted' },
      JSON.stringify([defaultMarket.id, baseMarket.id]))
    await run(db, "INSERT INTO coupons(code,discount,cap,active) VALUES('SAVE',125000,5,1)")
    fixture.ctx.marketSchema = true
  }
  await run(db, `INSERT INTO products(id,name,category,description,price,active,origin,stock,created,updated)
    VALUES('p_one','book','','',5250000,1,'local',3,?,?)`, started, started)
  const fields = answers && JSON.stringify([{ label: '语言' }, { label: '备注' }])
  await run(db, "INSERT INTO manual_products(product,prompt,fields) VALUES('p_one',?,?)",
    answer ? '邮箱' : '', fields ?? null)
  if (!manual) await run(db, `INSERT INTO digital_products(product,kind,api_sku,api_target)
    VALUES('p_one','api','book:v1',?)`, await apiTarget(fixture.ctx))
  await run(db, `INSERT INTO orders(id,product,proof,name,price,amount,discount,coupon,qty,origin,payment_mode,
    channel,treasury,created,expires,updated${base ? ',market' : ''})
    VALUES(?,'p_one','private proof','book',5250000,?,?,?,1,'local','hosted','private channel','seller',?,?,?${base ? ',?' : ''})`,
    orderId, base ? 5125000 : 5250000, base ? 125000 : 0, base ? 'SAVE' : null,
    now, now + 1_800_000, now, ...(base ? [baseMarket.id] : []))
  if (answer || answers) await run(db, 'UPDATE manual_orders SET answer=? WHERE order_id=?',
    await seal(fixture.ctx, 'answer:' + orderId, answer ?? JSON.stringify(answers)), orderId)
  await run(db, "UPDATE orders SET state='pending',address='private address',collect_id='private id' WHERE id=?", orderId)
  if (!pending) await fixture.verify()
  return fixture
}

test('only a distinct secret and a normal public HTTPS endpoint can be configured', async () => {
  const env = configuration()
  const ctx = { env }
  const target = await apiTarget(ctx)
  assert.match(target, /^[a-f0-9]{64}$/)
  assert.equal(apiReady(ctx), true)
  assert.equal(apiReady({ ...ctx, demo: true }), false)
  assert.equal(apiReady({ env: {} }), false)
  const change = (url) => ({ env: { ...env, SHOP_FULFILLMENT_URL: url } })
  const withKey = (secret) => ({ env: { ...env, SHOP_FULFILLMENT_SECRET: secret } })
  assert.equal(await apiTarget(change('https://FULFILL.example.com:443/v1/issue')), target)
  assert.notEqual(await apiTarget(change('https://other.example.com/v1/issue')), target)
  assert.notEqual(await apiTarget(withKey(id() + id())), target)
  for (const url of [
    null, 'http://fulfill.example.com', 'https://localhost', 'https://api.test', 'https://lan.internal/',
    'https://127.0.0.1/issue', 'https://[::1]/issue', 'https://0x7f000001', 'https://169.254.169.254',
    'https://127.0.0.1.sslip.io', 'https://lvh.me', 'https://foo.localdomain', 'https://example.com:8080',
    'https://user:pass@example.com', 'https://example.com/?key=1234', 'https://example.com/#',
    'https://example.com/\n', 'https://example.com/abc\\d', 'https://example.com/' + env.SHOP_FULFILLMENT_SECRET,
  ]) {
    assert.equal(apiReady(change(url)), false, String(url))
    await assert.rejects(apiTarget(change(url)), unavailable)
  }
  for (const secret of [null, 'short', 'a'.repeat(64), 'a '.repeat(32), env.SHOP_KEY,
    env.SHOP_KEY.slice(5), 'admin_' + id() + id(), 'wc_' + id() + id(), id().repeat(5)])
    assert.equal(apiReady(withKey(secret)), false)
})

test('only verified local API orders enter the durable queue and trigger stock accounting once', async (t) => {
  const plain = await order(t, { manual: true })
  assert.equal(await plain.next(), false)
  assert.deepEqual(await plain.status(), {})
  const f = await order(t, { pending: true })
  assert.equal(await f.work(), false)
  assert.equal(await f.next(), false)
  assert.deepEqual(await f.status(), {})
  await assert.rejects(f.retry(), conflict)
  await assert.rejects(run(f.db, "UPDATE orders SET state='paid',verified=1"), /not_confirmed/)
  assert.equal(f.calls.length, 0)
  await f.verify()
  assert.deepEqual(await f.status(), { apiStatus: 'pending', apiAttempts: 0, apiNext: f.ctx.clock(), apiIssue: null })
  await run(f.db, "UPDATE digital_products SET api_sku='another',api_target='moved'")
  await run(f.db, "UPDATE products SET active=0,price=1000000")
  assert.equal(await f.next(), true)
  assert.equal(await f.next(), false)
  assert.equal(await f.work(), false)
  await assert.rejects(f.retry(), conflict)
  assert.deepEqual(await f.status(), { apiStatus: 'delivered', apiAttempts: 1, apiNext: null, apiIssue: null })
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0].data, {
    orderId: f.orderId, sku: 'book:v1', quantity: 1, amount: '5.25', currency: 'USDT', chainId: 56,
  })
  assert.equal(await f.result(), '购买凭证 🌿')
  const saved = await one(f.db, `SELECT o.state,o.sweep_due,m.content,j.completed,p.held,p.sold,p.stock
    FROM orders o JOIN manual_orders m ON m.order_id=o.id JOIN digital_api_jobs j ON j.order_id=o.id
    JOIN products p ON p.id=o.product`)
  assert.equal(saved.state, 'delivered')
  assert.equal(saved.sweep_due, f.ctx.clock() + 300_000)
  assert.equal(saved.completed, f.ctx.clock())
  assert.equal(saved.held, 0)
  assert.equal(saved.stock, 2)
  assert.equal(saved.sold, 1)
  assert.equal(saved.content.includes('购买凭证'), false)
  await assert.rejects(unseal(f.ctx, 'delivery:other', saved.content))
  const totals = await one(f.db, 'SELECT pending,delivered,sales FROM totals')
  assert.deepEqual({ ...totals }, { pending: 0, delivered: 1, sales: 5250000 })
})

test('the original form answers and discounted payment currency are signed over the exact UTF-8 bytes', async (t) => {
  const answers = ['中文', '📚\n第一版']
  const f = await order(t, { base: true, answers })
  await run(f.db, "UPDATE manual_products SET fields=NULL,prompt='edited'")
  await f.work()
  const [call] = f.calls
  assert.equal(call.url, f.env.SHOP_FULFILLMENT_URL)
  assert.equal(call.method, 'POST')
  assert.equal(call.credentials, 'omit')
  assert.equal(call.redirect, 'manual')
  assert.equal(call.cache, 'no-store')
  assert.equal(call.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(call.headers.get('idempotency-key'), f.orderId)
  assert.deepEqual(call.data, {
    orderId: f.orderId, sku: 'book:v1', quantity: 1, amount: '5.125', currency: 'USDC', chainId: 8453,
    answers: [{ label: '语言', value: '中文' }, { label: '备注', value: '📚\n第一版' }],
  })
  const timestamp = f.ctx.clock() / 1000
  assert.equal(call.headers.get('x-cloudshop-timestamp'), String(timestamp))
  const mac = createHmac('sha256', f.env.SHOP_FULFILLMENT_SECRET)
    .update(timestamp + '.' + f.orderId + '.' + call.body).digest('hex')
  assert.equal(call.headers.get('x-cloudshop-signature'), 'v1=' + mac)
  assert.equal(JSON.stringify([...call.headers]).includes(f.env.SHOP_FULFILLMENT_SECRET), false)
  const simple = await order(t, { answer: 'buyer@example.com' })
  await simple.next()
  assert.equal(simple.calls[0].data.answer, 'buyer@example.com')
  assert.equal('answers' in simple.calls[0].data, false)
})

test('retries use one idempotency key, stop at the cap, and a manual retry makes only one attempt', async (t) => {
  const f = await order(t, { answer: '中文' })
  f.send = () => {
    if (f.calls.length % 2 === 1) throw new Error('private failure')
    return new Response('private failure', { status: f.calls.length === 2 ? 429 : 503 })
  }
  for (const delay of [60_000, 300_000, 900_000, 3_600_000]) {
    assert.equal(await f.next(), true)
    assert.deepEqual(await f.status(), {
      apiStatus: 'retrying', apiAttempts: f.calls.length, apiNext: f.ctx.clock() + delay, apiIssue: 'unavailable',
    })
    await assert.rejects(f.retry(), conflict)
    f.step(delay - 1)
    assert.equal(await f.next(), false)
    assert.equal(await f.work(), false)
    f.step(1)
  }
  assert.equal(await f.work(), true)
  assert.equal(f.calls.length, 5)
  assert.deepEqual(await f.status(), {
    apiStatus: 'attention', apiAttempts: 5, apiNext: null, apiIssue: 'retry_limit',
  })
  assert.equal(await f.result(), null)
  assert.equal((await one(f.db, 'SELECT state FROM orders')).state, 'paid')
  f.step(86_400_000)
  assert.equal(await f.next(), false)
  assert.equal((await f.retry()).apiStatus, 'attention')
  assert.equal(await f.next(), false)
  f.send = () => Response.json({ orderId: f.orderId, content: 'original receipt' })
  assert.equal((await f.retry()).apiStatus, 'delivered')
  assert.equal(await f.result(), 'original receipt')
  assert.equal(f.calls.length, 7)
  assert.equal(new Set(f.calls.map(({ body }) => body)).size, 1)
  assert.deepEqual([...new Set(f.calls.map(({ headers }) => headers.get('idempotency-key')))], [f.orderId])
  assert.notEqual(f.calls[0].headers.get('x-cloudshop-signature'), f.calls[1].headers.get('x-cloudshop-signature'))
})

test('an endpoint or credential change stops delivery without disclosing any order data', async (t) => {
  const f = await order(t, { answer: 'buyer@example.com' })
  const original = { ...f.env }
  f.env.SHOP_FULFILLMENT_URL = 'https://elsewhere.example.com/v1/issue'
  assert.equal(await f.next(), true)
  assert.deepEqual(await f.status(), { apiStatus: 'attention', apiAttempts: 0, apiNext: null, apiIssue: 'configuration' })
  await assert.rejects(f.retry(), unavailable)
  f.env.SHOP_FULFILLMENT_URL = original.SHOP_FULFILLMENT_URL
  f.env.SHOP_FULFILLMENT_SECRET = id() + id()
  await assert.rejects(f.retry(), unavailable)
  f.env.SHOP_FULFILLMENT_SECRET = undefined
  await assert.rejects(f.retry(), unavailable)
  assert.equal(f.calls.length, 0)
  Object.assign(f.env, original)
  assert.equal(await f.next(), false)
  assert.equal((await f.retry()).apiStatus, 'delivered')
  assert.equal(f.calls.length, 1)
})

test('invalid or ambiguous provider responses are never released or automatically retried', async (t) => {
  const f = await order(t)
  const valid = { orderId: f.orderId, content: 'private failure' }
  const cases = [
    () => new Response('private failure', { status: 302, headers: { location: 'https://other.example.com/' } }),
    () => new Response('private failure', { status: 401 }),
    () => Response.json(valid, { status: 202 }),
    () => Response.json({ ...valid, orderId: id('o_') }),
    () => Response.json({ ...valid, error: 'private failure' }),
    () => Response.json({ ...valid, content: '  ' }),
    () => Response.json({ ...valid, content: '\u0000private failure' }),
    () => Response.json({ ...valid, content: 'a'.repeat(2001) }),
    () => Response.json({ ...valid, content: 5 }),
    () => new Response(JSON.stringify(valid)),
    () => new Response('{', { headers: { 'content-type': 'application/json' } }),
    () => new Response(JSON.stringify(valid) + ' '.repeat(16_384), { headers: { 'content-type': 'application/json' } }),
    () => Response.json(valid, { headers: { 'content-length': '999999' } }),
    () => Object.defineProperty(Response.json(valid), 'redirected', { value: true }),
    () => Object.defineProperty(Response.json(valid), 'url', { value: 'https://other.example.com/' }),
  ]
  for (const [i, send] of cases.entries()) {
    f.send = send
    if (i === 0) await f.work()
    else await f.retry()
    assert.equal(f.calls.length, i + 1)
    assert.equal((await f.status()).apiStatus, 'attention')
    assert.equal(await f.result(), null)
    assert.equal(await f.next(), false)
    assert.equal(JSON.stringify(await one(f.db, 'SELECT * FROM digital_api_jobs')).includes('private failure'), false)
  }
  f.send = () => Response.json({ ...valid, content: '文'.repeat(2000) })
  assert.equal((await f.retry()).apiStatus, 'delivered')
})

test('parallel refreshes, alarms and merchant retries never share an active lease', async (t) => {
  const f = await order(t)
  const first = Promise.withResolvers()
  const wait = Promise.withResolvers()
  f.send = () => {
    first.resolve()
    return wait.promise
  }
  const active = f.work()
  await first.promise
  assert.deepEqual(await Promise.all([f.next(), f.work(), f.next()]), [false, false, false])
  await assert.rejects(f.retry(), conflict)
  assert.equal(f.calls.length, 1)
  f.step(60_001)
  f.send = () => Response.json({ orderId: f.orderId, content: 'new lease' })
  assert.equal(await f.next(), true)
  wait.resolve(Response.json({ orderId: f.orderId, content: 'stale lease' }))
  await active
  assert.equal(f.calls.length, 2)
  assert.equal(await f.result(), 'new lease')
  assert.equal((await f.status()).apiAttempts, 2)
  assert.equal((await one(f.db, 'SELECT sold FROM products')).sold, 1)
})

test('a lost lease on the last automatic attempt stops until the merchant reconciles the order', async (t) => {
  const f = await order(t)
  await run(f.db, "UPDATE digital_api_jobs SET status='retrying',lease='lost',attempts=5")
  await f.next()
  assert.deepEqual(await f.status(), { apiStatus: 'attention', apiAttempts: 5, apiNext: null, apiIssue: 'retry_limit' })
  assert.equal(f.calls.length, 0)
  assert.equal((await f.retry()).apiStatus, 'delivered')
})

test('the timeout covers a stalled response body, aborting the request and scheduling a retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await order(t)
  const read = Promise.withResolvers()
  f.send = ({ signal }) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(new Error('aborted')))
    },
    pull() { read.resolve() },
  }), { headers: { 'content-type': 'application/json' } })
  const active = f.work()
  await read.promise
  t.mock.timers.tick(10_000)
  await active
  assert.equal(f.calls[0].signal.aborted, true)
  assert.equal((await f.status()).apiStatus, 'retrying')
  assert.equal((await f.status()).apiNext, f.ctx.clock() + 60_000)
  assert.equal(await f.result(), null)
})

test('a failed order transition rolls back ciphertext, queue completion, and stock in one transaction', async (t) => {
  const f = await order(t)
  await run(f.db, `CREATE TRIGGER test_block_delivery BEFORE UPDATE OF state ON orders WHEN NEW.state='delivered'
    AND (SELECT attempts FROM digital_api_jobs WHERE order_id=NEW.id)=1
    BEGIN SELECT RAISE(ABORT,'simulated failure'); END`)
  await f.work()
  assert.equal((await f.status()).apiStatus, 'retrying')
  assert.equal(await f.result(), null)
  assert.equal((await one(f.db, 'SELECT state FROM orders')).state, 'paid')
  assert.equal((await one(f.db, 'SELECT sold FROM products')).sold, 0)
  f.step(60_000)
  await f.next()
  assert.equal((await f.status()).apiStatus, 'delivered')
  assert.equal((await one(f.db, 'SELECT sold FROM products')).sold, 1)
  assert.equal(f.calls[0].body, f.calls[1].body)
})

test('expired, altered and undecipherable orders never leave the store', async (t) => {
  const expired = await order(t)
  expired.step(WEEK)
  await expired.next()
  assert.equal((await expired.status()).apiIssue, 'expired')
  await assert.rejects(expired.retry(), { status: 409, code: 'delivery_expired' })
  assert.equal(expired.calls.length, 0)
  const invalid = await order(t)
  await run(invalid.db, "UPDATE orders SET state='review'")
  await invalid.next()
  assert.equal((await invalid.status()).apiIssue, 'invalid_order')
  assert.equal(invalid.calls.length, 0)
  const damaged = await order(t, { answer: 'buyer@example.com' })
  await run(damaged.db, "UPDATE manual_orders SET answer='damaged'")
  await damaged.work()
  assert.equal((await damaged.status()).apiIssue, 'invalid_order')
  assert.equal(damaged.calls.length, 0)
})

test('eligibility is checked again after a response crosses the seven-day deadline', async (t) => {
  const f = await order(t)
  f.step(WEEK - 1)
  f.send = () => {
    f.step(1)
    return Response.json({ orderId: f.orderId, content: 'late receipt' })
  }
  await f.work()
  assert.equal(f.calls.length, 1)
  assert.equal((await f.status()).apiIssue, 'expired')
  assert.equal(await f.result(), null)
  assert.equal((await one(f.db, 'SELECT state FROM orders')).state, 'paid')
})

test('the documented Worker authenticates raw bodies and returns one original receipt after a lost reply', async (t) => {
  const markdown = await readFile(new URL('../docs/digital-api.md', import.meta.url), 'utf8')
  const code = /```js\n([\s\S]+?)\n```/.exec(markdown)[1]
  const schema = /```sql\n([\s\S]+?)\n```/.exec(markdown)[1]
  const receiver = (await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))).default
  const f = await order(t, { answer: '中文' })
  t.mock.method(Date, 'now', f.ctx.clock)
  const db = database()
  t.after(() => db.close())
  await run(db, schema)
  const env = { SHOP_FULFILLMENT_SECRET: f.env.SHOP_FULFILLMENT_SECRET, DELIVERIES: db }
  const send = ({ url, headers, body }) => receiver.fetch(new Request(url, { method: 'POST', headers, body }), env)
  let receipt
  f.send = async (request) => {
    const response = await send(request)
    receipt = await response.json()
    throw new Error('reply lost')
  }
  await f.work()
  assert.equal((await f.status()).apiStatus, 'retrying')
  assert.equal(receipt.orderId, f.orderId)
  assert.match(receipt.content, /^演示交付编号 /)
  const first = f.calls[0]
  const duplicates = await Promise.all([send(first), send(first)])
  for (const response of duplicates) assert.deepEqual(await response.json(), receipt)
  assert.equal((await send({ ...first, body: first.body + ' ' })).status, 401)
  assert.equal((await send({ ...first, body: 'x'.repeat(16_385) })).status, 400)
  const headers = new Headers(first.headers)
  headers.set('Idempotency-Key', id('o_'))
  assert.equal((await send({ ...first, headers })).status, 401)
  const signed = (changes) => {
    const body = JSON.stringify({ ...first.data, ...changes })
    const headers = new Headers(first.headers)
    const mac = createHmac('sha256', env.SHOP_FULFILLMENT_SECRET)
      .update(headers.get('x-cloudshop-timestamp') + '.' + f.orderId + '.' + body).digest('hex')
    headers.set('X-CloudShop-Signature', 'v1=' + mac)
    return send({ ...first, headers, body })
  }
  assert.equal((await signed({ orderId: id('o_') })).status, 422)
  assert.equal((await signed({ amount: '1.00' })).status, 422)
  assert.equal((await signed({ answer: 'English' })).status, 409)
  f.step(60_000)
  f.send = send
  await f.next()
  assert.equal(await f.result(), receipt.content)
  assert.equal((await one(db, 'SELECT count(*) AS n FROM api_receipts')).n, 1)
  assert.equal(JSON.stringify(await one(db, 'SELECT * FROM api_receipts')).includes('中文'), false)
  f.step(241_000)
  assert.equal((await send(first)).status, 401)
})

test('a lost operator retry is reconciled before any more requests, even below the automatic cap', async (t) => {
  const f = await order(t)
  assert.equal(await runApi(f.ctx, null), false)
  assert.equal(await nextApi({ ...f.ctx, demo: true }), false)
  f.send = () => new Response(null, { status: 400 })
  await f.work()
  assert.equal((await f.status()).apiStatus, 'attention')
  const sent = Promise.withResolvers()
  const late = Promise.withResolvers()
  f.send = () => {
    sent.resolve()
    return late.promise
  }
  const retry = f.retry()
  await sent.promise
  await assert.rejects(f.retry(), conflict)
  f.step(60_001)
  await f.next()
  assert.equal(f.calls.length, 2)
  assert.equal((await f.status()).apiStatus, 'attention')
  assert.equal((await f.status()).apiIssue, 'unavailable')
  late.resolve(Response.json({ orderId: f.orderId, content: 'late result' }))
  assert.equal((await retry).apiStatus, 'attention')
  assert.equal(await f.result(), null)
  f.send = () => Response.json({ orderId: f.orderId, content: 'original result' })
  assert.equal((await f.retry()).apiStatus, 'delivered')
  assert.equal(await f.result(), 'original result')
})

test('an order withdrawn during the request cannot accept a provider reply', async (t) => {
  const f = await order(t)
  f.send = async () => {
    await run(f.db, "UPDATE orders SET state='review'")
    return Response.json({ orderId: f.orderId, content: 'invalid result' })
  }
  await f.work()
  assert.equal((await f.status()).apiIssue, 'invalid_order')
  assert.equal(await f.result(), null)
  assert.equal((await one(f.db, 'SELECT sold FROM products')).sold, 0)
  await assert.rejects(f.retry(), conflict)
  assert.equal(f.calls.length, 1)
})

test('retail schema upgrades preserve the pending job, idempotency key and answer snapshot', async (t) => {
  const f = await order(t, { legacy: true, answer: '繁體中文' })
  f.send = () => new Response(null, { status: 503 })
  await f.next()
  const scheduled = await f.status()
  assert.equal(scheduled.apiStatus, 'retrying')
  await upgradeRetail(f.db, 'fixture')
  assert.deepEqual(await f.status(), scheduled)
  assert.equal(await f.next(), false)
  f.step(60_000)
  f.send = () => Response.json({ orderId: f.orderId, content: 'book receipt' })
  await f.next()
  assert.equal(f.calls[0].body, f.calls[1].body)
  assert.equal(f.calls[1].headers.get('idempotency-key'), f.orderId)
  assert.equal(await f.result(), 'book receipt')
})
