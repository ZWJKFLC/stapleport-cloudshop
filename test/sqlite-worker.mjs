import { submitBasket } from './basket-fixture.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createSchema } from '../migrations/upgrade.js'
import { id } from '../src/basic.js'
import { marketCatalog } from '../src/markets.js'
import { client, error, local, merchant, proof, purchase } from './shop-fixture.js'

const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')
const root = resolve(import.meta.dirname, '..')
const config = JSON.parse(readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8'))

async function inspect(db) {
  const count = db.prepare('SELECT count(*) AS n FROM sqlite_master WHERE type=?')
  const order = await db.prepare('SELECT id FROM orders').first('id')
  const held = await db.prepare("SELECT seq FROM codes WHERE state='free' ORDER BY seq LIMIT 2").all()
  const pair = held.results.map((row) => row.seq)
  const batch = await db.batch([
    db.prepare("UPDATE codes SET state='held',owner='blocked_'||seq WHERE seq IN (?,?)").bind(...pair),
    db.prepare('SELECT changes() AS n'),
    db.prepare("UPDATE codes SET state='free',owner=NULL WHERE seq IN (?,?) AND changes()=2").bind(...pair),
    db.prepare('UPDATE products SET active=0 WHERE id=?').bind('absent'),
    db.prepare('UPDATE products SET active=0 WHERE changes()=1'),
  ])
  const rejected = await db
    .batch([
      db.prepare('UPDATE products SET active=0'),
      db.prepare("UPDATE orders SET ticket='open' WHERE id=?").bind(order),
      db.prepare("UPDATE orders SET state='delivered' WHERE id=?").bind(order),
    ])
    .catch((err) => err.message)
  return {
    triggers: await count.bind('trigger').first('n'),
    missing: await db.prepare('SELECT bot_id FROM telegram_bot WHERE id=1').first(),
    changes: batch.map((entry) => entry.meta.changes),
    direct: batch[1].results[0].n,
    rejected,
    products: (await db.prepare('SELECT active,stock,held FROM products').all()).results,
  }
}

const script = buildSync({
  bundle: true,
  format: 'esm',
  target: 'es2022',
  write: false,
  stdin: {
    resolveDir: root,
    contents: `
      import { sqlite } from './src/sqlite.js'
      import { handle, tick } from './src/index.js'
      import { micro, tag } from './src/basic.js'
      import { createSchema } from './migrations/upgrade.js'
      import { telegramTable } from './migrations/telegram.js'

      export class TestShop {
        constructor(state, env) {
          this.env = { DB: state ? sqlite(state.storage) : env.DB, SHOP_KEY: env.SHOP_KEY }
          this.now = Date.now()
          this.issued = 0
          this.options = {
            clock: () => this.now,
            payments: {
              issuePayment: ({channel, createdAt}) => {
                this.issued++
                return { collectId: 'test_' + channel, address: '0x' + channel + '00000000', expiresAt: createdAt + 1800000 }
              },
              checkPayment: ({amount}) => ({
                state: 'funded', received: String(BigInt(micro(amount, 100000)) * 1000000000000n), swept: '0',
                block: 42, blockHash: '0x' + 'a'.repeat(64), time: this.now,
              }),
            },
          }
        }

        async fetch(request) {
          const path = new URL(request.url).pathname
          if (path === '/test/v2') {
            const db = this.env.DB
            const fingerprint = await tag({ env: this.env }, 'schema', 'v1')
            await db.batch([
              ...createSchema.map((q) => db.prepare(q)),
              db.prepare('INSERT INTO app_meta(id,version,key_tag) VALUES(1,2,?)').bind(fingerprint)
            ])
            return Response.json({ ok:true })
          }
          if (path === '/test/verify') {
            const db = this.env.DB
            const version = await db.prepare('SELECT version FROM app_meta').first('version')
            const violations = await db.prepare('PRAGMA foreign_key_check').all()
            return Response.json({ version, violations:violations.results })
          }
          if (path === '/test/failure') {
            const db = this.env.DB
            await db.batch([
              db.prepare('CREATE TABLE test_failure(stop INTEGER NOT NULL)'),
              db.prepare('INSERT INTO test_failure VALUES(1)'),
              db.prepare("CREATE TRIGGER test_rollback BEFORE UPDATE OF version ON app_meta WHEN NEW.version=3 AND (SELECT stop FROM test_failure)=1 BEGIN SELECT RAISE(ABORT,'test_rollback'); END"),
            ])
            return Response.json({ ok:true })
          }
          if (path === '/test/resume') {
            await this.env.DB.prepare('UPDATE test_failure SET stop=0').run()
            return Response.json({ ok:true })
          }
          if (path === '/test/sql') {
            await this.env.DB.prepare(telegramTable).run()
            return Response.json(await (${inspect})(this.env.DB))
          }
          if (path === '/test/tick') {
            this.now += 15000
            return Response.json({ handled: await tick(this.env, this.options), issued: this.issued })
          }
          return handle(request, this.env, this.options)
        }
      }

      let d1
      export default {
        fetch(request, env) {
          if (new URL(request.url).hostname === 'd1.example') {
            d1 ??= new TestShop(null, env)
            return d1.fetch(request)
          }
          return env.STORE.getByName('shop').fetch(request)
        },
      }
    `,
  },
}).outputFiles[0].text

const bindings = { SHOP_KEY: 'shop_' + id() + id() }
const mf = new Miniflare(
  convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: 0,
    telemetry: { enabled: false },
    workers: [
      {
        name: 'sqlite-test',
        script,
        modules: true,
        compatibilityDate: config.compatibility_date,
        compatibilityFlags: config.compatibility_flags,
        d1Databases: { DB: 'd1-' + id() },
        durableObjects: { STORE: { className: 'TestShop', useSQLite: true } },
        bindings,
        outboundService: () => new Response(null, { status: 503 }),
      },
    ],
  }),
)

const legacy = process.argv.includes('--legacy')

async function upgradeLifecycle(shop, buyer) {
  const old = await shop.lookup(buyer)
  const product = await shop.admin('product', local({ price: '1', codes: ['HELD-KEY'] }))
  const pending = proof()
  const before = await shop.order(pending, purchase(product.id, { price: '1' }))
  const prev = await shop.dash()
  assert.equal(prev.retailMinimum, '1')
  assert.deepEqual(await shop.data('/test/verify'), { version: 2, violations: [] })
  const input = { minimum: '0.1', key: shop.key }
  await shop.data('/test/failure')
  await error(shop.request('/api/admin/retail/minimum', input, 'admin'), 409, 'retail_upgrade_failed')
  assert.deepEqual(await shop.data('/test/verify'), { version: 2, violations: [] })
  assert.deepEqual(await shop.dash(), prev)
  assert.deepEqual(await shop.lookup(buyer), old)
  assert.deepEqual(await shop.lookup(pending), before)
  await shop.data('/test/resume')
  const res = await shop.request('/api/admin/retail/minimum', input, 'admin')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, minimum: '0.1' })
  assert.deepEqual(await shop.data('/test/verify'), { version: 3, violations: [] })
  const next = await shop.dash()
  assert.equal(next.retailMinimum, '0.1')
  assert.equal(prev.paymentMarkets, undefined)
  assert.deepEqual(next, {
    ...prev, retailMinimum: '0.1',
    paymentMarkets: {
      version: 0, enabled: [marketCatalog[0].id], choices: marketCatalog, supported: marketCatalog.map((m) => m.id),
    },
  })
  assert.deepEqual(await shop.lookup(buyer), old)
  assert.deepEqual(await shop.lookup(pending), before)
  await shop.data('/test/tick')
  assert.deepEqual((await shop.lookup(pending)).codes, ['HELD-KEY'])
  await microLifecycle(shop)
}

async function microLifecycle(shop) {
  assert.equal((await shop.dash()).retailMinimum, '0.1')
  const sku = await shop.admin('product', local({ price: '0.1', codes: ['MICRO-KEY'] }))
  const token = proof()
  const order = await shop.order(token, purchase(sku.id, { price: '0.1', expectedAmount: '0.1' }))
  assert.equal(order.amount, '0.1')
  await shop.data('/test/tick')
  assert.deepEqual((await shop.lookup(token)).codes, ['MICRO-KEY'])
}

async function memberLifecycle(client, product, buyer) {
  const levels = [
    { name: 'First', minimum: '1', percent: '5' },
    { name: 'Second', minimum: '10', percent: '10' },
  ]
  await client.admin('loyalty', { version: 0, active: true, levels })
  const member = await client.data('/api/order/loyalty', {}, buyer)
  assert.equal(member.name, 'First')
  assert.match(member.code, /^VIP-[A-F0-9]{20}$/)
  const { id: referral } = await client.admin('referrals', { name: 'books', percent: '3', active: true })
  const body = purchase(product, { coupon: member.code, expectedAmount: '4.9875', referral })
  const quote = await client.data('/api/quote', body)
  assert.equal(quote.amount, body.expectedAmount)
  const next = proof()
  const pending = await client.order(next, body)
  assert.equal(pending.state, 'pending')
  await client.data('/test/tick')
  assert.equal((await client.lookup(next)).state, 'delivered')
  const card = await client.data('/api/order/loyalty', {}, next)
  assert.deepEqual(card, { code: member.code, name: 'Second', percent: '10' })
  assert.equal((await client.admin('loyalty')).repeatOrders, 1)
  const [source] = (await client.admin('referrals')).sources
  assert.deepEqual([source.orders, source.delivered, source.amount, source.estimate], [1, 1, '4.9875', '0.149625'])
  const rule = { path: '/buy/18', productId: product, enabled: true, version: 0 }
  assert.deepEqual(await client.admin('redirects', rule), { ok: true, version: 1 })
  assert.equal((await client.admin('redirects')).rules[0].productId, product)
  const moved = await client.request('/buy/18?source=old')
  assert.equal(moved.status, 301)
  assert.equal(moved.headers.get('location'), '/p/' + product)
  const plan = { rules: [
    { ...rule, enabled: false, version: 1 },
    ...Array.from({ length: 399 }, (_, i) => ({ ...rule, path: '/products/' + '迁'.repeat(93) + i })),
  ] }
  assert.deepEqual(await client.admin('redirects/bulk', plan), { ok: true, updated: 400 })
  await error(client.request('/api/admin/redirects/bulk', plan, 'admin'), 409, 'conflict')
  assert.equal((await client.request('/buy/18')).status, 404)
  assert.equal((await client.request(plan.rules[1].path)).headers.get('location'), '/p/' + product)
  const restore = { rules: (await client.admin('redirects')).rules.map((r) => ({ ...r, enabled: true })) }
  assert.deepEqual(await client.admin('redirects/bulk', restore), { ok: true, updated: 400 })
  assert.equal((await client.request('/buy/18')).status, 301)
  const { version } = (await client.dash()).products.find((p) => p.id === product)
  const sale = { price: '2.000001', startsAt: 0, endsAt: 253402300799999 }
  await client.admin('sale', { productId: product, sale, version })
  const current = (await client.data('/api/shop')).products.find((p) => p.id === product)
  assert.equal(current.price, sale.price)
  assert.equal(current.sale.regularPrice, '5.25')
  const offer = purchase(product, { price: sale.price, version: current.version })
  await error(client.request('/api/orders', purchase(product), proof()), 409, 'price_changed')
  const cost = (await client.admin('costs')).items.find((p) => p.id === product)
  const planCost = { items: [{ id: product, productVersion: cost.productVersion, version: 0, unitCost: '1.123456' }] }
  assert.deepEqual(await client.admin('costs', planCost), { ok: true, updated: 1 })
  await error(client.request('/api/admin/costs', planCost, 'admin'), 409, 'conflict')
  const timed = await client.order(proof(), offer)
  assert.equal(timed.amount, sale.price)
  await client.data('/test/tick')
  const margins = await client.admin('reports')
  assert.equal(margins.profit.cost, '1.123456')
  assert.equal(margins.profit.covered, 1)
  assert.equal(margins.profit.missing, margins.totals.delivered - 1)
  const items = (await client.dash()).products.map(({ id, version }) => ({ id, version, price: '3.141593' }))
  const edit = { action: 'price', items }
  assert.deepEqual(await client.admin('products/bulk', edit), { ok: true, updated: items.length })
  await error(client.request('/api/admin/products/bulk', edit, 'admin'), 409, 'conflict')
  assert((await client.dash()).products.every((p) => p.price === '3.141593' && !p.tiers && !p.sale))
  const translated = {
    id: product, version: 0, productVersion: (await client.dash()).products.find((p) => p.id === product).version,
    name: 'Orchard', description: 'A field guide.', category: 'Book', variant: '',
    seoTitle: '', seoDescription: '', enabled: true,
  }
  assert.deepEqual(await client.admin('english', translated), { ok: true, version: 1 })
  await error(client.request('/api/admin/english', translated, 'admin'), 409, 'conflict')
  const published = await client.request('/en/p/' + product)
  assert.equal(published.status, 200)
  assert.match(await published.text(), /Orchard/)
  await client.admin('categories', {
    slug: 'books', category: '授权码', title: '挑选软件', description: '检查系统版本',
    enTitle: 'Books', enDescription: 'Verify version.', rank: 1, published: true, version: 0,
  })
  const { entries } = await client.admin('changes')
  assert(entries.every((e) => e.at > 0))
  for (const event of ['open', 'product', 'login', 'price', 'loyalty', 'cost', 'referral'])
    assert(entries.some((e) => e.event === event), event)
  assert(!entries.some((e) => e.event === 'unpublish'))
  const { counts } = await client.admin('discovery')
  assert.equal(counts.english, 1)
  assert.equal(counts.categories, 2)
  assert.equal((await client.request('/en/c/books')).status, 200)
  await client.admin('product', local({ id: product, price: '3.141593', codes: [], description: 'Revised' }))
  assert.equal((await client.request('/en/p/' + product)).status, 404)
  assert.equal((await client.admin('english')).items[0].stale, true)
  assert.equal((await client.request('/en/c/books')).status, 404)
  assert.equal((await client.request('/c/books')).status, 200)
}

try {
  const send = async (req) =>
    mf.dispatchFetch(req.url, {
      method: req.method,
      redirect: 'manual',
      headers: Object.fromEntries(req.headers),
      body: req.body ? await req.arrayBuffer() : undefined,
    })
  const shop = await client(send, bindings)
  if (legacy) await shop.data('/test/v2')
  assert.equal((await shop.data('/api/shop')).shop, null)
  const codes = Array.from({ length: 25 }, (_, i) => 'test-license-' + i)
  const product = await shop.open(merchant({ firstProduct: local({ codes }) }))
  assert.equal(product.added, 25)
  assert.equal((await shop.admin('stock', { id: product.id, codes })).added, 0)
  await shop.admin('coupon', { code: 'HALF', discount: '0.5', limit: 1, active: true })

  const buyer = proof()
  const order = purchase(product.id, { quantity: 10, coupon: 'HALF' })
  const [first, retry] = await Promise.all([shop.order(buyer, order), shop.order(buyer, order)])
  assert.equal(first.id, retry.id)
  assert.equal(first.amount, '52')
  assert.deepEqual(first.codes, [])
  await error(shop.request('/api/orders', order, proof()), 409, 'invalid_coupon')
  await error(shop.request('/api/orders', purchase(product.id), buyer), 409, 'conflict')

  const sql = await shop.data('/test/sql')
  assert.equal(sql.triggers, createSchema.filter((q) => q.startsWith('CREATE TRIGGER')).length)
  assert.equal(sql.missing, null)
  assert.deepEqual(sql.changes, [4, 0, 4, 0, 0])
  assert.equal(sql.direct, 2)
  assert.match(sql.rejected, /not_confirmed/)
  assert.deepEqual(sql.products, [{ active: 1, stock: 15, held: 10 }])
  assert.equal((await shop.lookup(buyer)).state, 'pending')

  assert.deepEqual(await shop.data('/test/tick'), { handled: true, issued: 1 })
  const delivered = await shop.order(buyer, order)
  assert.equal(delivered.id, first.id)
  assert.equal(delivered.state, 'delivered')
  assert.deepEqual(delivered.codes, codes.slice(0, 10))
  assert.deepEqual(await shop.data('/test/tick'), { handled: false, issued: 1 })
  const dash = await shop.dash()
  assert.equal(dash.orders.length, 1)
  assert.equal(dash.coupons[0].used, 1)
  assert.equal(dash.stats.sales, '52')
  assert.equal(dash.stats.delivered, 1)
  assert.equal(dash.stats.openTickets, 0)
  const { stock, held, sold } = dash.products[0]
  assert.deepEqual([stock, held, sold], [15, 0, 10])
  const basket = await submitBasket(shop, product.id)
  assert.deepEqual(await shop.data('/test/tick'), { handled: true, issued: 2 })
  const combined = await shop.lookup(basket.buyer)
  assert.equal(combined.state, 'delivered')
  assert.deepEqual(combined.items[0].codes, codes.slice(10, 12))
  assert.equal(combined.items[1].instructions, 'SECOND-GUIDE')
  assert.deepEqual(combined.codes, [...codes.slice(10, 12), 'SECOND-KEY'])
  await memberLifecycle(shop, product.id, basket.buyer)
  const d1 = await client(send, bindings, 'https://d1.example')
  if (legacy) await d1.data('/test/v2')
  const sku = await d1.open(merchant({ firstProduct: local({ codes: ['d1-one', 'd1-two', 'd1-three'] }) }))
  const paid = proof()
  await d1.order(paid, purchase(sku.id))
  await d1.data('/test/tick')
  assert.equal((await d1.lookup(paid)).state, 'delivered')
  await memberLifecycle(d1, sku.id, paid)
  if (legacy) {
    await upgradeLifecycle(shop, basket.buyer)
    await upgradeLifecycle(d1, paid)
    console.log('PASS workerd/SQLite DO + D1 v2 to v3 · rollback, paid, pending and 0.1 USDT checkout')
  } else {
    await microLifecycle(shop)
    await microLifecycle(d1)
    console.log('PASS workerd/SQLite DO + D1 v3 · fresh 0.1 USDT checkout')
  }
  console.log('PASS workerd/D1 + SQLite DO · membership, checkout, delivery, referrals, redirects, bilingual pages and categories, timed sales and atomic price updates')
  console.log('PASS workerd/SQLite DO · multi-product checkout, shared coupon and grouped delivery')
  console.log('PASS workerd/SQLite DO · migrations, triggers, changes, rollback, checkout, retry and delivery')
} finally {
  await mf.dispose()
}
