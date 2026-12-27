import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { guards } from '../migrations/guards.js'
import { id } from '../src/basic.js'
import { client, error, local, merchant, proof, purchase } from './shop-fixture.js'

const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')
const root = resolve(import.meta.dirname, '..')
const config = JSON.parse(readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8'))

async function inspect(db) {
  const count = db.prepare('SELECT count(*) AS n FROM sqlite_master WHERE type=?')
  const order = await db.prepare('SELECT id FROM orders').first('id')
  const held = await db.prepare('SELECT seq FROM codes WHERE owner=? ORDER BY seq LIMIT 2').bind(order).all()
  const pair = held.results.map((row) => row.seq)
  const batch = await db.batch([
    db.prepare("UPDATE codes SET state='free',owner=NULL WHERE seq IN (?,?)").bind(...pair),
    db.prepare('SELECT changes() AS n'),
    db.prepare("UPDATE codes SET state='held',owner=? WHERE seq IN (?,?) AND changes()=2").bind(order, ...pair),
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
      import { micro } from './src/basic.js'
      import { telegramTable } from './migrations/telegram.js'

      export class TestShop {
        constructor(state, env) {
          this.env = { DB: sqlite(state.storage), SHOP_KEY: env.SHOP_KEY }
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
                state: 'funded', received: String(BigInt(micro(amount)) * 1000000000000n), swept: '0',
                block: 42, blockHash: '0x' + 'a'.repeat(64), time: this.now,
              }),
            },
          }
        }

        async fetch(request) {
          const path = new URL(request.url).pathname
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

      export default {
        fetch(request, env) { return env.STORE.getByName('shop').fetch(request) },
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
        durableObjects: { STORE: { className: 'TestShop', useSQLite: true } },
        bindings,
        outboundService: () => new Response(null, { status: 503 }),
      },
    ],
  }),
)

try {
  const send = async (req) =>
    mf.dispatchFetch(req.url, {
      method: req.method,
      headers: Object.fromEntries(req.headers),
      body: req.body ? await req.arrayBuffer() : undefined,
    })
  const shop = await client(send, bindings)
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
  assert.equal(sql.triggers, guards.length)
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
  console.log('PASS workerd/SQLite DO · migrations, triggers, changes, rollback, checkout, retry and delivery')
} finally {
  await mf.dispose()
}
