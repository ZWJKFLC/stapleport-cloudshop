import assert from 'node:assert/strict'
import test from 'node:test'
import { browser, Element } from './basket-browser-fixture.js'
import { getShop } from '../public/store/api.js'
import { eligible } from '../public/store/basket-store.js'
import { downloadFragment, downloadPage } from '../public/store/download-page.js'
import { maximum, validManualFields, WEEK } from '../public/store/model.js'
import { orderList, orderPage } from '../public/store/orders.js'
import { productPage } from '../public/store/product.js'
import { loadOrder, receipts } from '../public/store/receipts.js'
import { selectLanguage } from '../public/store/ui.js'

const productId = 'p_' + '1'.repeat(32)
const id = 'o_' + '2'.repeat(32)
const proof = 'wc_' + '3'.repeat(64)
const file = { name: '课件.mp3', size: 3 }
const createdAt = Date.now()
const receipt = { id, proof, productId, createdAt, accessUntil: createdAt + WEEK }
const shop = { open: true, name: '课程' }
const product = { id: productId, version: 3, name: '数字课程', description: '', price: '2', stock: null, maxQuantity: 1 }
const prompt = '帐号'
const fields = [{ label: prompt, type: 'text', required: true }]
const next = () => new Promise((resolve) => setImmediate(resolve))

function order(fulfillment, extra = {}) {
  return {
    id, productId, createdAt, accessUntil: receipt.accessUntil,
    name: product.name, price: '2', amount: '2', quantity: 1, discount: '0', received: '2',
    fulfillment, state: 'delivered', instructions: '请保存到本机', ...extra,
  }
}

function grant(expiresAt = Date.now() + 120_000) {
  const ticket = [id, 'f_' + '4'.repeat(32), expiresAt, '5'.repeat(64)].join('.')
  return { ...file, ticket, expiresAt, partSize: 262144, parts: 1 }
}

function binary() {
  return new Response(Uint8Array.from([73, 68, 51]), { headers: { 'Content-Type': 'application/octet-stream' } })
}

function mock(t, request) {
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const state = browser(t, { request })
  const doc = Object.assign(new EventTarget(), document)
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true })
  Object.assign(location, { pathname: '/', origin: 'https://store.example', hash: '' })
  const copies = []
  const saves = []
  const blobs = []
  const revoked = []
  function install(obj, key, descriptor) {
    const before = Object.getOwnPropertyDescriptor(obj, key)
    Object.defineProperty(obj, key, { configurable: true, ...descriptor })
    t.after(() => {
      if (before) Object.defineProperty(obj, key, before)
      else delete obj[key]
    })
  }
  install(navigator, 'clipboard', { value: { writeText: async (text) => copies.push(text) } })
  install(globalThis, 'history', {
    value: { replaceState: (_state, _title, path) => {
      assert.equal(path, location.pathname)
      location.hash = ''
    } },
  })
  install(Element.prototype, 'isConnected', { get() { return !!state.page?.nodes.includes(this) } })
  install(Element.prototype, 'click', { value() { saves.push([this.attrs.href, this.attrs.download]) } })
  install(Element.prototype, 'removeAttribute', { value(name) { delete this.attrs[name] } })
  install(Element.prototype, 'select', { value() { this.selected = true } })
  install(Element.prototype, 'play', { value: async () => {} })
  install(Element.prototype, 'pause', { value() { this.paused = true } })
  install(Element.prototype, 'load', { value() {} })
  t.mock.method(URL, 'createObjectURL', (blob) => 'blob:' + blobs.push(blob))
  t.mock.method(URL, 'revokeObjectURL', (url) => revoked.push(url))
  return Object.assign(state, {
    doc, copies, saves, blobs, revoked,
    mount(value, identity = receipt) {
      state.page = orderPage(id, null, { receipt: identity, order: value })
      return state.page
    },
    find(name) { return state.page.matching(name)[0] },
    click(name) { return this.find(name).events.click() },
    hide() {
      doc.hidden = true
      doc.dispatchEvent(new Event('visibilitychange'))
    },
  })
}

test('digital items have one unit, no cart, a pickup deadline and an unavailable API state', async (t) => {
  let listing
  mock(t, () => Response.json(listing))
  for (const [fulfillment, label] of [['file', '文件下载'], ['content', '付费内容'], ['api', 'API 交付']]) {
    const item = { ...product, fulfillment }
    assert.equal(maximum({ ...item, maxQuantity: 10 }), 1)
    assert.equal(eligible({ ...item, basket: true }), false)
    listing = { shop, products: [item] }
    const page = productPage(await getShop('/'), productId)
    assert.ok(page.textContent.includes(label))
    assert.match(page.textContent, /付款核实后.*7 天.*每单 1 件/)
    assert.equal(page.field('quantity'), undefined)
    assert.equal(page.matching('web-code-buy')[0].disabled, false)
    assert.equal(page.matching('basket-add').length, 0)
    for (const change of [{ stock: 3 }, { maxQuantity: 3 }, { basket: true }]) {
      listing = { shop, products: [{ ...item, ...change }] }
      await assert.rejects(getShop('/'), { code: 'network' })
    }
  }
  listing = { shop, products: [{ ...product, fulfillment: 'api', stock: 0 }] }
  const page = productPage(await getShop('/'), productId)
  assert.match(page.textContent, /开通服务暂不可用/)
  assert.equal(page.matching('web-code-buy').length, 0)
})

for (const structured of [false, true]) {
  test('API checkout requires ' + (structured ? 'structured fields' : 'the prompt') + ' and persists no answers', async (t) => {
    const value = 'buyer@store.example'
    const extra = structured ? { fields } : { prompt }
    const item = { ...product, fulfillment: 'api', ...extra }
    const result = order('api', { state: 'paid', apiStatus: 'retrying',
      ...(structured ? { answers: [{ label: prompt, value }] } : { prompt, answer: value }) })
    const state = mock(t, () => Response.json({ order: result }))
    assert.ok(validManualFields(item))
    if (structured) assert.equal(validManualFields({ ...item, fulfillment: 'file' }), false)
    const page = productPage({ shop, products: [item] }, productId)
    assert.match(page.textContent, /开通服务.*请勿提供/)
    const input = page.field(structured ? 'answer-0' : 'answer')
    input.input(proof)
    await page.submit()
    assert.equal(state.calls.length, 0)
    input.input(' ' + value + ' ')
    await page.submit()
    assert.equal(input.value, '')
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].path, '/api/orders')
    assert.deepEqual(state.calls[0].body, {
      productId, quantity: 1, price: '2', expectedAmount: '2', version: product.version,
      ...(structured ? { answers: [value] } : { answer: value }),
    })
    assert.deepEqual(state.pages, ['/order/' + id])
    assert.doesNotMatch(JSON.stringify([...state.storage]), /buyer@|帐号|answer/i)
    assert.match(orderList(shop, [item]).textContent, /正在重试开通/)
    state.mount(result)
    assert.doesNotMatch(state.page.textContent, /buyer@/)
    state.click('order-answer-reveal')
    assert.ok(state.find('order-answer').textContent.includes(value))
    state.hide()
    assert.doesNotMatch(state.page.textContent, /buyer@/)
  })
}

test('paid API orders show progress, retry and support states without revealing unconfirmed results', (t) => {
  const state = mock(t)
  for (const [apiStatus, label] of [['pending', '正在开通'], ['retrying', '正在重试开通'], ['attention', '请联系店主']]) {
    state.mount(order('api', { state: 'paid', apiStatus, delivery: 'private-result', file }))
    assert.ok(state.find('order-status').textContent.includes(label))
    assert.doesNotMatch(state.page.textContent, /private-result|课件|保存到本机/)
    assert.equal(state.find('order-delivery-reveal'), undefined)
    assert.equal(state.find('order-file'), undefined)
    window.dispatchEvent(new Event('pagehide'))
  }
})

test('polling the same receipt updates API history even when the service returns to its previous state', async (t) => {
  let current = order('api', { state: 'paid', apiStatus: 'pending' })
  const state = mock(t, () => Response.json({ order: current }))
  await loadOrder(receipt)
  const [initial] = receipts()
  for (const apiStatus of ['retrying', 'attention', 'pending']) {
    current = { ...current, apiStatus }
    await loadOrder(initial)
    assert.equal(receipts()[0].apiStatus, apiStatus)
  }
  const before = JSON.stringify([...state.storage])
  for (const change of [
    { createdAt: createdAt - 1 }, { accessUntil: receipt.accessUntil + 1 }, { quantity: 2 }, { fulfillment: 'file' },
  ]) {
    current = order('api', change)
    await assert.rejects(loadOrder(initial), { code: 'mismatch' })
    assert.equal(JSON.stringify([...state.storage]), before)
  }
})

test('private long content and API results stay out of history and are revealed only as plain text', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const delivery = '<iframe>' + '字'.repeat(19_992)
  let current
  const state = mock(t, () => Response.json({ order: current }))
  for (const fulfillment of ['content', 'api']) {
    current = order(fulfillment, { delivery, file })
    await loadOrder(receipt)
    assert.equal(receipts()[0].fulfillment, fulfillment)
    assert.doesNotMatch(JSON.stringify([...state.storage]), /课件|iframe|保存到本机/)
    state.page = orderPage(id, shop)
    await next()
    assert.ok(state.find('order-instructions'))
    assert.equal(!!state.find('order-file'), fulfillment === 'content')
    assert.equal(state.find('web-code-reveal'), undefined)
    assert.doesNotMatch(state.page.textContent, /iframe/)
    state.click('order-delivery-reveal')
    const content = state.find('order-delivery')
    assert.equal(content.textContent, delivery)
    assert.equal(content.attrs.tabindex, '0')
    assert.equal(content.querySelector('iframe'), undefined)
    const copy = state.find('order-delivery-copy')
    await copy.events.click()
    assert.equal(state.copies.at(-1), delivery)
    state.click('order-delivery-reveal')
    const count = state.copies.length
    await copy.events.click()
    assert.equal(state.copies.length, count)
    assert.doesNotMatch(state.page.textContent, /iframe/)
    window.dispatchEvent(new Event('pagehide'))
  }
})

test('the file panel retries failed parts, saves via a local URL and releases media on close or hide', async (t) => {
  const metadata = grant()
  let fail = true
  const state = mock(t, (path) => {
    if (path === '/api/order/download') return Response.json(metadata)
    if (fail) return Response.json({ error: 'unavailable' }, { status: 503 })
    return binary()
  })
  state.mount(order('file', { file }))
  assert.equal(state.find('order-delivery-reveal'), undefined)
  assert.equal(state.find('order-file-media'), undefined)
  assert.deepEqual(state.calls, [])
  await state.click('order-file-download')
  assert.deepEqual(state.blobs, [])
  assert.deepEqual(state.saves, [])
  assert.ok(state.find('order-file-retry'))
  fail = false
  await state.click('order-file-retry')
  assert.deepEqual(state.saves, [['blob:1', file.name]])
  assert.equal(state.blobs[0].type, 'application/octet-stream')
  assert.deepEqual(state.calls.slice(2), [
    { path: '/api/order/download', body: {}, proof },
    { path: '/api/download', body: { ticket: metadata.ticket, part: 0 }, proof: undefined },
  ])
  await state.click('order-file-play')
  assert.equal(state.blobs[1].type, 'audio/mpeg')
  const media = state.find('order-file-media')
  assert.equal(media.tag, 'audio')
  assert.equal(media.src, 'blob:2')
  assert.deepEqual(state.revoked, ['blob:1'])
  state.click('order-file-stop')
  assert.ok(media.paused)
  assert.deepEqual(state.revoked, ['blob:1', 'blob:2'])
  await state.click('order-file-play')
  state.hide()
  assert.equal(state.find('order-file-media'), undefined)
  assert.doesNotMatch(state.page.textContent, /课件/)
  assert.deepEqual(state.revoked, ['blob:1', 'blob:2', 'blob:3'])
})

test('cancel, page hide and a mismatched identity prevent late file responses from starting a download', async (t) => {
  let resolve
  const state = mock(t, (path) => {
    if (path === '/api/order/download') return Response.json(grant())
    return new Promise((done) => { resolve = done })
  })
  state.mount(order('file', { file }), { ...receipt, productId: 'p_other' })
  assert.equal(state.find('order-file'), undefined)
  assert.doesNotMatch(state.page.textContent, /课件/)
  state.mount(order('content', { file, delivery: '隐藏正文' }))
  const first = state.click('order-file-download')
  await next()
  assert.ok(state.page.querySelector('progress'))
  state.click('order-file-cancel')
  assert.equal(state.find('order-file-download').disabled, false)
  resolve(binary())
  await first
  const second = state.click('order-file-download')
  await next()
  state.hide()
  resolve(binary())
  await second
  assert.deepEqual(state.saves, [])
  assert.deepEqual(state.blobs, [])
  assert.doesNotMatch(state.page.textContent, /课件|隐藏正文/)
})

test('short-lived links require an explicit second action, clear the fragment and work without a receipt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const metadata = grant(Date.now() + 15_000)
  const state = mock(t, (_, body) => body.part === undefined ? Response.json(metadata) : binary())
  state.mount(order('file', { file }))
  assert.equal(state.find('order-file-link-copy'), undefined)
  state.click('order-file-link-open')
  assert.match(state.page.textContent, /请勿转发.*10 分钟/)
  assert.deepEqual(state.calls, [])
  await state.click('order-file-link-copy')
  assert.deepEqual(state.copies, [location.origin + '/#download=' + metadata.ticket])
  assert.ok(!state.page.textContent.includes(metadata.ticket))
  assert.equal(state.storage.size, 0)
  window.dispatchEvent(new Event('pagehide'))
  location.hash = new URL(state.copies[0]).hash
  const ticket = downloadFragment()
  assert.equal(ticket, metadata.ticket)
  assert.equal(location.hash, '')
  const standalone = downloadPage(ticket)
  state.page = standalone.node
  await next()
  assert.ok(state.find('order-file-download'))
  assert.equal(state.find('order-file-link-open'), undefined)
  assert.equal(state.calls.length, 2)
  assert.deepEqual(state.calls[1], { path: '/api/download', body: { ticket }, proof: undefined })
  assert.deepEqual(state.saves, [])
  await state.click('order-file-download')
  assert.deepEqual(state.calls[2], { path: '/api/download', body: { ticket, part: 0 }, proof: undefined })
  assert.deepEqual(state.saves, [['blob:1', file.name]])
  assert.equal(state.storage.size, 0)
  t.mock.timers.tick(15_001)
  assert.match(state.page.textContent, /链接无效或已过期.*原订单/)
  assert.doesNotMatch(state.page.textContent, /课件/)
  assert.deepEqual(state.revoked, ['blob:1'])
})

test('misdirected order credentials and invalid links are stripped and never sent to the download endpoint', async (t) => {
  const state = mock(t, () => Response.json({ error: 'download_expired' }, { status: 410 }))
  location.hash = '#download=' + proof
  const malformed = downloadPage(downloadFragment())
  assert.equal(location.hash, '')
  assert.ok(!malformed.node.textContent.includes(proof))
  assert.equal(state.calls.length, 0)
  malformed.destroy()
  localStorage.setItem('cloudshop:language', 'en')
  selectLanguage(null, false)
  try {
    location.hash = '#download=' + grant().ticket
    const expired = downloadPage(downloadFragment())
    await next()
    assert.equal(state.calls.length, 1)
    assert.match(expired.node.textContent, /expired.*original order/)
    assert.equal(expired.node.matching('order-file-download').length, 0)
    assert.equal(location.hash, '')
  } finally {
    localStorage.removeItem('cloudshop:language')
    selectLanguage(null, false)
  }
})

test('manual copy appears only after clipboard rejection and is cleared on close, expiry and late responses', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const metadata = grant(Date.now() + 5000)
  let resolve
  const state = mock(t, () => new Promise((done) => { resolve = done }))
  state.mount(order('file', { file }))
  const open = () => state.click('order-file-link-open')
  const issue = async () => {
    const pending = state.click('order-file-link-copy')
    resolve(Response.json(metadata))
    await pending
    return state.find('order-file').querySelector('input')
  }
  open()
  const canceled = state.click('order-file-link-copy')
  open()
  resolve(Response.json(metadata))
  await canceled
  assert.deepEqual(state.copies, [])
  assert.equal(state.find('order-file').querySelector('input'), undefined)
  navigator.clipboard.writeText = async () => { throw new Error('denied') }
  open()
  const input = await issue()
  assert.equal(input.value, location.origin + '/#download=' + metadata.ticket)
  assert.equal(input.attrs.readonly, '')
  assert.equal(input.attrs.autocomplete, 'off')
  assert.ok(input.selected)
  assert.ok(!input.value.includes(proof))
  open()
  assert.ok(!input.isConnected)
  open()
  const nextInput = await issue()
  assert.ok(nextInput.isConnected)
  t.mock.timers.tick(5001)
  assert.ok(!nextInput.isConnected)
  assert.equal(state.find('order-file-link-open').attrs['aria-expanded'], 'false')
  assert.equal(state.storage.size, 0)
})
