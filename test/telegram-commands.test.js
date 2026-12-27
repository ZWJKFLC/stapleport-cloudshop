import assert from 'node:assert/strict'
import test from 'node:test'
import { inventorySummary } from '../public/admin/overview.js'
import { setupSource } from '../public/admin/shop.js'
import { run } from '../src/basic.js'
import { merchantMenu } from '../src/telegram/commands.js'
import { local, merchant, proof, purchase, store } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'

const callbacks = ['openstore', 'stock', 'orders', 'tickets', 'help']
const pages = [
  'setup?source=stock',
  'setup?source=supplier',
  'products',
  'products/new',
  'suppliers',
  'orders',
  'orders?filter=review',
  'orders?filter=pending',
  'orders?filter=tickets',
  'settings',
  'settings/checks',
  'overview',
]

async function menu(s, command) {
  const queries = []
  const db = {
    prepare(query) {
      queries.push(query)
      return s.env.DB.prepare(query)
    },
  }
  const reply = await merchantMenu({ db }, s.origin, command)
  assert.equal(queries.length, command === 'help' ? 0 : 1)
  for (const query of queries) {
    assert.match(query, /^SELECT /i)
    assert.match(query, /FROM totals/i)
    assert.doesNotMatch(query, /\b(orders|messages|codes|suppliers|sessions|name|treasury|sales|unswept)\b/i)
    if (command === 'orders' || command === 'tickets') assert.doesNotMatch(query, /products/i)
  }
  assert.deepEqual(Object.keys(reply).sort(), ['reply_markup', 'text'])
  assert.deepEqual(Object.keys(reply.reply_markup), ['inline_keyboard'])
  assert.match(reply.text, /独立浏览器.*登录.*请勿.*密钥/)
  assert.doesNotMatch(reply.text, /https?:|支付|付款|收款|USDT|卡密|0x|admin_|shop_|wc_/i)
  const rows = reply.reply_markup.inline_keyboard
  const links = []
  for (const row of rows) {
    assert(row.length)
    for (const button of row) {
      assert(button.text)
      if (button.url) {
        assert.deepEqual(Object.keys(button).sort(), ['text', 'url'])
        const page = new URL(button.url).hash.slice(1)
        assert(pages.includes(page))
        assert.equal(button.url, s.origin + '/admin#' + page)
        links.push(page)
      } else {
        assert.deepEqual(Object.keys(button).sort(), ['callback_data', 'text'])
        assert(callbacks.includes(button.callback_data))
      }
    }
  }
  return { text: reply.text, links, reply }
}

test('a bound owner can select either setup path, then reuse the same menu to manage one shop', async (t) => {
  const s = await store(t, { origin: 'https://merchant.example' })
  await s.login()
  for (const command of ['start', 'openstore', 'stock', 'orders', 'tickets']) {
    const { text, links } = await menu(s, command)
    assert.match(text, /快捷开店/)
    assert.deepEqual(
      links.map((page) => setupSource('#' + page)),
      ['stock', 'supplier'],
    )
  }
  assert.equal((await s.dash()).shop, null)
  await s.admin('shop', merchant())
  const opened = await menu(s, 'openstore')
  assert.match(opened.text, /无需重复开店/)
  assert.deepEqual(opened.links, ['products/new', 'suppliers', 'overview'])
  assert.deepEqual((await menu(s, 'stock')).links, ['products/new', 'suppliers'])
  await s.admin('product', local({ active: false }))
  assert.equal((await menu(s, 'start')).links[0], 'products')
  await s.admin('shop', merchant({ open: false }))
  const paused = await menu(s, 'openstore')
  assert.match(paused.text, /已暂停营业/)
  assert.deepEqual(paused.links, ['settings', 'overview'])
  assert.equal((await s.dash()).shop.open, false)
})

test('stock matches the dashboard for low, sold out, unlisted, unlimited and blocked items', async (t) => {
  const source = createSupplyFixture({ stock: null })
  const s = await store(t, { options: { vendorFetch: source.fetch } })
  const codes = Array.from({ length: 6 }, (_, i) => 'TEST-STOCK-' + i)
  await s.open(merchant({ firstProduct: local({ codes }) }))
  assert.equal((await menu(s, 'start')).links[0], 'settings/checks')
  await s.admin('product', local({ codes: codes.slice(1).map((c) => 'LOT-' + c) }))
  assert.equal((await menu(s, 'start')).links[0], 'products')
  await s.admin('product', local({ codes: [] }))
  await s.admin('product', local({ codes: [], active: false }))
  const { id } = await s.admin('supplier', source.supplier)
  const { item } = source
  const upstream = await s.admin('suppliers/' + id + '/import', {
    productId: item.productId,
    skuId: item.skuId,
    price: '5.25',
    active: true,
    expectedCost: item.price,
    currency: item.currency,
  })
  const calls = source.calls.length
  const before = await menu(s, 'stock')
  assert.match(before.text, /已上架 4 款 · 有货 3 款/)
  assert.match(before.text, /售罄 1 款 · 低库存 1 款/)
  assert.match(before.text, /上游异常 0 款/)
  assert.equal((await menu(s, 'start')).links[0], 'products')
  await run(s.env.DB, "UPDATE products SET stock=0,stock_issue='price_changed' WHERE id=?", upstream.id)
  const { available, total, scarce } = inventorySummary((await s.dash()).products)
  const after = await menu(s, 'stock')
  assert(after.text.includes(`已上架 ${total} 款 · 有货 ${available} 款`))
  assert.equal(scarce.length, 3)
  assert.match(after.text, /售罄 1 款 · 低库存 1 款/)
  assert.match(after.text, /上游异常 1 款/)
  assert.deepEqual(after.links, ['products', 'suppliers'])
  assert.match(JSON.stringify((await menu(s, 'start')).reply), /检查上游异常/)
  assert.equal(source.calls.length, calls)
})

test('order and ticket counters track local activity without exposing private details', async (t) => {
  const s = await store(t)
  const item = local({ codes: Array.from({ length: 7 }, (_, i) => 'PRIVATE-CODE-' + i) })
  const shop = merchant({ firstProduct: item })
  const { id } = await s.open(shop)
  const token = proof()
  const row = await s.order(token, purchase(id))
  assert.equal((await menu(s, 'start')).links[0], 'orders?filter=pending')
  const message = 'PRIVATE-QUESTION'
  await s.data('/api/order/ticket', { body: message }, token)
  assert.equal((await menu(s, 'start')).links[0], 'orders?filter=tickets')
  assert.match((await menu(s, 'tickets')).text, /待回复 1 条/)
  await s.admin('orders/' + row.id + '/ticket', { body: 'PRIVATE-REPLY' })
  assert.match((await menu(s, 'tickets')).text, /待回复 0 条/)
  s.sim.fund(row.address)
  s.sim.step()
  await s.refresh(token)
  await s.order(proof(), purchase(id))
  const review = await s.order(proof(), purchase(id))
  await run(s.env.DB, "UPDATE orders SET state='review' WHERE id=?", review.id)
  const orders = await menu(s, 'orders')
  assert.match(orders.text, /待复核 1 单 · 处理中 1 单/)
  assert.match(orders.text, /累计已交付 1 单/)
  assert.deepEqual(orders.links, ['orders?filter=review', 'orders?filter=pending', 'orders'])
  assert.equal((await menu(s, 'start')).links[0], 'orders?filter=review')
  for (const command of ['start', ...callbacks]) {
    const { reply } = await menu(s, command)
    const data = JSON.stringify(reply)
    const privateData = [
      shop.name,
      shop.support,
      shop.treasury,
      item.name,
      item.price,
      'PRIVATE-',
      id,
      row.id,
      row.address,
      token,
      s.key,
      s.env.SHOP_KEY,
      s.cookie(),
    ]
    for (const value of privateData) assert(!data.includes(value))
  }
})

test('help and unknown commands are static, and malformed counters cannot enter a message', async (t) => {
  const s = await store(t)
  const { reply } = await menu(s, 'help')
  assert.deepEqual(await merchantMenu({}, s.origin, 'https://other.example/secret'), reply)
  await s.open(merchant())
  await run(s.env.DB, "UPDATE totals SET tickets='PRIVATE' WHERE id=1")
  await assert.rejects(merchantMenu({ db: s.env.DB }, s.origin, 'tickets'), /unavailable/)
})
