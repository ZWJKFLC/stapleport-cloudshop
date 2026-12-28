import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { id } from '../src/basic.js'
import { client, local, merchant, proof, purchase, treasury } from './shop-fixture.js'

const root = resolve(import.meta.dirname, '..')
const config = JSON.parse(readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8'))
const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')
const epoch = 1800000000000
const history = 512

function metered(storage, stats) {
  function exec(query, ...args) {
    stats.statements++
    const cursor = storage.sql.exec(query, ...args)
    function collect(result) {
      const { rowsRead, rowsWritten } = cursor
      if (!Number.isSafeInteger(rowsRead) || !Number.isSafeInteger(rowsWritten))
        throw new Error('SQLite cursor row counters unavailable')
      stats.cursors++
      stats.rowsRead += rowsRead
      stats.rowsWritten += rowsWritten
      if (/^SELECT total_changes\(/i.test(query)) stats.changesChecks++
      if ((rowsRead >= 60 && /^\s*SELECT\b/i.test(query)) || /^\s*WITH cards AS\b/i.test(query))
        stats.queries.push({ query, args, rowsRead })
      return result
    }
    return { one: () => collect(cursor.one()), toArray: () => collect(cursor.toArray()) }
  }
  return { sql: { exec }, transactionSync: (fn) => storage.transactionSync(fn) }
}

function seed(storage, { pid, count, now }, ip) {
  const { sql } = storage
  storage.transactionSync(() => {
    for (let i = 0; i < count; i++) {
      const created = now - (count - i) * 3600000
      const key = (i + 1).toString(16).padStart(32, '0')
      const order = 'o_' + key
      sql.exec(
        `INSERT INTO orders(id,proof,product,name,amount,price,qty,origin,payment_mode,channel,
          treasury,created,expires,ip,updated)
         SELECT ?,?,p.id,p.name,p.price,p.price,1,p.origin,s.payment_mode,?,s.treasury,?,?,?,?
         FROM products p JOIN shop s ON s.id=1 WHERE p.id=?`,
        order, key.repeat(2), key, created, created + 1800000, ip, created, pid,
      )
      if (i % 2 === 0) {
        sql.exec("UPDATE orders SET state='expired',updated=expires WHERE id=?", order)
      } else {
        sql.exec(
          "UPDATE orders SET state='pending',address=?,collect_id=?,updated=created+1000 WHERE id=?",
          '0x' + key + '00000000', 'history_' + key, order,
        )
        sql.exec(
          `UPDATE orders SET state='delivered',block=100,block_hash=?,block_time=created+20000,
           accepted=amount||'000000000000',received=amount||'000000000000',swept=amount||'000000000000',
           verified=created+30000,updated=created+30000 WHERE id=?`,
          '0x' + 'b'.repeat(64), order,
        )
      }
    }
  })
  return sql.exec(`SELECT COUNT(*) AS total,SUM(state='expired') AS expired,SUM(state='delivered') AS delivered,
    (SELECT count(*) FROM codes WHERE state='sent') AS sent FROM orders`).one()
}

function shopClass({ sqlite, handle, tick, initialize, micro, tag, metered, seed }) {
  return class {
    constructor(state, env) {
      this.storage = state.storage
      this.env = env
    }

    async fetch(request) {
      const path = new URL(request.url).pathname
      const now = Number(request.headers.get('x-time'))
      const state = request.headers.get('x-payment')
      const clock = () => now
      const { storage } = this
      const stats = { statements: 0, changesChecks: 0, cursors: 0, rowsRead: 0, rowsWritten: 0, queries: [] }
      const db = sqlite(metered(storage, stats))
      const env = { ...this.env, DB: db }
      if (path === '/__init') {
        const setup = await initialize({ env, db, clock })
        const { activation_code: code } = storage.sql.exec('SELECT activation_code FROM shop_activation WHERE id=1').one()
        return Response.json({ ...setup, code })
      }
      if (path === '/__history') {
        const ip = await tag({ env }, 'buyer-ip', request.headers.get('cf-connecting-ip') || 'local')
        return Response.json(seed(storage, await request.json(), ip))
      }
      if (path === '/__catalogue') {
        storage.sql.exec(
          `WITH RECURSIVE items(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM items WHERE n<198)
           INSERT INTO products(id,name,category,description,price,active,origin,created,updated)
           SELECT 'p_'||printf('%032x',n),'Item '||n,'','',5250000,1,'local',?-n,?-n FROM items`,
          now, now,
        )
        return Response.json(storage.sql.exec('SELECT count(*) AS products FROM products WHERE active=1').one())
      }
      if (path === '/__check')
        return Response.json(storage.sql.exec('SELECT count(DISTINCT ip) AS buyers FROM orders').one())
      const options = {
        quick: true,
        clock,
        payments: {
          issuePayment: ({ channel, createdAt }) => ({
            address: '0x' + channel + '00000000',
            collectId: 'fixture_' + channel,
            expiresAt: createdAt + 1800000,
          }),
          checkPayment: ({ amount }) => {
            const received = state === 'pending' ? '0' : String(BigInt(micro(amount)) * 1000000000000n)
            return {
              state,
              received,
              swept: state === 'collected' ? received : '0',
              block: state === 'collected' ? 102 : 101,
              blockHash: '0x' + 'a'.repeat(64),
              time: now,
            }
          },
        },
      }
      let response
      if (path === '/__tick') response = Response.json(await tick(env, options))
      else if (path === '/__resume') response = Response.json(await initialize({ env, db, clock }))
      else response = await handle(request, env, options)
      stats.queries = stats.queries.map(({ query, args, rowsRead }) => ({
        sql: query.trim().replace(/\s+/g, ' '),
        plan: storage.sql.exec('EXPLAIN QUERY PLAN ' + query, ...args).toArray().map((r) => r.detail),
        rowsRead,
      }))
      const headers = new Headers(response.headers)
      headers.set('x-sample', JSON.stringify(stats))
      return new Response(response.body, { status: response.status, headers })
    }
  }
}

function build() {
  const contents = `
    import { handle, tick } from './src/index.js'
    import { sqlite } from './src/sqlite.js'
    import { micro, tag } from './src/basic.js'
    import { initialize } from './src/quick.js'
    export const TestShop = (${shopClass})({
      sqlite, handle, tick, initialize, micro, tag, metered: ${metered}, seed: ${seed}
    })
    export default {
      fetch(request, env) { return env.STORE.getByName(request.headers.get('x-profile')).fetch(request) }
    }`
  return buildSync({
    stdin: { contents, resolveDir: root },
    bundle: true,
    format: 'esm',
    target: 'es2022',
    write: false,
  }).outputFiles[0].text
}

const bindings = {
  SHOP_KEY: 'shop_' + id() + id(),
  SHOP_TREASURY: treasury,
  TELEGRAM_BOT_TOKEN: '1000:' + 'fixture'.repeat(4),
}
let outbound = 0
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1',
  port: 0,
  telemetry: { enabled: false },
  workers: [{
    name: 'capacity-do',
    script: build(),
    modules: true,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    durableObjects: { STORE: { className: 'TestShop', useSQLite: true } },
    bindings,
    outboundService() {
      outbound++
      return new Response(null, { status: 503 })
    },
  }],
}))

const metrics = []
const plans = new Map()

async function profile(name, count) {
  let now = epoch
  let payment = 'pending'
  let lastHeaders
  const shop = await client(async (req) => {
    const headers = Object.fromEntries(req.headers)
    headers['x-profile'] = name
    headers['x-time'] = String(now)
    headers['x-payment'] = payment
    return mf.dispatchFetch(req.url, {
      method: req.method, headers, body: req.body ? await req.arrayBuffer() : undefined,
    })
  }, bindings)

  async function sample(action, path, body, auth) {
    const response = await shop.request(path, body, auth)
    lastHeaders = response.headers
    const result = lastHeaders.get('content-type').includes('application/json')
      ? await response.json() : await response.text()
    const label = name + '/' + action
    assert.equal(response.status, 200, label + ' ' + (result.error ?? ''))
    const { queries, cursors, ...stats } = JSON.parse(lastHeaders.get('x-sample'))
    assert(cursors > 0, label + ' missing SQLite cursors')
    assert.equal(cursors, stats.statements, label + ' incomplete row counters')
    metrics.push({ name: label, ...stats })
    for (const { sql, plan, rowsRead } of queries) {
      if (!plans.has(sql)) plans.set(sql, { sql, plan, samples: [] })
      plans.get(sql).samples.push({ name: label, rowsRead })
    }
    return result
  }
  const admin = (action, path, body) => sample(action, '/api/admin/' + path, body, 'admin')
  const codes = (prefix, size) => Array.from({ length: size }, (_, i) => prefix + i)
  const { code, ...setup } = await shop.data('/__init')
  assert.deepEqual(setup, { demo: false })
  await shop.admin('activate', { code })
  await sample('login', '/api/admin/login', { key: shop.key })
  await shop.admin('payment-mode', { paymentMode: 'hosted' })
  await shop.admin('shop', merchant())
  const first = await admin('product-25', 'product', local({ codes: codes('A-', 25) }))
  const second = await shop.admin('product', local({ name: '双语字典', price: '3', codes: codes('B-', 25) }))
  assert.equal(first.added, 25)
  if (count) {
    for (let i = 0; i < count / 2; i += 25) {
      const stock = codes('H-' + i + '-', Math.min(25, count / 2 - i))
      const result = await shop.admin('stock', { id: first.id, codes: stock })
      assert.equal(result.added, stock.length)
    }
    const seeded = await shop.data('/__history', { pid: first.id, count, now })
    assert.deepEqual(seeded, { total: count, expired: count / 2, delivered: count / 2, sent: count / 2 })
  }
  async function browse(prefix, size) {
    assert.match(await sample(prefix + 'home', '/'), /application\/ld\+json/)
    const { products } = await sample(prefix + 'shop', '/api/shop')
    assert.equal(products.length, size)
    assert.equal((await sample(prefix + 'summary', '/api/shop?summary=1')).products.length, 0)
    assert((await sample(prefix + 'product', '/p/' + first.id)).includes(local().name))
    return products
  }
  const products = await browse('', 2)
  assert.deepEqual(products.map((p) => p.stock), [25, 25])
  assert.deepEqual(await sample('resume', '/__resume'), { demo: false })
  assert.equal(await sample('idle-priority', '/__tick'), false)
  now += 60000
  assert.equal(await sample('idle', '/__tick'), false)

  async function buy(prefix, body, amount, quantity) {
    payment = 'pending'
    const token = proof()
    const order = async (key, path, input) => (await sample(prefix + key, path, input, token)).order
    assert.equal((await sample(prefix + 'quote', '/api/quote', body)).amount, amount)
    const pending = await order('create', '/api/orders', body)
    assert.equal(pending.state, 'pending')
    assert.equal(pending.amount, amount)
    assert.equal((await order('retry', '/api/orders', body)).id, pending.id)
    assert.equal((await order('pending-read', '/api/order')).state, 'pending')
    now += 15000
    assert.equal((await order('pending-refresh', '/api/order/refresh', {})).state, 'pending')
    now += 15000
    payment = 'funded'
    const delivered = await order('confirm', '/api/order/refresh', {})
    assert.equal(delivered.state, 'delivered')
    assert.equal(delivered.codes.length, quantity)
    if (body.items)
      assert.deepEqual(delivered.items.map((line) => line.codes.length), body.items.map((item) => item.quantity))
    assert.deepEqual((await order('delivered-read', '/api/order')).codes, delivered.codes)
    const waiting = await admin(prefix + 'sweep-list', 'sweep')
    assert.deepEqual(waiting.rows.map((row) => row.id), [pending.id])
    now += 61000
    payment = 'collected'
    assert.equal(await sample(prefix + 'settle', '/__tick'), true)
    const detail = await admin(prefix + 'detail', 'orders/' + pending.id)
    assert.equal(detail.order.settlement, 'swept')
    return { token, id: pending.id }
  }

  const single = await buy('single/', purchase(first.id), '5.25', 1)
  const items = [first.id, second.id].map((productId, index) => {
    const { price, version } = products.find((p) => p.id === productId)
    return { productId, quantity: index === 0 ? 2 : 1, price, version }
  })
  const cart = { productId: 'p_basket', items, expectedAmount: '13.5' }
  await buy('cart/', cart, cart.expectedAmount, 3)
  assert.equal((await shop.data('/__check')).buyers, 1)

  const path = 'orders/' + single.id + '/ticket'
  const ticket = await sample('ticket/open', '/api/order/ticket', { body: '使用说明？' }, single.token)
  assert.equal(ticket.order.ticket.status, 'open')
  const tickets = await admin('ticket/list', 'orders?filter=tickets')
  assert.deepEqual(tickets.orders.map((row) => row.id), [single.id])
  await admin('ticket/reply', path, { body: '请查看商品说明。' })
  const thread = (await sample('ticket/read', '/api/order', undefined, single.token)).order.ticket
  assert.deepEqual(thread.messages.map((m) => m.role), ['buyer', 'merchant'])
  await admin('ticket/close', path, { close: true })
  const dashboard = await admin('dashboard', 'dashboard')
  assert.equal(dashboard.stats.openTickets, 0)
  assert.equal(dashboard.stats.delivered, count / 2 + 2)
  assert.equal(dashboard.stats.unswept, '0')
  const inventory = await admin('inventory', 'inventory')
  assert.equal(inventory.batches.reduce((n, row) => n + row.sent, 0), count / 2 + 4)
  const batch = inventory.batches.find((row) => row.productId === second.id)
  assert.equal((await admin('inventory-batch', 'inventory?batch=' + batch.id)).items.length, 20)
  assert.deepEqual((await admin('inventory-empty', 'inventory?state=held')).batches, [])
  assert.deepEqual((await admin('inventory-no-disabled', 'inventory?state=disabled')).batches, [])

  const report = await admin('report/30d', 'reports')
  assert.equal(report.totals.orders, count + 2)
  assert.equal(report.cartOrders, 1)
  const today = report.filters.to
  const daily = await admin('report/1d', 'reports?from=' + today + '&to=' + today)
  assert(daily.totals.orders >= 2 && daily.totals.orders <= 26)
  const rare = await admin('report/one-sku', 'reports?product=' + second.id)
  assert.equal(rare.totals.orders, 1)
  if (count) {
    const next = await admin('report/next', 'reports?cursor=' + report.next)
    assert.equal(next.offset, report.orders.length)
    assert.notEqual(next.orders[0].id, report.orders[0].id)
  }
  await admin('report/csv', 'reports/orders.csv')
  assert.equal(Number(lastHeaders.get('x-report-rows')), Math.min(count + 2, 500))
  if (count) {
    const cursor = lastHeaders.get('x-report-next')
    assert(cursor)
    await admin('report/csv-next', 'reports/orders.csv?cursor=' + cursor)
    assert.equal(Number(lastHeaders.get('x-report-rows')), count + 2 - 500)
    assert.equal(lastHeaders.has('x-report-next'), false)
    assert.equal((await shop.data('/__catalogue')).products, 200)
    const catalogue = await browse('200-sku/', 200)
    assert.equal((await admin('200-sku/dashboard', 'dashboard')).products.length, 200)
    now = epoch + 300000
    assert.equal(await sample('200-sku/idle-priority', '/__tick'), false)
    await buy('200-sku/single/', purchase(first.id), '5.25', 1)
    await buy('200-sku/cart/', cart, cart.expectedAmount, 3)
    const lines = catalogue.filter((p) => p.stock === 0).slice(0, 10)
    assert.equal(lines.length, 10)
    for (const p of lines) {
      const result = await shop.admin('stock', { id: p.id, codes: ['cart-' + p.id] })
      assert.equal(result.added, 1)
    }
    const large = {
      productId: 'p_basket',
      expectedAmount: '52.5',
      items: lines.map(({ id, price, version }) => ({ productId: id, price, version, quantity: 1 })),
    }
    await buy('200-sku/cart-10/', large, large.expectedAmount, 10)
    for (let i = 0; i < 16; i++) {
      const stock = { id: first.id, codes: codes('extra-' + i + '-', 25) }
      const result = i === 0 ? await admin('replenish-25', 'stock', stock) : await shop.admin('stock', stock)
      assert.equal(result.added, 25)
    }
    const page = await admin('inventory-large', 'inventory')
    assert.equal(page.batches.length, 20)
    assert(page.next)
    const rest = await admin('inventory-rest', 'inventory?cursor=' + page.next)
    assert.equal(rest.next, null)
    const allBatches = [...page.batches, ...rest.batches]
    const total = allBatches.reduce((n, row) => n + row.total, 0)
    assert.equal(total, 50 + count / 2 + 10 + 16 * 25)
    assert.deepEqual((await admin('inventory-large-empty', 'inventory?state=held')).batches, [])
    assert.deepEqual((await admin('inventory-large-no-disabled', 'inventory?state=disabled')).batches, [])
    for (const state of ['free', 'sent']) {
      const expected = allBatches.filter((row) => row[state] > 0)
      const result = await admin('inventory-' + state, 'inventory?state=' + state)
      assert.deepEqual(result.batches, expected.slice(0, 20))
      if (result.next) {
        const next = await admin('inventory-' + state + '-next', 'inventory?state=' + state + '&cursor=' + result.next)
        assert.deepEqual(next.batches, expected.slice(20))
        assert.equal(next.next, null)
      } else assert(expected.length <= 20)
    }
    const selected = await admin('inventory-one-sku', 'inventory?product=' + second.id)
    assert.deepEqual(selected.batches.map((row) => row.id), [batch.id])
    payment = 'pending'
    assert.equal((await shop.order(proof(), purchase(second.id, { price: '3' }))).state, 'pending')
    const recent = page.batches[0]
    await shop.admin('inventory/disable', { batch: recent.id, productId: recent.productId, seq: recent.id })
    const held = await admin('inventory-held', 'inventory?state=held')
    const scoped = await admin('inventory-held-sku', 'inventory?state=held&product=' + second.id)
    assert.deepEqual(held, scoped)
    assert.deepEqual(held.batches.map((row) => [row.id, row.held, row.total]), [[batch.id, 1, 25]])
    const disabled = await admin('inventory-disabled', 'inventory?state=disabled')
    assert.deepEqual(disabled.batches.map((row) => [row.id, row.disabled, row.total]), [[recent.id, 1, 25]])
    const full = { batch: recent.id, productId: recent.productId, all: true }
    assert.equal((await shop.admin('inventory/disable', full)).changed, 24)
    const whole = await admin('inventory-disabled-batch', 'inventory?state=disabled')
    assert.deepEqual(whole.batches.map((row) => [row.id, row.disabled, row.total]), [[recent.id, 25, 25]])
  }
}

function checkGrowth() {
  const rows = new Map(metrics.map((m) => [m.name, m]))
  function compare(label, reference, extra = 0) {
    const row = rows.get(label)
    const base = rows.get(reference)
    assert(row.rowsRead <= base.rowsRead * 1.5 + extra + 8,
      label + ' read ' + row.rowsRead + ' rows vs ' + reference + ' ' + base.rowsRead)
    assert(row.rowsWritten <= base.rowsWritten * 1.5 + 2,
      label + ' wrote ' + row.rowsWritten + ' rows vs ' + reference + ' ' + base.rowsWritten)
  }
  for (const label of rows.keys()) {
    if (!label.startsWith('fresh/')) continue
    const action = label.slice('fresh/'.length)
    if (/^(report\/|inventory$)/.test(action)) continue
    compare('history/' + action, label, action === 'dashboard' ? 80 : 0)
    if (rows.has('history/200-sku/' + action)) {
      const extra = ['home', 'shop', 'dashboard'].includes(action) ? 250 : 0
      compare('history/200-sku/' + action, 'history/' + action, extra)
    }
  }
  compare('history/inventory-one-sku', 'fresh/inventory')
  compare('history/inventory-large-empty', 'fresh/inventory-empty', 220)
  compare('history/inventory-large-no-disabled', 'fresh/inventory-no-disabled')
  compare('history/inventory-held', 'history/inventory-held-sku', 220)
  compare('history/inventory-disabled', 'history/inventory-one-sku')
  compare('history/inventory-disabled-batch', 'history/inventory-batch')
  for (const row of metrics.filter((m) => m.name.includes('/inventory')))
    assert.equal(row.rowsWritten, 0, row.name + ' wrote rows while listing stock')
  assert(rows.get('history/report/csv-next').rowsRead < rows.get('history/report/csv').rowsRead / 3,
    'CSV tail page reread the first page')
  assert(rows.get('history/200-sku/cart-10/create').rowsRead < rows.get('history/cart/create').rowsRead * 7,
    'Large cart creation read excessive rows')
}

try {
  await profile('fresh', 0)
  await profile('history', history)
  assert.equal(outbound, 0)
  checkGrowth()
  const result = {
    scope: 'Local workerd SQLite DO cursor rows after consumption, including total_changes() checks. ' +
      'Simulated payments, notifications disabled. Excludes initial provisioning, fixture writes, ' +
      'EXPLAIN, vault access and alarm scheduling. No CPU, pricing or throughput estimates.',
    data: 'Two local SKUs with 25 available codes each. A separate shop also has 512 earlier same-IP ' +
      'orders in 30 days (256 expired, 256 delivered). Both buy one item then three across two SKUs. ' +
      'The second shop then expands to 200 active SKUs, repeats checkout including a ten-SKU cart, ' +
      'and imports 400 extra codes (716 codes in 39 batches overall). Final stock filters include ' +
      'one pending reservation and a disabled selection growing from one code to a full 25-code batch.',
    metrics,
    plans: [...plans.values()],
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2))
  else {
    console.log(result.scope)
    console.log(result.data)
    console.table(metrics)
    for (const { samples, plan } of result.plans)
      console.log(samples.map((s) => s.name + '=' + s.rowsRead).join(', ') + '\n  ' + plan.join('\n  '))
  }
} finally {
  await mf.dispose()
}
