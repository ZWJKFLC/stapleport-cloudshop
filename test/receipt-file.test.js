import test from 'node:test'
import assert from 'node:assert/strict'
import { BASKET, WEEK } from '../public/store/model.js'
import { requestQuote } from '../public/store/api.js'
import { exportReceipt, readReceiptFile, validPassphrase } from '../public/store/receipt-file.js'
import { findReceipt, loadOrder, placeOrder, receipts, restoreReceipt, unfinished } from '../public/store/receipts.js'

const origin = 'https://store.example'
const passphrase = '小店本地测试 77–receipt'
const createdAt = Date.now() - 30_000
const identity = {
  id: 'o_' + '1'.repeat(32),
  productId: 'p_' + '2'.repeat(32),
  proof: 'wc_' + 'a'.repeat(64),
  createdAt,
  accessUntil: createdAt + WEEK,
}
const record = { ...identity, state: 'pending' }
const privateFields = {
  delivery: 'merchant answer',
  answer: 'buyer input',
  instructions: 'product instructions',
  codes: ['never-in-a-receipt'],
  ticket: { messages: [{ body: 'support text' }] },
  address: '0x' + '1'.repeat(40),
}
const { proof, ...publicOrder } = record
const order = { ...publicOrder, ...privateFields, state: 'delivered' }
const file = (text) => new Blob([text], { type: 'application/json' })

function browser(t, answer) {
  const entries = new Map()
  const storage = {
    get length() {
      return entries.size
    },
    key: (index) => [...entries.keys()][index],
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  }
  for (const [key, value] of Object.entries({ location: { origin }, localStorage: storage })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push({ path, options })
    if (!answer) assert.fail('unexpected request')
    return answer(path, options)
  })
  return { entries, storage, calls }
}

async function contents(envelope) {
  const material = await crypto.subtle.importKey('raw', Buffer.from(passphrase), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: Buffer.from(envelope.salt, 'base64'), iterations: 600_000 },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  )
  const raw = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: Buffer.from(envelope.iv, 'base64'),
      additionalData: Buffer.from('cloudshop-order:1'),
    },
    key,
    Buffer.from(envelope.ciphertext, 'base64'),
  )
  return JSON.parse(new TextDecoder().decode(raw))
}

test('portable order files encrypt only a single origin-bound receipt, with a fresh salt and IV', async (t) => {
  const { entries, calls } = browser(t)
  const text = await exportReceipt({ ...record, ...privateFields }, passphrase)
  const parsed = JSON.parse(text)
  const second = JSON.parse(await exportReceipt(record, passphrase))
  assert.deepEqual(Object.keys(parsed), ['format', 'version', 'salt', 'iv', 'ciphertext'])
  assert.equal(parsed.version, 1)
  assert.equal(Buffer.from(parsed.salt, 'base64').length, 16)
  assert.equal(Buffer.from(parsed.iv, 'base64').length, 12)
  for (const key of ['iv', 'salt', 'ciphertext']) assert.notEqual(parsed[key], second[key])
  assert.deepEqual(await contents(parsed), { origin, ...identity })
  for (const value of [identity.id, identity.productId, proof, origin, passphrase, order.codes[0]]) {
    assert.ok(!text.includes(value))
  }
  assert.deepEqual(await readReceiptFile(file(text), passphrase, identity.id), identity)
  assert.equal(calls.length, 0)
  assert.equal(entries.size, 0)
})

test('malformed input, invalid passwords, drafts, damaged files and unsupported versions fail locally', async (t) => {
  const { entries, calls } = browser(t)
  for (const password of ['', 'short', '   too short   ', 'a'.repeat(129), 'a'.repeat(14) + '\n', null]) {
    assert.equal(validPassphrase(password), false)
    await assert.rejects(exportReceipt(record, password), { code: 'file_password' })
  }
  for (const changes of [
    { id: null },
    { id: '../other' },
    { productId: '' },
    { proof: 'bad' },
    { createdAt: 1.5 },
    { accessUntil: identity.accessUntil + 1 },
    { createdAt: createdAt + WEEK, accessUntil: createdAt + WEEK * 2 },
  ]) {
    await assert.rejects(exportReceipt({ ...record, ...changes }, passphrase), { code: 'file_invalid' })
  }
  const text = await exportReceipt(record, passphrase)
  const envelope = JSON.parse(text)
  for (const changes of [
    { salt: 'A' },
    { salt: [] },
    { iv: '***' },
    { ciphertext: null },
    { ciphertext: 'AA==' },
    { proof },
    { iterations: 1 },
    { format: 'unknown' },
  ]) {
    const input = file(JSON.stringify({ ...envelope, ...changes }))
    await assert.rejects(restoreReceipt(input, passphrase), { code: 'file_invalid' })
  }
  for (const bad of [null, '', '{', 'null', '[]', 'a'.repeat(4097), '{"version":1,' + text.slice(1)]) {
    await assert.rejects(restoreReceipt(file(bad), passphrase), { code: 'file_invalid' })
  }
  const newer = file(JSON.stringify({ ...envelope, version: 2 }))
  await assert.rejects(restoreReceipt(newer, passphrase), { code: 'file_version' })
  const changed = Buffer.from(envelope.ciphertext, 'base64')
  changed[0] ^= 1
  const damaged = file(JSON.stringify({ ...envelope, ciphertext: changed.toString('base64') }))
  await assert.rejects(restoreReceipt(damaged, passphrase), { code: 'file_decrypt' })
  await assert.rejects(restoreReceipt(file(text), passphrase + 'wrong'), { code: 'file_decrypt' })
  assert.equal(entries.size, 0)
  assert.equal(calls.length, 0)
})

test('wrong origin, order, insecure site or expired access cannot start a lookup', async (t) => {
  const { entries, calls } = browser(t)
  const backup = file(await exportReceipt(record, passphrase))
  location.origin = origin + ':444'
  await assert.rejects(restoreReceipt(backup, passphrase), { code: 'file_origin' })
  location.origin = 'http://store.example'
  await assert.rejects(restoreReceipt(backup, passphrase), { code: 'file_device' })
  location.origin = origin
  await assert.rejects(restoreReceipt(backup, passphrase, 'o_other'), { code: 'file_order' })
  t.mock.method(Date, 'now', () => identity.accessUntil)
  await assert.rejects(restoreReceipt(backup, passphrase), { code: 'file_expired' })
  await assert.rejects(exportReceipt(record, passphrase), { code: 'file_expired' })
  assert.equal(entries.size, 0)
  assert.equal(calls.length, 0)
})

test('restore verifies only through the original GET, then saves just the receipt and live state', async (t) => {
  const { entries, calls } = browser(t, () => {
    assert.equal(entries.size, 0)
    return Response.json({ order })
  })
  const backup = file(await exportReceipt(record, passphrase))
  assert.deepEqual(await restoreReceipt(backup, passphrase), { stored: true, id: record.id })
  assert.equal(calls.length, 1)
  const { path, options } = calls[0]
  assert.equal(path, '/api/order')
  assert.equal(options.method, 'GET')
  assert.equal(options.headers.Authorization, 'Bearer ' + proof)
  assert.equal(options.body, undefined)
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.redirect, 'error')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.referrerPolicy, 'no-referrer')
  assert.ok(!JSON.stringify(options).includes(passphrase))
  assert.deepEqual(receipts(), [{ ...identity, state: 'delivered' }])
})

test('failed checks never overwrite an existing local receipt', async (t) => {
  let reply
  const { entries, calls } = browser(t, () => reply())
  const key = 'cloudshop:buyer:v1:order:' + record.id
  const saved = JSON.stringify({ ...record, proof: 'wc_' + 'b'.repeat(64) })
  entries.set(key, saved)
  const backup = file(await exportReceipt(record, passphrase))
  for (const changes of [
    { id: 'o_other' },
    { productId: 'p_other' },
    { state: 'unknown' },
    { createdAt: createdAt - 10 },
    { accessUntil: identity.accessUntil + 1 },
  ]) {
    reply = () => Response.json({ order: { ...order, ...changes } })
    await assert.rejects(restoreReceipt(backup, passphrase), { code: 'mismatch' })
  }
  for (const status of [404, 503]) {
    const error = status === 404 ? 'not_found' : 'setup_required'
    reply = () => Response.json({ error }, { status })
    await assert.rejects(restoreReceipt(backup, passphrase), { code: error })
  }
  reply = () => { throw new TypeError('no network') }
  await assert.rejects(restoreReceipt(backup, passphrase), TypeError)
  assert.equal(calls.length, 8)
  assert.deepEqual([...entries], [[key, saved]])
})

test('disabled browser storage keeps only a verified in-page order with no background saving', async (t) => {
  const { storage, entries } = browser(t, () => Response.json({ order }))
  const backup = file(await exportReceipt(record, passphrase))
  for (const failure of ['blocked', 'silent']) {
    storage.setItem = () => {
      if (failure === 'blocked') throw new Error('denied')
    }
    const result = await restoreReceipt(backup, passphrase)
    assert.equal(result.stored, false)
    assert.equal(result.order.id, identity.id)
    assert.equal(result.receipt.proof, proof)
    storage.setItem = (key, text) => entries.set(key, text)
    await loadOrder({ ...result.receipt, state: 'paid' }, 'read', undefined, false)
    assert.equal(entries.size, 0)
  }
})

test('checkout forwards only quote and answer fields, discarding rejected drafts and private data', async (t) => {
  let rejected = 'invalid_answer'
  const { calls, entries } = browser(t, () => rejected
    ? Response.json({ error: rejected }, { status: 400 })
    : Response.json({ order }))
  const input = {
    productId: record.productId,
    price: '4.99',
    quantity: 3,
    expectedAmount: '13.00',
    answer: 'buyer input',
    version: 4,
  }
  for (rejected of ['invalid_answer', 'quantity_limit']) {
    await assert.rejects(placeOrder(input), { code: rejected })
    assert.deepEqual(receipts(), [])
  }
  rejected = null
  await placeOrder({ ...input, delivery: 'extra', state: 'paid' })
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), input)
  assert.deepEqual(Object.keys(findReceipt(order.id)).sort(), Object.keys(record).sort())
  assert.ok(!JSON.stringify([...entries]).includes(input.answer))
})

test('a file exported before payment reopens the same fulfilled order in an isolated local shop', async (t) => {
  const { store, merchant, local, purchase } = await import('./shop-fixture.js')
  const shop = await store(t)
  const product = local({
    fulfillment: 'manual',
    group: 'Guides',
    variant: 'English',
    codes: [],
    instructions: privateFields.instructions,
    prompt: 'Which edition?',
  })
  const { id } = await shop.open(merchant({ firstProduct: product }))
  const { entries, calls } = browser(t, (path, options) =>
    shop.request(path, options.body && JSON.parse(options.body), options.headers.Authorization.slice(7)),
  )
  const original = await placeOrder(purchase(id, { answer: privateFields.answer }))
  const initial = findReceipt(original.id)
  const backup = file(await exportReceipt(initial, passphrase))
  entries.clear()
  shop.sim.fund(original.address)
  shop.sim.step()
  assert.equal((await shop.refresh(initial.proof)).state, 'paid')
  await shop.admin('orders/' + original.id + '/deliver', { key: shop.key, content: privateFields.delivery })
  assert.deepEqual(await restoreReceipt(backup, passphrase), { stored: true, id: original.id })
  const restored = findReceipt(original.id)
  assert.deepEqual(restored, { ...initial, state: 'delivered' })
  const result = await loadOrder(restored)
  assert.deepEqual(result.codes, [])
  for (const key of ['delivery', 'instructions', 'answer']) {
    assert.equal(result[key], privateFields[key])
    assert.ok(!JSON.stringify([...entries]).includes(result[key]))
  }
  assert.equal(result.variant, product.variant)
  assert.deepEqual(calls.map((call) => call.path), ['/api/orders', '/api/order', '/api/order'])
  shop.sim.step(WEEK)
  await assert.rejects(restoreReceipt(backup, passphrase), { code: 'not_found' })
})

const basket = {
  productId: BASKET,
  items: [
    { productId: identity.productId, quantity: 2, price: '5', version: 5 },
    { productId: 'p_' + '3'.repeat(32), quantity: 1, price: '7', version: 7 },
  ],
  coupon: 'BASKET-TEST',
  expectedAmount: '14',
}

function basketOrder(delivered = false) {
  const items = basket.items.map(({ productId, quantity, price }, index) => ({
    productId,
    quantity,
    price,
    name: 'Product ' + index,
    variant: 'Variant ' + index,
    amount: index ? '7' : '8',
    codes: delivered ? Array.from({ length: quantity }, (_, i) => 'local-code-' + index + '-' + i) : [],
    ...(delivered && { instructions: 'Guide for item ' + index }),
  }))
  return {
    ...publicOrder,
    productId: BASKET,
    name: 'Combined order',
    fulfillment: 'auto',
    quantity: 1,
    price: '17',
    unitPrice: '15',
    tierDiscount: '2',
    couponDiscount: '1',
    discount: '3',
    amount: '14',
    received: delivered ? '14' : '0',
    state: delivered ? 'delivered' : 'pending',
    items,
    codes: items.flatMap((item) => item.codes),
  }
}

test('basket creation accepts only a valid multi-product quote and clears a rejected draft', async (t) => {
  const { entries, calls } = browser(t, () => Response.json({ error: 'basket_unavailable' }, { status: 409 }))
  const [a, b] = basket.items
  for (const items of [
    undefined, [], [a], [a, a], [a, { ...b, quantity: 9 }], [a, { ...b, price: '0' }],
    [a, { ...b, version: null }], [a, { ...b, productId: BASKET }],
  ]) {
    assert.throws(() => placeOrder({ ...basket, items }), { code: 'bad_request' })
  }
  for (const expectedAmount of [undefined, -1, '', '0', '-1', '14.0000001']) {
    assert.throws(() => placeOrder({ ...basket, expectedAmount }), { code: 'bad_request' })
  }
  assert.equal(calls.length, 0)
  assert.equal(entries.size, 0)
  await assert.rejects(placeOrder(basket), { code: 'basket_unavailable' })
  assert.equal(calls.length, 1)
  assert.equal(entries.size, 0)
})

test('a basket retains only its proof across offline retries, concurrent checkout and unfinished resumption', async (t) => {
  let online = false
  const { entries, calls } = browser(t, (path) => {
    if (!online) throw new TypeError('offline')
    if (path === '/api/order') return Response.json({ error: 'not_found' }, { status: 404 })
    return Response.json({ order: basketOrder() })
  })
  const input = {
    ...basket,
    price: '1',
    version: 99,
    answer: 'private data',
    items: basket.items.map((item) => ({ ...item, ...privateFields, amount: '1' })),
  }
  const first = placeOrder(input)
  assert.equal(placeOrder(basket), first)
  input.items[0].quantity = 3
  await assert.rejects(first, TypeError)
  const draft = unfinished(BASKET)
  assert.equal(draft.id, null)
  assert.equal(unfinished(identity.productId), undefined)
  assert.equal(entries.size, 1)
  assert.deepEqual(JSON.parse(calls[0].options.body), basket)
  online = true
  const order = await placeOrder(basket)
  assert.equal(unfinished(BASKET).id, order.id)
  assert.equal((await placeOrder(basket)).id, order.id)
  assert.deepEqual(calls.map(({ path }) => path), ['/api/orders', '/api/order', '/api/order', '/api/orders'])
  assert.ok(calls.every(({ options }) => options.headers.Authorization === 'Bearer ' + draft.proof))
  assert.deepEqual(JSON.parse(calls[3].options.body), basket)
  assert.equal(entries.size, 1)
  assert.deepEqual(findReceipt(order.id), { ...record, productId: BASKET, proof: draft.proof })
})

test('a changed basket response keeps the draft without falling back to an unbound lookup', async (t) => {
  const order = basketOrder()
  order.items[0].productId = 'p_' + '7'.repeat(32)
  const { calls } = browser(t, () => Response.json({ order }))
  await assert.rejects(placeOrder(basket), { code: 'mismatch' })
  assert.deepEqual(calls.map(({ path }) => path), ['/api/orders'])
  assert.equal(unfinished(BASKET).id, null)
  assert.equal(findReceipt(order.id), null)
})

test('a single encrypted basket receipt restores all fulfilled lines with no item data stored', async (t) => {
  const { calls, entries } = browser(t, (path) =>
    Response.json({ order: basketOrder(path === '/api/order') }),
  )
  const order = await placeOrder(basket)
  const original = findReceipt(order.id)
  const backup = file(await exportReceipt({ ...original, ...basketOrder(true) }, passphrase))
  const encrypted = await contents(JSON.parse(await backup.text()))
  assert.deepEqual(encrypted, { origin, ...identity, productId: BASKET, proof: original.proof })
  entries.clear()
  const key = 'cloudshop:buyer:v1:draft:' + BASKET
  entries.set(key, JSON.stringify({ ...original, id: null }))
  assert.deepEqual(await restoreReceipt(backup, passphrase, order.id), { stored: true, id: order.id })
  assert.equal(entries.has(key), false)
  const saved = findReceipt(order.id)
  assert.equal(unfinished(BASKET), undefined)
  assert.deepEqual(saved, { ...original, state: 'delivered' })
  assert.equal(entries.size, 1)
  const result = await loadOrder(saved)
  assert.equal(result.items.length, 2)
  assert.deepEqual(result.items.map((item) => item.codes.length), [2, 1])
  assert.deepEqual(result.codes, result.items.flatMap((item) => item.codes))
  assert.deepEqual(calls.map(({ path }) => path), ['/api/orders', '/api/order', '/api/order'])
})

test('a local basket keeps one invoice across a dropped response, checkout retry and cross-device delivery', async (t) => {
  const { store, merchant, local } = await import('./shop-fixture.js')
  const shop = await store(t)
  const first = local({
    name: 'Guide',
    variant: 'English',
    group: 'Guides',
    price: '5',
    codes: ['GUIDE-001', 'GUIDE-002'],
    instructions: 'Read the guide',
  })
  const second = local({
    name: 'Maps',
    price: '7',
    codes: ['MAP-001'],
    instructions: 'Import your map',
  })
  const a = await shop.open(merchant({ firstProduct: first }))
  const b = await shop.admin('product', second)
  await shop.admin('tiers', { productId: a.id, tiers: [{ quantity: 2, price: '4' }] })
  await shop.admin('coupon', { code: basket.coupon, discount: '1', limit: 1 })
  const { products } = await shop.data('/api/shop')
  const items = [a, b].map(({ id }, i) => {
    const { price, version } = products.find((item) => item.id === id)
    return { productId: id, price, version, quantity: i ? 1 : 2 }
  })
  let offline = false
  const { calls, entries } = browser(t, async (path, options) => {
    if (offline) throw new TypeError('offline')
    const response = await shop.request(
      path,
      options.body && JSON.parse(options.body),
      options.headers.Authorization?.slice(7),
    )
    if (path === '/api/orders') {
      assert.equal(response.status, 200)
      offline = true
      throw new TypeError('lost response')
    }
    return response
  })
  const terms = { productId: BASKET, items, coupon: basket.coupon }
  const quote = await requestQuote(terms)
  assert.equal(quote.amount, '14')
  const input = { ...terms, expectedAmount: quote.amount }
  await assert.rejects(placeOrder(input), TypeError)
  const draft = unfinished(BASKET)
  assert.equal(draft.id, null)
  offline = false
  const original = await placeOrder(input)
  assert.equal(original.items.length, 2)
  assert.ok(original.items.every((item) => !item.codes.length && !item.instructions))
  assert.equal(shop.sim.records.size, 1)
  assert.equal(calls.filter((call) => call.path === '/api/orders').length, 1)
  const saved = findReceipt(original.id)
  assert.equal(saved.proof, draft.proof)
  const backup = file(await exportReceipt(saved, passphrase))
  entries.clear()
  shop.sim.fund(original.address)
  shop.sim.step()
  assert.equal((await shop.refresh(saved.proof)).state, 'delivered')
  assert.deepEqual(await restoreReceipt(backup, passphrase), { stored: true, id: original.id })
  const restored = await loadOrder(findReceipt(original.id))
  assert.deepEqual(restored.items.map((item) => item.codes), [first.codes, second.codes])
  assert.deepEqual(restored.items.map((item) => item.instructions), [first.instructions, second.instructions])
  assert.deepEqual(restored.items.map((item) => item.amount), ['8', '7'])
  assert.equal(restored.items[0].variant, first.variant)
  assert.equal(entries.size, 1)
  assert.deepEqual(findReceipt(original.id), { ...saved, state: 'delivered' })
})
