import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { catalogue, lookup, purchase, quote, supplierOrigin } from '../src/supply/index.js'
import { createSupplyFixture } from './supply-fixture.js'

const supplier = { origin: 'https://supply.example', key: 'offline-key', secret: 'offline-secret' }
const prefix = '/api/v1/upstream'
const order = { productId: '501', skuId: '62', orderId: 'shop_76-f03', currency: 'CNY', cost: '8.000000' }
const transaction = { ...order, remoteId: '241' }
const item = { product_id: 501, sku_id: 62, quantity: 1, unit_price: '8.00', total_price: '8.00' }
const fulfillment = { type: 'auto', status: 'delivered', payload: 'TEST-123' }
const wallet = { ok: true, currency: 'CNY', balance: '12.50', protocol_version: '1.0' }
const sku = {
  id: 62,
  price_amount: '8.00',
  sku_code: 'MONTH',
  is_active: true,
  stock_status: 'low_stock',
  stock_quantity: 4,
}
const product = {
  id: 501,
  title: { en: 'Example', 'zh-CN': '兑换码' },
  fulfillment_type: 'auto',
  is_active: true,
  manual_form_schema: {},
  skus: [sku],
  price_amount: '9.99',
  content: { en: 'hidden text' },
  images: ['https://localhost/private'],
}
const accepted = {
  ok: true,
  order_id: 241,
  order_no: 'UP-241',
  status: 'paid',
  currency: 'CNY',
  amount: '8.00',
}
const delivered = {
  ...accepted,
  items: [item],
  status: 'completed',
  fulfillment,
  refunded_amount: '0.00',
  refund_records: [],
}

function site(overrides = {}) {
  const calls = []
  const routes = {
    '/ping': wallet,
    '/products': { ok: true, total: 1, page: 1, page_size: 20, items: [product] },
    '/products/501': { ok: true, product },
    '/orders': accepted,
    '/orders/241': delivered,
    ...overrides,
  }
  const fetch = async (url, init) => {
    const path = new URL(url).pathname.slice(prefix.length)
    calls.push({ path, url, init })
    const answer = routes[path]
    if (typeof answer === 'function') return answer(url, init)
    return Response.json(answer)
  }
  return { calls, fetch }
}

function signCheck({ url, init }) {
  const { pathname, origin } = new URL(url)
  assert.equal(origin, supplier.origin)
  assert.ok(pathname.startsWith(prefix + '/'))
  const headers = new Headers(init.headers)
  assert.equal(headers.get('Dujiao-Next-Api-Key'), supplier.key)
  assert.equal(headers.get('cache-control'), 'no-store')
  const ts = headers.get('Dujiao-Next-Timestamp')
  assert.ok(Math.abs(Date.now() / 1000 - Number(ts)) <= 60)
  const digest = createHash('md5')
    .update(init.body ?? '')
    .digest('hex')
  const mac = createHmac('sha256', supplier.secret)
    .update([init.method, pathname, ts, digest].join('\n'))
    .digest('hex')
  assert.equal(headers.get('Dujiao-Next-Signature'), mac)
  assert.equal(init.redirect, 'manual')
  assert.equal(init.cache, 'no-store')
  assert.ok(!JSON.stringify({ url, init }).includes(supplier.secret))
}

test('supplier origin accepts canonical HTTPS DNS origins only', () => {
  assert.equal(supplierOrigin('HTTPS://API.Example.Com:443/'), 'https://api.example.com')
  const blocked = [
    'https://',
    'http://example.com',
    'https://a',
    'https://shop.local',
    'https://sub.localhost',
    'https://a.internal',
    'https://link.localdomain',
    'https://a.example:444/',
    'https://localhost:443',
    'https://169.254.169.254',
    'https://127.0.0.1',
    'https://127.1',
    'https://0177.1',
    'https://0x7f000001',
    'https://1.1.1.1',
    'https://2130706433',
    'https://[::1]',
    'https://127.0.0.1.nip.io',
    'https://u:p@supply.example',
    'https://u@supply.example',
    'https://a.example./',
    'https://a..example',
    'https://a.example/..',
    'https://a.example/./',
    'https://a.example/?',
    'https://a.example#',
    'https://a.example\\evil',
    'https://bad%2eexample',
    'https://\r\nfoo.example',
    NaN,
    null,
    {},
  ]
  for (const value of blocked) {
    assert.throws(() => supplierOrigin(value), { code: 'invalid_supplier_origin', retryable: false })
  }
})

test('invalid local input cannot issue a request, read errors are safe enums', async () => {
  const mock = site()
  for (const bad of [
    { key: 'bad\nheader' },
    { secret: '' },
    { secret: {} },
    { origin: 'https://127.0.0.1' },
  ]) {
    await assert.rejects(() => catalogue({ ...supplier, ...bad }, mock), {
      name: 'SupplyError',
      retryable: false,
    })
  }
  for (const page of ['2', -1, 0, 1.5, 100001]) {
    await assert.rejects(() => catalogue(supplier, { ...mock, page }), { code: 'invalid_page' })
  }
  for (const productId of ['001', '9007199254740993', '/orders', 1, '', '1?xx=y']) {
    await assert.rejects(() => quote(supplier, { ...order, productId }, mock), { code: 'invalid_product' })
  }
  for (const bad of [
    { skuId: '1e3' },
    { remoteId: '241' },
    { orderId: 'x'.repeat(65) },
    { quantity: 2 },
    { cost: 8 },
    { cost: '0' },
    { cost: '8e0' },
    { currency: '' },
  ]) {
    const result = await purchase(supplier, { ...order, ...bad }, mock)
    assert.equal(result.state, 'review')
  }
  const result = await lookup(supplier, { ...transaction, remoteId: '1/../orders' }, mock)
  assert.equal(result.reason, 'invalid_remote_id')
  assert.equal(mock.calls.length, 0)
})

test('catalogue handles pagination by product and exposes only active automatic SKU fields', async () => {
  const products = [
    {
      ...product,
      skus: [
        sku,
        { ...sku, id: 64, sku_code: 'YEAR', stock_quantity: -1, stock_status: 'unlimited' },
        { ...sku, id: 65, sku_code: 'WEEK', stock_quantity: 0, stock_status: 'out_of_stock' },
        { ...sku, id: 66, is_active: false },
        { ...sku, id: 67, price_amount: '0.00' },
      ],
    },
    { ...product, fulfillment_type: 'manual' },
    { ...product, is_active: false },
    { ...product, manual_form_schema: { fields: [{ required: true }] } },
  ]
  const mock = site({
    '/products': { ok: true, page: 2, page_size: 20, items: products, total: 47 },
  })
  const page = await catalogue(supplier, { ...mock, page: 2 })
  assert.equal(page.currency, 'CNY')
  assert.equal(page.balance, '12.50')
  assert.equal(page.page, 2)
  assert.equal(page.hasMore, true)
  assert.deepEqual(
    page.items.map((it) => [it.skuId, it.stock]),
    [
      ['62', 4],
      ['64', null],
      ['65', 0],
    ],
  )
  assert.deepEqual(page.items[0], {
    productId: '501',
    skuId: '62',
    name: '兑换码 · MONTH',
    stock: 4,
    price: '8.00',
    currency: 'CNY',
  })
  assert.equal(mock.calls.length, 2)
  mock.calls.forEach(signCheck)
  const productsCall = mock.calls.find((c) => c.path === '/products')
  assert.equal(productsCall.url, supplier.origin + prefix + '/products?page=2&page_size=20')
  assert.equal(productsCall.init.method, 'GET')
  const ping = mock.calls.find((c) => c.path === '/ping')
  assert.equal(ping.init.method, 'POST')
  assert.equal(ping.init.body, undefined)
})

test('catalogue and quote preserve decimal precision and optional balance', async () => {
  const fine = '9007199254740993.000000000000000007'
  const mock = site({
    '/ping': { ok: true, currency: 'usdt' },
    '/products/501': { ok: true, product: { ...product, skus: [{ ...sku, price_amount: fine }] } },
  })
  const page = await catalogue(supplier, mock)
  assert.equal(page.hasMore, false)
  assert.equal(page.balance, null)
  assert.equal(page.items[0].currency, 'USDT')
  const result = await quote(supplier, order, mock)
  assert.deepEqual(result, {
    productId: '501',
    skuId: '62',
    name: '兑换码',
    stock: 4,
    price: fine,
    currency: 'USDT',
    balance: null,
  })
})

test('quote rejects inconsistent catalogue fields and never substitutes product-level price', async () => {
  for (const change of [
    { id: 502 },
    { skus: [] },
    { skus: [sku, sku] },
    { currency: 'USD' },
    { title: null },
    { skus: [{ ...sku, price_amount: '1e5' }] },
    { skus: [{ ...sku, price_amount: -1 }] },
    { skus: [{ ...sku, stock_quantity: null }] },
    { skus: [{ ...sku, stock_quantity: -2 }] },
    { skus: [{ ...sku, stock_status: 'out_of_stock' }] },
    { skus: [{ ...sku, stock_quantity: 1.5 }] },
  ]) {
    const mock = site({ '/products/501': { ok: true, product: { ...product, ...change } } })
    await assert.rejects(() => quote(supplier, order, mock), { name: 'SupplyError', retryable: false })
  }
})

test('price, availability, currency and balance checks stop purchases before any debit', async () => {
  const cases = [
    [{ '/ping': { ...wallet, balance: null } }, 'balance_unknown'],
    [{ '/ping': { ...wallet, balance: '7.999999999999999999' } }, 'insufficient_balance'],
    [{ '/ping': { ...wallet, currency: 'USD' } }, 'currency_mismatch'],
    [{ '/products/501': { ok: true, product: { ...product, is_active: false } } }, 'sku_unavailable'],
    [
      { '/products/501': { ok: true, product: { ...product, fulfillment_type: 'manual' } } },
      'sku_unavailable',
    ],
    [
      {
        '/products/501': {
          ok: true,
          product: { ...product, skus: [{ ...sku, stock_quantity: 0, stock_status: 'out_of_stock' }] },
        },
      },
      'insufficient_stock',
    ],
    [
      {
        '/products/501': {
          ok: true,
          product: { ...product, skus: [{ ...sku, price_amount: '8.000000000000000001' }] },
        },
      },
      'price_changed',
    ],
  ]
  for (const [routes, reason] of cases) {
    const mock = site(routes)
    assert.deepEqual(await purchase(supplier, order, mock), { remoteId: '', state: 'review', reason })
    assert.equal(
      mock.calls.some((call) => call.path === '/orders'),
      false,
    )
  }
})

test('one signed order per purchase, payment waits for confirmed delivery, lookup is read-only', async () => {
  const mock = site()
  assert.deepEqual(await purchase(supplier, order, mock), { remoteId: '241', state: 'waiting' })
  const created = mock.calls.filter((call) => call.path === '/orders')
  assert.equal(created.length, 1)
  assert.equal(created[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(created[0].init.body), {
    sku_id: 62,
    quantity: 1,
    downstream_order_no: order.orderId,
    trace_id: order.orderId,
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await lookup(supplier, transaction, mock)
    assert.deepEqual(result, { remoteId: '241', state: 'delivered', code: 'TEST-123' })
  }
  mock.calls.forEach(signCheck)
  assert.deepEqual(
    mock.calls.slice(-3).map((c) => [c.init.method, c.path]),
    [
      ['POST', '/orders'],
      ['GET', '/orders/241'],
      ['GET', '/orders/241'],
    ],
  )
})

test('purchase does not resend on ambiguous write, rejection, canceled order or post-debit drift', async () => {
  const cases = [
    [
      () => {
        throw new Error('upstream-debit-unknown')
      },
      'purchase_uncertain',
      '',
    ],
    [() => new Response('opaque', { status: 502 }), 'purchase_uncertain', ''],
    [() => new Response('slow down', { status: 429 }), 'purchase_uncertain', ''],
    [
      () => Response.json({ ok: false, error_code: 'order_in_progress' }, { status: 409 }),
      'purchase_uncertain',
      '',
    ],
    [
      () => Response.json({ ok: false, error_code: 'insufficient_stock' }, { status: 409 }),
      'insufficient_stock',
      '',
    ],
    [{ ok: false, error_code: 'payment_failed', status: 'canceled', order_id: 562 }, 'payment_failed', '562'],
    [{ ...accepted, order_id: 'broken' }, 'purchase_uncertain', ''],
    [{ ...accepted, status: 'canceled' }, 'supplier_canceled', '241'],
    [{ ...accepted, amount: '8.01' }, 'amount_mismatch', '241'],
    [{ ...accepted, currency: 'USD' }, 'currency_mismatch', '241'],
    [{ ...accepted, status: 'pending_payment' }, 'unexpected_order_status', '241'],
  ]
  for (const [response, reason, remoteId] of cases) {
    const mock = site({ '/orders': response })
    assert.deepEqual(await purchase(supplier, order, mock), { state: 'review', remoteId, reason })
    assert.equal(mock.calls.filter((call) => call.path === '/orders').length, 1)
  }
})

test('read-only polling keeps remote ID on transient failures, never treats a paid status as delivery', async () => {
  for (const answer of [
    accepted,
    { ...delivered, status: 'fulfilling' },
    () => new Response(null, { status: 429 }),
    () => new Response(null, { status: 503 }),
    () => {
      throw new Error('lost')
    },
  ]) {
    const mock = site({ '/orders/241': answer })
    const result = await lookup(supplier, transaction, mock)
    assert.equal(result.state, 'waiting')
    assert.equal(result.remoteId, '241')
    assert.equal(result.code, undefined)
    assert.deepEqual(
      mock.calls.map((c) => c.path),
      ['/orders/241'],
    )
  }
})

test('mismatched, partial, manual, multi-line and refunded deliveries never expose a code', async () => {
  for (const change of [
    { order_id: 42 },
    { amount: '9' },
    { currency: 'USDT' },
    { downstream_order_no: 'another-order' },
    { items: [item, item] },
    { items: [{ ...item, quantity: 2 }] },
    { items: [{ ...item, sku_id: 61 }] },
    { items: [{ ...item, product_id: 502 }] },
    { items: [{ ...item, total_price: '9.00' }] },
    { status: 'partially_delivered' },
    { status: 'canceled' },
    { status: 'refunded' },
    { status: 'partially_refunded' },
    { refunded_amount: '0.01' },
    { refund_records: [{}] },
    { status: 'unknown' },
    { fulfillment: null },
    { fulfillment: { ...fulfillment, status: 'pending' } },
    { fulfillment: { ...fulfillment, type: 'manual' } },
    ...['', '  ', 'x'.repeat(501), 'first\nsecond', '\r', '\u0000', 'x\u2028y'].map((payload) => ({
      fulfillment: { ...fulfillment, payload },
    })),
  ]) {
    const mock = site({ '/orders/241': { ...delivered, ...change } })
    const result = await lookup(supplier, transaction, mock)
    assert.equal(result.state, 'review')
    assert.equal(result.code, undefined)
    assert.ok(!JSON.stringify(result).includes('TEST-123'))
  }
})

test('redirects, excessive bytes and invalid UTF-8 fail closed; errors expose no raw upstream text or credentials', async () => {
  const cases = [
    [() => Response.redirect('https://localhost/admin', 307), 'supplier_redirect', false],
    [
      () => new Response('{', { headers: { 'content-length': '90000' } }),
      'supplier_response_too_large',
      false,
    ],
    [() => new Response('密'.repeat(12000)), 'supplier_response_too_large', false],
    [() => new Response(new Uint8Array([0xc0, 0xff])), 'invalid_supplier_response', false],
    [
      () => Response.json({ ok: false, error_code: supplier.secret, error_message: supplier.key }),
      'supplier_rejected',
      false,
    ],
    [() => new Response(supplier.secret, { status: 401 }), 'supplier_auth_failed', false],
    [
      () => {
        throw new Error(supplier.secret)
      },
      'supplier_unavailable',
      true,
    ],
  ]
  for (const [response, code, retryable] of cases) {
    const mock = site({ '/ping': response })
    await assert.rejects(
      () => catalogue(supplier, mock),
      (err) => {
        assert.equal(err.code, code)
        assert.equal(err.retryable, retryable)
        assert.equal(err.message, code)
        assert.ok(!JSON.stringify(err).includes('offline-'))
        return true
      },
    )
    assert.ok(
      mock.calls.every((c) => c.url.startsWith(supplier.origin + prefix) && c.init.redirect === 'manual'),
    )
  }
})

test('timeout covers pending response and stalled body, no automatic recovery POST', async () => {
  const stalled = () => new Promise(() => {})
  const mock = site({ '/orders': stalled })
  const result = await purchase(supplier, order, { ...mock, timeoutMs: 40 })
  assert.deepEqual(result, { remoteId: '', state: 'review', reason: 'purchase_uncertain' })
  assert.equal(mock.calls.filter((c) => c.path === '/orders').length, 1)
  assert.equal(mock.calls.at(-1).init.signal.aborted, true)
  let canceled = false
  const waiting = site({
    '/orders/241': () =>
      new Response(
        new ReadableStream({
          cancel() {
            canceled = true
          },
        }),
      ),
  })
  const status = await lookup(supplier, transaction, { ...waiting, timeoutMs: 40 })
  assert.deepEqual(status, { remoteId: '241', state: 'waiting', reason: 'supplier_timeout' })
  assert.equal(waiting.calls[0].init.signal.aborted, true)
  assert.ok(canceled)
})

test('offline supplier verifies authentication, debits once and keeps one order after an identical replay', async () => {
  const fx = createSupplyFixture({ currency: 'USD', balance: '15', price: '2.99', stock: 2 })
  const unauthenticated = await fx.fetch(fx.supplier.origin + prefix + '/ping', { method: 'POST' })
  assert.equal(unauthenticated.status, 401)
  const page = await catalogue(fx.supplier, fx)
  assert.deepEqual(page.items, [fx.item])
  const input = { ...fx.item, cost: fx.item.price, orderId: 'fixture_001' }
  let captured
  const fetch = async (url, init) => {
    if (url.endsWith('/orders')) captured = new Request(url, init)
    return fx.fetch(url, init)
  }
  const pending = await purchase(fx.supplier, input, { fetch })
  assert.deepEqual(pending, { state: 'waiting', remoteId: '241' })
  assert.equal(fx.calls.filter((c) => c.path === '/orders').length, 1)
  const replay = await (await fx.fetch(captured)).json()
  assert.equal(replay.order_id, 241)
  assert.equal(fx.orders.size, 1)
  assert.equal(fx.balance, '12.01')
  assert.equal(fx.item.stock, 1)
  const saved = { ...input, remoteId: pending.remoteId }
  assert.deepEqual(await purchase(fx.supplier, saved, fx), {
    state: 'review',
    remoteId: '241',
    reason: 'already_submitted',
  })
  assert.deepEqual(await lookup(fx.supplier, saved, fx), {
    state: 'delivered',
    remoteId: '241',
    code: fx.code,
  })
  const second = await purchase(fx.supplier, { ...input, orderId: 'fixture_002' }, fx)
  assert.equal(second.remoteId, '242')
  assert.notEqual(fx.orders.get('fixture_002').code, fx.code)
  assert.equal(fx.balance, '9.02')
  assert.equal(fx.item.stock, 0)
  const unavailable = await purchase(fx.supplier, { ...input, orderId: 'fixture_003' }, fx)
  assert.equal(unavailable.reason, 'insufficient_stock')
  assert.equal(fx.orders.size, 2)
})

test('imported labels are plain, fit the shop name field and keep SKU distinction', async () => {
  const mock = site({
    '/products': {
      ok: true,
      page: 1,
      page_size: 20,
      total: 1,
      items: [
        {
          ...product,
          title: { en: '<b>\u202e' + '🌱'.repeat(100) + '</b>' },
          skus: [sku, { ...sku, id: 99, sku_code: 'YEAR' }],
        },
      ],
    },
  })
  const { items } = await catalogue(supplier, mock)
  for (const { name } of items) {
    assert.ok(name.length <= 80)
    assert.equal(name.isWellFormed(), true)
    assert.doesNotMatch(name, /[<>\u202e]/u)
  }
  assert.notEqual(items[0].name, items[1].name)
})
