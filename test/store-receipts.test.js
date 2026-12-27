import test from 'node:test'
import assert from 'node:assert/strict'
import { WEEK } from '../public/store/model.js'
import { requestOrder } from '../public/store/api.js'
import { placeOrder, receipts, findReceipt, unfinished, loadOrder } from '../public/store/receipts.js'

function fakeBrowser(t, answer) {
  const storage = new Map()
  const store = {
    get length() {
      return storage.size
    },
    key: (n) => [...storage.keys()][n],
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const auth = options.headers.Authorization
    const body = options.body === undefined ? undefined : JSON.parse(options.body)
    calls.push({ path, method: options.method, auth, body, options })
    return answer(path, options, body)
  })
  return { storage, calls, store }
}

const input = { productId: 'p_1', price: '4.99', quantity: 2, coupon: 'CUSTOMER' }
const createdAt = Date.now()
const order = {
  id: 'o_1',
  productId: input.productId,
  createdAt,
  accessUntil: createdAt + WEEK,
  state: 'pending',
  address: '0x' + 'a'.repeat(40),
  codes: ['code-for-customer'],
  ticket: { messages: [{ body: 'user message' }] },
}
const reply = (payload = order) => Response.json({ order: payload })
const error = (status, code) => Response.json({ error: code }, { status })

test('checkout persists the random bearer first and retains no coupon, code, address or ticket', async (t) => {
  let persisted
  const { calls, storage } = fakeBrowser(t, () => {
    persisted = receipts()[0]
    return reply()
  })
  await placeOrder({ ...input, address: 'client address', paid: true, cost: '1' })
  const receipt = findReceipt(order.id)
  assert.match(persisted.proof, /^wc_[a-f0-9]{64}$/)
  assert.equal(persisted.id, null)
  assert.equal(persisted.proof, receipt.proof)
  assert.equal(calls[0].auth, 'Bearer ' + persisted.proof)
  assert.deepEqual(calls[0].body, input)
  assert.equal(calls[0].path, '/api/orders')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json')
  assert.equal(storage.size, 1)
  assert.equal(unfinished(input.productId).id, order.id)
  const retained = JSON.stringify([...storage])
  for (const value of [order.address, order.codes[0], input.coupon, 'user message']) {
    assert.ok(!retained.includes(value))
  }
  await loadOrder(receipt)
  await loadOrder(receipt, 'check')
  await loadOrder(receipt, 'ticket', 'Hello')
  assert.deepEqual(
    calls.slice(1).map(({ path, method, body }) => [path, method, body]),
    [
      ['/api/order', 'GET', undefined],
      ['/api/order/refresh', 'POST', {}],
      ['/api/order/ticket', 'POST', { body: 'Hello' }],
    ],
  )
  for (const { options, path, auth, body } of calls) {
    assert.equal(options.mode, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(auth, calls[0].auth)
    assert.ok(!JSON.stringify({ path, body }).includes(receipt.proof))
    assert.ok(!JSON.stringify({ path, body }).includes(receipt.id))
  }
})

test('missing storage or silent write failure prevents sending any checkout', async (t) => {
  const { store, calls } = fakeBrowser(t, () => reply())
  store.setItem = () => {}
  await assert.rejects(placeOrder(input), { code: 'storage' })
  store.setItem = () => {
    throw new Error('quota')
  }
  await assert.rejects(placeOrder(input), { code: 'storage' })
  assert.equal(calls.length, 0)
})

test('a dropped create response immediately recovers via GET using the same proof', async (t) => {
  const { calls } = fakeBrowser(t, (path) => {
    if (path === '/api/orders') throw new TypeError('lost')
    return reply()
  })
  assert.equal((await placeOrder(input)).id, order.id)
  assert.deepEqual(
    calls.map((item) => item.path),
    ['/api/orders', '/api/order'],
  )
  assert.equal(calls[0].auth, calls[1].auth)
  assert.equal(findReceipt(order.id).proof, calls[0].auth.slice(7))
  assert.equal(receipts().length, 1)
})

test('a draft survives offline reload, checks the original order and reuses its proof', async (t) => {
  let online = false
  const { calls } = fakeBrowser(t, (path) => {
    if (!online) throw new TypeError('offline')
    return path === '/api/order' ? error(404, 'not_found') : reply()
  })
  await assert.rejects(placeOrder(input))
  const draft = unfinished(input.productId)
  assert.equal(draft.id, null)
  online = true
  assert.equal((await placeOrder(input)).id, order.id)
  assert.deepEqual(
    calls.map((item) => item.path),
    ['/api/orders', '/api/order', '/api/order', '/api/orders'],
  )
  assert.ok(calls.every((item) => item.auth === 'Bearer ' + draft.proof))
})

test('a failed promotion to saved order leaves the original proof available for recovery', async (t) => {
  const { store } = fakeBrowser(t, () => reply())
  const save = store.setItem
  store.setItem = (key, value) => {
    if (key.includes(':order:')) throw new Error('quota')
    save(key, value)
  }
  await assert.rejects(placeOrder(input), { code: 'storage' })
  const draft = receipts()[0]
  assert.equal(draft.id, null)
  store.setItem = save
  await loadOrder(draft)
  assert.equal(findReceipt(order.id).proof, draft.proof)
})

test('unfinished orders resume without another POST until a distinct purchase is explicit', async (t) => {
  let counter = 0
  const { calls } = fakeBrowser(t, () => reply({ ...order, id: 'o_' + ++counter }))
  const first = await placeOrder(input)
  assert.equal((await placeOrder(input)).id, first.id)
  assert.equal(calls.length, 1)
  const next = await placeOrder(input, first.id)
  assert.notEqual(next.id, first.id)
  assert.notEqual(calls[0].auth, calls[1].auth)
  assert.equal(receipts().length, 2)
})

test('concurrent submissions share the same request even if a caller changes quantity', async (t) => {
  const { calls } = fakeBrowser(t, () => reply())
  const result = await Promise.all([
    placeOrder(input),
    placeOrder({ ...input, quantity: 3 }),
    placeOrder(input),
  ])
  assert.deepEqual(
    result.map((item) => item.id),
    [order.id, order.id, order.id],
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.quantity, input.quantity)
  assert.equal(receipts().length, 1)
})

test('a server Telegram rejection cannot become a payment attempt or stale draft', async (t) => {
  const { calls } = fakeBrowser(t, () => error(403, 'open_in_browser'))
  await assert.rejects(placeOrder(input), { code: 'telegram_blocked' })
  assert.deepEqual(receipts(), [])
  assert.equal(calls.length, 1)
})

test('invalid coupons do not leave false orders, confirmation-sensitive states remain recoverable', async (t) => {
  let state = 'invalid_coupon'
  const { calls } = fakeBrowser(t, () =>
    state === 'invalid_coupon' ? error(400, state) : reply({ ...order, state }),
  )
  await assert.rejects(placeOrder(input), { code: 'invalid_coupon' })
  assert.deepEqual(receipts(), [])
  state = 'creating'
  await placeOrder(input)
  assert.equal(unfinished(input.productId).state, state)
  state = 'review'
  await loadOrder(findReceipt(order.id))
  assert.equal(unfinished(input.productId).state, state)
  state = 'delivered'
  await loadOrder(findReceipt(order.id))
  assert.equal(unfinished(input.productId), undefined)
  assert.equal(calls.length, 4)
})

test('malformed, swapped and expired receipts fail closed, an unrelated entry still works', async (t) => {
  const { storage, calls } = fakeBrowser(t, () => reply())
  await placeOrder(input)
  const receipt = findReceipt(order.id)
  const [key] = storage.keys()
  storage.set('unrelated', 'none')
  storage.set(key + 'x', JSON.stringify(receipt))
  storage.set(key + 'y', '{broken')
  assert.equal(receipts().length, 1)
  await assert.rejects(requestOrder({ ...receipt, proof: 'short' }), { code: 'missing' })
  assert.equal(calls.length, 1)
  await assert.rejects(requestOrder({ ...receipt, id: 'o_other' }), { code: 'mismatch' })
  await assert.rejects(requestOrder({ ...receipt, productId: 'p_other' }), { code: 'mismatch' })
  storage.set(
    key,
    JSON.stringify({ ...receipt, createdAt: createdAt - WEEK - 60_000, accessUntil: createdAt - 60_000 }),
  )
  assert.equal(findReceipt(order.id), null)
  assert.deepEqual(receipts(), [])
  assert.equal(storage.get('unrelated'), 'none')
})
