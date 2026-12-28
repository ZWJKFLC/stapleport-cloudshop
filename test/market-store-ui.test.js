import assert from 'node:assert/strict'
import test from 'node:test'
import { browser } from './basket-browser-fixture.js'
import { markets } from './market-fixture.js'
import { getShop, requestQuote } from '../public/store/api.js'
import { basketPage } from '../public/store/basket.js'
import { readBasket, updateBasket } from '../public/store/basket-store.js'
import { BASKET, WEEK, localQuote, paymentView } from '../public/store/model.js'
import { orderList } from '../public/store/orders.js'
import { orderSummary, paymentSection } from '../public/store/payment.js'
import { productPage } from '../public/store/product.js'
import { exportReceipt } from '../public/store/receipt-file.js'
import { receiptPanel } from '../public/store/receipt-panel.js'
import { findReceipt, loadOrder, placeOrder, restoreReceipt, unfinished } from '../public/store/receipts.js'
import { sample } from '../public/store/sample.js'
import { message, selectLanguage } from '../public/store/ui.js'

const names = { 1: 'Ethereum', 56: 'BSC', 8453: 'Base', 42161: 'Arbitrum One' }
const options = markets.map((asset) => ({
  ...asset, network: names[asset.chainId], id: asset.chainId + '/' + asset.token,
}))
const base = options.find((x) => x.chainId === 8453)
const arb = options.find((x) => x.chainId === 42161 && x.symbol === 'USDT')
const bsc = options.find((x) => x.chainId === 56 && x.symbol === 'USDT')
const products = ['1', '2'].map((n) => ({
  id: 'p_' + n.repeat(32), name: 'Book ' + n, price: '0.1', stock: 3, maxQuantity: 3, version: 1, basket: true,
}))
const [first] = products
const data = (markets) => ({ shop: { open: true, markets }, products })
const detail = (markets = [base, arb]) => productPage(data(markets), first.id)
const buy = (page) => page.matching('web-code-buy')[0]
const cartBuy = (page) => page.matching('basket-checkout')[0]
const quote = (market) => ({ ...localQuote(first, 1), market })
const address = '0x' + 'a'.repeat(40)
const input = { productId: first.id, price: first.price, quantity: 1 }
const selected = { ...input, expectedAmount: first.price, marketId: base.id }
const items = products.map(({ id, price, version }) => ({ productId: id, price, version, quantity: 1 }))

function order(market, changes) {
  const createdAt = Date.now()
  return {
    ...input, ...quote(market), id: 'o_1', state: 'pending', address, name: first.name, received: '0',
    createdAt, accessUntil: createdAt + WEEK, expiresAt: createdAt + 900_000, codes: [], ...changes,
  }
}

function choose(page, market) {
  const field = page.field('payment-market')
  field.value = market.id
  field.events.change()
}

function english(t) {
  selectLanguage({ english: true, canonical: true }, true)
  t.after(() => selectLanguage({ english: false, canonical: true }, true))
}

for (const language of ['zh', 'en']) {
  test('the demo links to store setup and localized sweep instructions without collecting keys (' + language + ')', (t) => {
    const { calls, pages } = browser(t)
    const en = language === 'en'
    if (en) english(t)
    const page = sample({ name: 'CloudShop', open: false })
    const guide = 'https://shop.stapleport.com/guide/cloudflare/' + (en ? 'en/' : '') + '#'
    const deploy = 'https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop'
    const links = (section) => page.querySelector(section).querySelectorAll('a').map((link) => link.attrs.href)
    assert.deepEqual(links('.sample-owner'), [
      deploy + '/tree/web', deploy, guide + 'payment-modes', guide + 'networks', '/admin',
    ])
    assert.deepEqual(links('.sample-checks'), [guide + 'merchant-sweeps'])
    assert.match(page.textContent, en ? /Direct, Delegated or Hosted.*No mode is preselected/ : /钱包直连、自托管或第三方委托、官方托管.*没有预选/)
    assert.match(page.textContent, en
      ? /manual sweeps.*Deploy your quick-start store once.*built-in automatic sweep executor.*deploy it separately/
      : /默认手动归集.*快捷版只需部署一次.*开店后.*内置自动归集执行器.*独立部署/)
    assert.doesNotMatch(page.textContent, /SWEEP_PRIVATE_KEY|SWEEP_TREASURY/)
    assert.match(page.textContent, en ? /pay gas.*delay.*observe-only/ : /付 Gas.*延后.*仅观察/)
    assert.match(page.textContent, en ? /Capped automatic debits are disabled in production/ : /正式环境尚未启用限额自动扣费/)
    assert.match(page.textContent, en ? /Never enter real keys/ : /请勿输入真实密钥/)
    assert.deepEqual(page.querySelectorAll('form'), [])
    assert.deepEqual(page.querySelectorAll('input').map((el) => el.attrs.type), ['radio', 'radio'])
    assert.deepEqual({ calls, pages }, { calls: [], pages: [] })
  })

  test('the read-only demo keeps each sample total through delivery without a checkout (' + language + ')', (t) => {
    const { calls, pages, storage } = browser(t)
    const en = language === 'en'
    if (en) english(t)
    const before = [...storage]
    const page = sample({ name: 'CloudShop', open: false })
    const total = () => page.querySelector('.sample-detail').textContent
    const choices = () => page.querySelectorAll('input')
    const next = () => page.querySelector('button').events.click()
    const current = () => page.querySelectorAll('li').filter((el) => el.attrs['aria-current'] === 'step')
      .map((el) => el.querySelector('span').textContent)
    for (const network of ['Base', 'BSC']) {
      assert.deepEqual(current(), ['1'])
      assert.deepEqual(choices().map((el) => el.value), ['BSC', 'Base'])
      assert.equal(choices()[0].attrs.checked, '')
      assert.ok(total().includes('0.10 USDT · BSC'))
      choices().find((el) => el.value === network).events.change()
      const expected = network === 'Base' ? '0.10 USDC · Base' : '0.10 USDT · BSC'
      assert.ok(total().includes(expected))
      next()
      assert.deepEqual(current(), ['2'])
      assert.deepEqual(choices(), [])
      assert.ok(total().includes(expected))
      assert.match(page.textContent, en ? /Do not send funds/ : /请勿转账/)
      assert.doesNotMatch(page.textContent, /0x[a-f\d]{40}|DEMO-ONLY/i)
      next()
      assert.deepEqual(current(), ['3'])
      assert.ok(total().includes(expected))
      assert.equal(page.querySelector('code').textContent, 'DEMO-ONLY-0001')
      next()
      assert.equal(document.activeElement, choices()[0])
      assert.doesNotMatch(page.textContent, /DEMO-ONLY/)
    }
    assert.deepEqual({ calls, pages, storage: [...storage] }, { calls: [], pages: [], storage: before })
  })
}

function checkout(t) {
  return browser(t, {
    request(path, body) {
      const market = options.find((item) => item.id === body.marketId)
      return Response.json(path === '/api/quote' ? quote(market) : { order: order(market) })
    },
  })
}

test('the first quote requires a selection and switching discards it, ignoring URL payment fields', async (t) => {
  const { calls, pages } = checkout(t)
  location.search = '?marketId=' + base.id + '&address=' + address + '&amount=200&chainId=1'
  location.hash = '#token=' + arb.token
  const page = detail(options)
  const select = page.field('payment-market')
  assert.equal(select.value, '')
  assert.equal(select.attrs['aria-describedby'], 'market-info')
  assert.equal(select.children.length, options.length + 1)
  assert.ok(buy(page).disabled)
  await page.submit()
  assert.deepEqual(calls, [])
  choose(page, base)
  assert.match(page.textContent, /USDC · Base · 链 ID 8453/)
  assert.ok(page.textContent.includes(base.token))
  assert.match(page.textContent, /1 USDT = 1 USDC/)
  await page.submit()
  assert.equal(buy(page).textContent, '确认 0.1 USDC 并下单')
  choose(page, arb)
  assert.equal(buy(page).textContent, '核算总价')
  assert.ok(!page.textContent.includes(base.token))
  await page.submit()
  assert.equal(buy(page).textContent, '确认 0.1 USD₮0 并下单')
  await Promise.all([page.submit(), page.submit()])
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [
    ['/api/quote', { ...input, marketId: base.id }],
    ['/api/quote', { ...input, marketId: arb.id }],
    ['/api/orders', { ...input, marketId: arb.id, expectedAmount: '0.1', version: 1 }],
  ])
  assert.deepEqual(pages, ['/order/o_1'])
  assert.deepEqual(findReceipt('o_1').market, arb)
})

test('a sole market is visible and quoted even without a coupon, unlike legacy shops', async (t) => {
  const { calls } = checkout(t)
  english(t)
  const page = detail([base])
  assert.equal(page.field('payment-market').value, base.id)
  assert.match(page.textContent, /Payment network and token.*Base · Chain ID 8453/)
  assert.match(page.textContent, /1 USDC for each 1 USDT/)
  await page.submit()
  assert.equal(buy(page).textContent, 'Confirm 0.1 USDC and order')
  assert.deepEqual(calls.map((x) => x.path), ['/api/quote'])
})

for (const markets of [undefined, []]) {
  test('legacy checkout keeps its request shape for ' + (markets ? 'empty' : 'missing') + ' markets', async (t) => {
    const { calls, pages } = checkout(t)
    const page = productPage(data(markets), first.id)
    assert.equal(page.field('payment-market'), undefined)
    await page.submit()
    assert.deepEqual(calls.map((x) => [x.path, x.body]), [
      ['/api/orders', { ...input, expectedAmount: '0.1', version: 1 }],
    ])
    assert.deepEqual(pages, ['/order/o_1'])
    const history = orderList(data([base]).shop, products)
    assert.match(history.textContent, /USDT · BNB Smart Chain · 链 ID 56/)
    assert.ok(history.textContent.includes(bsc.token))
  })
}

test('the cart re-quotes the entire selection on network changes and accepts a discounted 0.1 total', async (t) => {
  const { calls, pages } = browser(t, {
    request(path, body) {
      const market = options.find((x) => x.id === body.marketId)
      const result = {
        market, amount: '0.1', unitPrice: '0.2', discount: '0.1', couponDiscount: '0.1', tierDiscount: '0',
        items: items.map((item, i) => ({ ...item, amount: '0.1', name: products[i].name, variant: '', codes: [] })),
      }
      return Response.json(path === '/api/quote' ? result : {
        order: order(market, { ...result, productId: BASKET, price: '0.2' }),
      })
    },
  })
  updateBasket([], items)
  const page = basketPage(data([base, arb]))
  page.field('basket-coupon').input('half')
  assert.ok(cartBuy(page).disabled)
  choose(page, arb)
  await page.submit()
  assert.equal(cartBuy(page).textContent, '确认 0.1 USD₮0 并下单')
  choose(page, base)
  assert.equal(cartBuy(page).textContent, '核算总价')
  await page.submit()
  assert.match(page.textContent, /优惠码抵扣−0.1 USDT最终应付0.1USDC/)
  await page.submit()
  const cart = { productId: BASKET, items, coupon: 'HALF' }
  assert.deepEqual(calls.map(({ body }) => body), [
    { ...cart, marketId: arb.id }, { ...cart, marketId: base.id },
    { ...cart, marketId: base.id, expectedAmount: '0.1' },
  ])
  assert.deepEqual(pages, ['/order/o_1'])
  assert.deepEqual(readBasket(), [])
  assert.deepEqual(findReceipt('o_1').market, base)
})

test('cart edits keep the network and quote the remaining product in the ordinary order format', async (t) => {
  const { calls } = checkout(t)
  updateBasket([], items)
  const page = basketPage(data([base, arb]))
  choose(page, base)
  page.matching('basket-remove')[1].events.click()
  assert.equal(page.field('payment-market').value, base.id)
  await page.submit()
  await page.submit()
  assert.deepEqual(calls.map((x) => x.body), [{ ...input, marketId: base.id }, { ...selected, version: 1 }])
  assert.deepEqual(readBasket(), [])
})

test('malformed or duplicated public markets fail closed in SSR and API responses', async (t) => {
  let value
  const { calls } = browser(t, { request: () => Response.json(data(value)) })
  const doc = {
    getElementById: () => ({
      tagName: 'SCRIPT', type: 'application/json',
      textContent: JSON.stringify({ ...data(value), path: '/', time: Date.now() }),
    }),
  }
  for (value of [[base, base], [{ ...base, chainId: 56 }], [{ ...base, symbol: 'ETH' }], [{}], 'Base']) {
    await assert.rejects(getShop('/', doc), { code: 'market_unavailable' })
    await assert.rejects(getShop('/basket'), { code: 'market_unavailable' })
  }
  assert.equal(calls.length, 5)
})

test('market rejections clear unusable drafts, prevent resubmission and prompt a reload in both languages', async (t) => {
  let error
  const { calls } = browser(t, {
    request: (path) => path === '/api/quote'
      ? Response.json(quote(base)) : Response.json({ error }, { status: 409 }),
  })
  const codes = ['market_required', 'invalid_market', 'market_changed', 'market_unavailable']
  for (error of codes) {
    const page = detail([base])
    await page.submit()
    await page.submit()
    assert.match(page.textContent, /支付网络.*刷新/)
    assert.ok(buy(page).disabled)
    assert.equal(unfinished(first.id), undefined)
  }
  assert.equal(calls.length, 8)
  english(t)
  for (const code of codes) assert.match(message({ code }), /payment network.*Reload/)
})

test('a late or mismatched quote cannot authorize a different chain, token or precision', async (t) => {
  let returned = base
  const { calls, pages } = browser(t, { request: () => Response.json(quote(returned)) })
  const page = detail()
  choose(page, base)
  const pending = page.submit()
  choose(page, arb)
  await pending
  assert.equal(buy(page).textContent, '核算总价')
  for (returned of [undefined, arb, { ...base, decimals: 18 }, { ...base, symbol: 'USDT' }]) {
    const invalid = detail([base])
    await invalid.submit()
    assert.ok(buy(invalid).disabled)
    assert.match(invalid.textContent, /支付网络或币种已变更/)
  }
  await assert.rejects(requestQuote({ ...input, marketId: 'base' }), { code: 'invalid_market' })
  assert.equal(calls.length, 5)
  assert.ok(calls.every((x) => x.path === '/api/quote'))
  assert.deepEqual(pages, [])
})

test('a lost response reuses the same receipt and sends only the market ID on retry', async (t) => {
  let attempts = 0
  const { calls } = browser(t, {
    request(path) {
      if (path === '/api/order') return Response.json({ error: 'not_found' }, { status: 404 })
      if (++attempts === 1) throw new Error('offline')
      return Response.json({ order: order(base) })
    },
  })
  const extras = { ...selected, token: arb.token, chainId: 1, address, amount: '20', market: arb }
  await assert.rejects(placeOrder(extras, null, base), /offline/)
  assert.deepEqual(unfinished(first.id).market, base)
  assert.equal(detail().field('payment-market').value, base.id)
  await placeOrder(extras, null, base)
  assert.deepEqual(calls.map((x) => x.body), [selected, undefined, undefined, selected])
  assert.equal(new Set(calls.map((x) => x.proof)).size, 1)
  assert.equal(findReceipt('o_1').proof, calls[0].proof)
})

test('a conflicting retry on another network recovers the original order if it committed after the lookup', async (t) => {
  let committed = false
  const { calls } = browser(t, {
    request(path, body) {
      if (path === '/api/order') return committed
        ? Response.json({ order: order(base) })
        : Response.json({ error: 'not_found' }, { status: 404 })
      if (body.marketId === base.id) throw new Error('offline')
      committed = true
      return Response.json({ error: 'conflict' }, { status: 409 })
    },
  })
  await assert.rejects(placeOrder(selected, null, base), /offline/)
  const result = await placeOrder({ ...selected, marketId: arb.id }, null, arb)
  assert.deepEqual(result.market, base)
  assert.deepEqual(findReceipt(result.id).market, base)
  assert.deepEqual(calls.map((x) => x.body?.marketId), [base.id, undefined, undefined, arb.id, undefined])
  assert.equal(new Set(calls.map((x) => x.proof)).size, 1)
})

function ambiguousRetry(t, outcome) {
  let committed
  const env = browser(t, {
    request(path, body) {
      if (path === '/api/order') return committed
        ? Response.json({ order: committed })
        : Response.json({ error: 'not_found' }, { status: 404 })
      if (body.marketId === base.id) throw new Error('first response lost')
      if (outcome === 'lost') {
        committed = order(base)
        throw new Error('conflict response lost')
      }
      if (outcome === 'limited') return Response.json({ error: 'rate_limited' }, { status: 429 })
      if (outcome === 'rejected') return Response.json({ error: 'market_changed' }, { status: 409 })
      if (outcome === 'swapped') return Response.json({ order: order(base) })
      throw new Error('retry response lost')
    },
  })
  return { ...env, commit: (value) => { committed = value } }
}

const switched = { ...selected, marketId: arb.id }

test('a lost conflict response still recovers Base immediately, without sending prior markets to the server', async (t) => {
  const { calls } = ambiguousRetry(t, 'lost')
  await assert.rejects(placeOrder(selected, null, base), /first response lost/)
  const recovered = await placeOrder(switched, null, arb)
  assert.deepEqual(recovered.market, base)
  assert.deepEqual(findReceipt(recovered.id).market, base)
  assert.deepEqual(calls.map((call) => call.body), [selected, undefined, undefined, switched, undefined])
  assert.equal(new Set(calls.map((call) => call.proof)).size, 1)
})

for (const outcome of ['limited', 'offline']) {
  test('reloading after a retry keeps only submitted markets until one order is confirmed: ' + outcome, async (t) => {
    const { calls, commit, storage } = ambiguousRetry(t, outcome)
    await assert.rejects(placeOrder(selected, null, base), /first response lost/)
    await assert.rejects(placeOrder(switched, null, arb),
      outcome === 'limited' ? { code: 'rate_limited' } : /retry response lost/)
    assert.equal(calls.length, outcome === 'limited' ? 4 : 5)
    const reopened = await import('../public/store/receipts.js?reload=' + outcome)
    const draft = reopened.unfinished(first.id)
    assert.equal(draft.proof, calls[0].proof)
    assert.equal(detail().field('payment-market').value, arb.id)
    for (const unselected of [bsc, undefined, { ...base, decimals: 18 }, { ...base, symbol: 'USDT' }]) {
      commit(order(unselected))
      await assert.rejects(reopened.loadOrder(draft), { code: 'mismatch' })
      assert.equal(findReceipt('o_1'), null)
    }
    commit(order(base))
    const recovered = outcome === 'limited'
      ? await reopened.placeOrder(selected, null, base)
      : await reopened.loadOrder(draft)
    assert.deepEqual(recovered.market, base)
    assert.equal(calls.filter((call) => call.path === '/api/orders').length, 2)
    assert.equal(new Set(calls.map((call) => call.proof)).size, 1)
    assert.equal(storage.size, 1)
    assert.ok(!JSON.stringify([...storage]).includes(arb.id))
    commit(order(arb))
    await assert.rejects(loadOrder(findReceipt('o_1')), { code: 'mismatch' })
    await assert.rejects(loadOrder(draft), { code: 'mismatch' })
    commit(order(arb, { id: 'o_other' }))
    await assert.rejects(loadOrder(draft), { code: 'mismatch' })
    assert.equal(findReceipt('o_other'), null)
    assert.deepEqual(findReceipt('o_1').market, base)
  })
}

test('an explicitly rejected switch keeps the unresolved original and discards only the rejected choice', async (t) => {
  const { commit } = ambiguousRetry(t, 'rejected')
  await assert.rejects(placeOrder(selected, null, base), /first response lost/)
  await assert.rejects(placeOrder(switched, null, arb), { code: 'market_changed' })
  const draft = unfinished(first.id)
  assert.deepEqual(draft.market, base)
  commit(order(arb))
  await assert.rejects(loadOrder(draft), { code: 'mismatch' })
  commit(order(base))
  assert.deepEqual((await loadOrder(draft)).market, base)
})

test('repeated network switches preserve each earlier selection once, without weakening a prior quote', async (t) => {
  const { commit, calls } = ambiguousRetry(t, 'offline')
  await assert.rejects(placeOrder(selected, null, base), /first response lost/)
  await assert.rejects(placeOrder(switched), /retry response lost/)
  await assert.rejects(placeOrder(selected, null, { ...base, decimals: 18 }), { code: 'market_changed' })
  await assert.rejects(placeOrder(selected), /first response lost/)
  await assert.rejects(placeOrder({ ...selected, marketId: bsc.id }, null, bsc), /retry response lost/)
  const draft = unfinished(first.id)
  assert.equal(draft.priorMarkets.length, 2)
  assert.equal(calls.filter((call) => call.path === '/api/orders').length, 4)
  commit(order({ ...base, decimals: 18 }))
  await assert.rejects(loadOrder(draft), { code: 'mismatch' })
  commit(order(arb))
  assert.deepEqual((await loadOrder(draft)).market, arb)
})

test('an earlier market can only match a lookup, never the response to a new creation', async (t) => {
  const { commit } = ambiguousRetry(t, 'swapped')
  await assert.rejects(placeOrder(selected, null, base), /first response lost/)
  await assert.rejects(placeOrder(switched, null, arb), { code: 'mismatch' })
  assert.equal(findReceipt('o_1'), null)
  commit(order(arb))
  assert.deepEqual((await loadOrder(unfinished(first.id))).market, arb)
})

test('automatic recovery and the backup preview both show the confirmed market, even if it was delisted', async (t) => {
  const { commit } = ambiguousRetry(t, 'offline')
  await assert.rejects(placeOrder(selected, null, base), /first response lost/)
  await assert.rejects(placeOrder(switched, null, arb), /retry response lost/)
  commit(order(base))
  english(t)
  const page = orderList(data([arb]).shop, products)
  const draft = page.querySelector('.draft')
  assert.match(draft.textContent, /Recover the order to verify/)
  assert.ok(!draft.textContent.includes(arb.token))
  draft.replaceWith = (row) => draft.replaceChildren(row)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(draft.textContent.includes(base.token))
  const create = document.createElement
  t.mock.method(document, 'createElement', (tag) => {
    const node = create(tag)
    if (tag === 'select') Object.defineProperty(node, 'value', { get: () => node.children[0]?.value })
    return node
  })
  page.matching('receipt-export-open')[0].events.click()
  assert.deepEqual(page.querySelectorAll('.market-contract').map((item) => item.textContent), [base.token, base.token])
})

test('mismatched creation and recovery cannot replace the network on a pending receipt', async (t) => {
  const { calls, pages } = browser(t, { request: () => Response.json({ order: order(arb) }) })
  await assert.rejects(placeOrder(selected, null, base), { code: 'mismatch' })
  const draft = unfinished(first.id)
  assert.deepEqual(draft.market, base)
  await assert.rejects(loadOrder(draft), { code: 'mismatch' })
  assert.deepEqual(calls.map((x) => x.path), ['/api/orders', '/api/order'])
  assert.equal(findReceipt('o_1'), null)
  assert.deepEqual(pages, [])
})

test('payment instructions distinguish the address from the contract, without trusting the URL', async (t) => {
  checkout(t)
  location.search = '?address=' + arb.token + '&amount=10&marketId=' + arb.id
  const pending = order(base)
  const panel = paymentSection(pending, paymentView(pending, Date.now()))
  assert.match(panel.textContent, /0.1USDC.*USDC · Base · 链 ID 8453.*选错网络.*请勿向合约转账/)
  assert.equal(panel.querySelector('.market-contract').textContent, base.token)
  assert.equal(panel.matching('order-address')[0].textContent, address)
  assert.ok(!panel.textContent.includes(arb.token))
  for (const changes of [{ market: null }, { received: '0.0000001' }, { address: base.token }])
    assert.equal(paymentView({ ...pending, ...changes }, Date.now()).canPay, false)
  await new Promise(setImmediate)
})

test('last-unit differences use the order token precision for all seven markets and never unlock a second payment', (t) => {
  checkout(t)
  for (const market of options) {
    const last = '0.' + '0'.repeat(market.decimals - 1) + '1'
    const partial = order(market, { state: 'partial', received: '0.0' + '9'.repeat(market.decimals - 1) })
    const excess = order(market, { state: 'review', received: '0.1' + last.slice(3) })
    const view = paymentView(partial, Date.now())
    assert.equal(view.short, last)
    assert.equal(view.canPay, false)
    assert.equal(paymentView(excess, Date.now()).excess, last)
    const name = market === arb ? 'USD₮0' : market.symbol
    assert.ok(paymentSection(partial, view).textContent.includes('尚差 ' + last + ' ' + name))
    assert.ok(orderSummary(partial).textContent.includes(partial.received + ' ' + name))
  }
  const confirming = order(arb, { state: 'confirming', received: '0.1', swept: '0' })
  english(t)
  const view = paymentView(confirming, Date.now())
  assert.match(paymentSection(confirming, view).textContent, /Awaiting on-chain finality.*without waiting for a sweep/)
  const final = { ...confirming, state: 'delivered', codes: ['READY'] }
  assert.deepEqual(paymentView(final, Date.now()).codes, ['READY'])
})

test('history, backup preview and restored receipt use the order market after a shop or language change', async (t) => {
  const saved = order({ ...base, address, extra: 'private' })
  const { storage } = browser(t, { request: () => Response.json({ order: saved }) })
  location.origin = 'https://shop.invalid'
  await placeOrder(selected, null, base)
  const receipt = findReceipt(saved.id)
  assert.deepEqual(receipt.market, base)
  assert.ok(!JSON.stringify([...storage]).includes(address))
  const panel = receiptPanel([receipt], saved.id)
  panel.matching('receipt-export-open')[0].events.click()
  assert.ok(panel.textContent.includes(base.token))
  const passphrase = 'only for this local test'
  const text = await exportReceipt(receipt, passphrase)
  assert.ok(!text.includes(base.token))
  storage.clear()
  await restoreReceipt(new Blob([text]), passphrase, saved.id)
  assert.deepEqual(findReceipt(saved.id).market, base)
  english(t)
  const history = orderList(data([arb]).shop, products)
  assert.match(history.textContent, /USDC · Base · Chain ID 8453.*Awaiting payment/)
  assert.ok(history.textContent.includes(base.token))
  assert.ok(!history.textContent.includes(arb.token))
  assert.match(orderSummary(saved).textContent, /0.1 USDT × 1.*Total due0.1USDC.*Base · Chain ID 8453/)
})
