import test from 'node:test'
import assert from 'node:assert/strict'
import { api, onUnauthorized } from '../public/admin/api.js'
import { message } from '../public/admin/values.js'

test('admin JSON uses only same-origin uncached requests with cookies and no redirects', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push({ url, ...opts })
    return Response.json(opts.method === 'GET' ? { shop: null } : { ok: true })
  })
  const key = 'admin_' + '8'.repeat(64)
  assert.deepEqual(await api('/dashboard'), { shop: null })
  await api('/login', { key })
  await api('/orders?filter=pending&cursor=123.o_1')
  await api('/orders/o_1/refresh', {})
  const [dash, login, orders, refresh] = calls
  assert.equal(dash.url, '/api/admin/dashboard')
  assert.equal(dash.method, 'GET')
  assert.equal(dash.body, undefined)
  assert.equal(login.url, '/api/admin/login')
  assert.equal(login.method, 'POST')
  assert.equal(login.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(login.body), { key })
  assert.equal(orders.url, '/api/admin/orders?filter=pending&cursor=123.o_1')
  assert.equal(refresh.url, '/api/admin/orders/o_1/refresh')
  assert.equal(refresh.body, '{}')
  for (const call of calls) {
    assert.equal(call.credentials, 'same-origin')
    assert.equal(call.mode, 'same-origin')
    assert.equal(call.referrerPolicy, 'same-origin')
    assert.equal(call.redirect, 'error')
    assert.equal(call.cache, 'no-store')
    assert.equal(call.signal instanceof AbortSignal, true)
    assert.equal(call.url.includes(key), false)
  }
})

test('unsafe path segments and POST query parameters are rejected before dispatch', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'))
  for (const path of [
    '//other.example/',
    'https://other.example',
    '/orders/../login',
    '/orders/%2e%2e/login',
    '/login#fragment',
    '/orders\\x',
    '/orders//x',
    '/login?key=test',
  ]) {
    await assert.rejects(api(path, {}), { code: 'bad_request' })
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('an expired merchant session returns to login while a rejected key keeps the existing form', async (t) => {
  const expire = t.mock.fn()
  onUnauthorized(expire)
  t.after(() => onUnauthorized(() => {}))
  t.mock.method(globalThis, 'fetch', async (url) =>
    url.endsWith('/login')
      ? Response.json({ error: 'invalid_key' }, { status: 403 })
      : new Response(null, { status: 401 }),
  )
  await assert.rejects(api('/login', { key: 'invalid' }), { code: 'invalid_key', status: 403 })
  assert.equal(expire.mock.callCount(), 0)
  await assert.rejects(api('/dashboard'), { code: 'unauthorized', status: 401 })
  assert.equal(expire.mock.callCount(), 1)
})

test('unknown writes never trigger automatic resubmission or expose technical error text', async (t) => {
  const responses = [
    () => {
      throw new Error('secret test data')
    },
    () => new Response('<html>secret test data</html>'),
    () => Response.json({ ok: false }),
    () => Response.json({ error: 'secret test data' }, { status: 500 }),
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses.shift()())
  for (let i = 0; i < 4; i++) {
    await assert.rejects(api('/product', { codes: ['test'] }), (error) => {
      if (i < 3) assert.equal(error.code, 'uncertain')
      assert.equal(message(error).includes('secret test data'), false)
      return true
    })
  }
  assert.equal(fetch.mock.callCount(), 4)
})
