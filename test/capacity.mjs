import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runtime } from './runtime.js'
import { local, merchant, proof, purchase } from './shop-fixture.js'

const root = resolve(import.meta.dirname, '..')
const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const history = 512
const requestLimit = 50
const epoch = 1800000000000

function measuredWorker(handle, tick, micro) {
  function measured(db, stats) {
    async function execute(parts, send) {
      stats.requests++
      stats.statements += parts.length
      stats.maxBatch = Math.max(stats.maxBatch, parts.length)
      for (const { sql, bindings } of parts) {
        if (/^(SELECT|UPDATE products SET stock_version)/i.test(sql)) stats.queries.push([sql, bindings])
      }
      const out = await send()
      for (const { meta } of Array.isArray(out) ? out : [out]) {
        if (!Number.isSafeInteger(meta?.rows_read) || !Number.isSafeInteger(meta?.rows_written)) continue
        stats.observed++
        stats.read += meta.rows_read
        stats.written += meta.rows_written
      }
      return out
    }
    function wrap(statement, sql, bindings = 0) {
      const part = { statement, sql, bindings }
      const all = () => execute([part], () => statement.all())
      return {
        ...part,
        all,
        bind: (...args) => wrap(statement.bind(...args), sql, args.length),
        run: () => execute([part], () => statement.run()),
        async first(key) {
          const row = (await all()).results[0]
          return key === undefined ? (row ?? null) : (row?.[key] ?? null)
        },
      }
    }
    return {
      prepare: (sql) => wrap(db.prepare(sql), sql.trim().replace(/\s+/g, ' ')),
      batch: (parts) => execute(parts, () => db.batch(parts.map((p) => p.statement))),
    }
  }
  return {
    async fetch(request, env) {
      const now = Number(request.headers.get('x-test-time'))
      const state = request.headers.get('x-test-payment')
      const stats = { requests: 0, statements: 0, maxBatch: 0, observed: 0, read: 0, written: 0, queries: [] }
      const bindings = { ...env, DB: measured(env.DB, stats) }
      const options = {
        clock: () => now,
        payments: {
          async issuePayment(input) {
            return {
              address: '0x' + input.channel + '00000000',
              collectId: 'fixture_' + input.channel,
              expiresAt: input.createdAt + 1800000,
            }
          },
          async checkPayment(input) {
            const received = state === 'pending' ? '0' : String(BigInt(micro(input.amount)) * 1000000000000n)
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
      const response =
        new URL(request.url).pathname === '/__tick'
          ? Response.json(await tick(bindings, options))
          : await handle(request, bindings, options)
      const headers = new Headers(response.headers)
      headers.set('x-test-meta', JSON.stringify(stats))
      return new Response(response.body, { status: response.status, headers })
    },
  }
}

function build() {
  const contents = `import {handle,tick} from './src/index.js'
    import {micro} from './src/basic.js'
    export default (${measuredWorker})(handle,tick,micro)`
  return buildSync({
    stdin: { contents, resolveDir: root },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    write: false,
  }).outputFiles[0].text
}

async function seedHistory(worker, source, pid) {
  const { db } = worker
  for (let i = 0; i < history / 2; i += 25) {
    const codes = Array.from({ length: Math.min(25, history / 2 - i) }, (_, n) => 'HISTORY-' + (i + n))
    const result = await worker.data('/api/admin/stock', { id: pid, codes }, 'admin', {
      'x-test-time': String(epoch),
    })
    assert.equal(result.added, codes.length)
  }
  const insert = db.prepare(`INSERT INTO orders(id,proof,product,name,amount,price,qty,origin,payment_mode,
    channel,treasury,created,expires,ip,updated)
    SELECT ?,?,product,name,amount,price,qty,origin,payment_mode,?,treasury,?,?,ip,? FROM orders WHERE id=?`)
  const expire = db.prepare(`UPDATE orders SET state='expired',updated=? WHERE id=? AND state='creating'`)
  const pending = db.prepare(`UPDATE orders SET state='pending',address=?,collect_id=?,updated=created+1000
    WHERE id=? AND state='creating'`)
  const deliver =
    db.prepare(`UPDATE orders SET state='delivered',block=100,block_hash=?,block_time=created+20000,
    accepted=amount||'000000000000',received=amount||'000000000000',swept=amount||'000000000000',
    verified=created+30000,updated=created+30000 WHERE id=? AND state='pending'`)
  let writes = []
  for (let i = 0; i < history; i++) {
    const created = epoch - (history - i) * 3600000
    const key = i.toString(16).padStart(32, '0')
    writes.push(insert.bind('o_' + key, key.repeat(2), key, created, created + 1800000, created, source))
    if (i % 2 === 0) writes.push(expire.bind(created + 1800000, 'o_' + key))
    else
      writes.push(
        pending.bind('0x' + key + '00000000', 'history_' + key, 'o_' + key),
        deliver.bind('0x' + 'b'.repeat(64), 'o_' + key),
      )
    if (writes.length === 40 || i === history - 1) {
      await db.batch(writes)
      writes = []
    }
  }
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM orders WHERE state='expired'").first('n'),
    history / 2,
  )
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM orders WHERE state='delivered'").first('n'),
    history / 2 + 1,
  )
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM codes WHERE state='sent'").first('n'),
    history / 2 + 1,
  )
  assert.equal(await db.prepare('SELECT count(DISTINCT ip) AS n FROM orders').first('n'), 1)
}

async function seedCatalogue(db) {
  await db
    .prepare(
      `WITH RECURSIVE items(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM items WHERE n<199)
    INSERT INTO products(id,name,category,description,price,active,origin,created,updated)
    SELECT 'p_'||printf('%032x',n),'Item '||n,'','',5250000,1,'local',?-n,?-n FROM items`,
    )
    .bind(epoch, epoch)
    .run()
  assert.equal(await db.prepare('SELECT count(*) AS n FROM products WHERE active=1').first('n'), 200)
}

async function plansFor(db, queries) {
  const guard = await db
    .prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='guard_order'")
    .first('sql')
  for (const [clause] of guard.matchAll(/SELECT COUNT\(\*\) FROM orders WHERE ip=NEW\.ip.*?(?=\)\s*>=)/gis)) {
    const sql = clause.replace(/NEW\.(ip|created)/gi, '?').replace(/\s+/g, ' ')
    queries.set(sql, sql.split('?').length - 1)
  }
  const plans = []
  for (const [sql, count] of queries) {
    if (!/FROM (orders|products|codes|totals|shop)\b/i.test(sql)) continue
    let stmt = db.prepare('EXPLAIN QUERY PLAN ' + sql)
    if (count) stmt = stmt.bind(...Array(count).fill(0))
    const details = (await stmt.all()).results.map((item) => item.detail)
    plans.push({ sql, details })
  }
  const all = plans.flatMap((p) => p.details).join('\n')
  for (const index of [
    'order_due',
    'sweep_due',
    'product_stock_due',
    'order_time',
    'sweep_list',
    'product_visible',
    'order_pending',
    'order_review',
    'order_ticket',
    'order_ip',
    'order_open_ip',
    'code_owner',
  ]) {
    assert(new RegExp('INDEX ' + index + '(?:\\s|$)').test(all), 'Missing active index ' + index + '\n' + all)
  }
  return plans
}

function checkGrowth(metrics) {
  const rows = new Map(metrics.map((row) => [row.name, row]))
  function compare(name, reference, extra = 0) {
    const measured = rows.get(name)
    const base = rows.get(reference)
    assert(
      measured.read <= base.read * 1.5 + extra + 8,
      name + ' read ' + measured.read + ' rows, compared with ' + base.read + ' for ' + reference,
    )
    assert(
      measured.written <= base.written * 1.5 + 4,
      name + ' wrote ' + measured.written + ' rows, compared with ' + base.written + ' for ' + reference,
    )
  }
  for (const prefix of ['history', 'new-ip']) {
    for (const name of [
      'idle-priority',
      'idle',
      'create',
      'pending-read',
      'pending-refresh',
      'confirm',
      'delivered-read',
      'pending',
      'tickets',
      'review',
      'sweep-list',
      'settle',
      'detail',
    ])
      compare(prefix + '/' + name, 'fresh/' + name)
    for (const name of ['dashboard', 'all']) compare(prefix + '/' + name, 'fresh/' + name, 80)
  }
  for (const name of ['home', 'shop']) compare('catalogue/' + name, 'fresh/' + name, 250)
  compare('catalogue/product', 'fresh/product')
  compare('catalogue/dashboard', 'history/dashboard', 450)
}

function sampler(worker, metrics, headers, queries) {
  return async function sample(name, path, body, auth) {
    let response
    if (Buffer.isBuffer(body)) {
      assert.equal(auth, 'admin')
      const extra = { ...headers(), origin: worker.origin, cookie: worker.cookie(), 'content-type': 'application/octet-stream' }
      response = await worker.send(new Request(worker.origin + path, { method: 'POST', headers: extra, body }))
    } else response = await worker.request(path, body, auth, headers())
    const { queries: shapes, ...stats } = JSON.parse(response.headers.get('x-test-meta'))
    const type = response.headers.get('content-type')
    let result
    if (type.includes('application/json')) result = await response.json()
    else if (type === 'application/octet-stream') result = Buffer.from(await response.arrayBuffer())
    else result = await response.text()
    assert.equal(response.status, 200, name + ' ' + (result.error ?? ''))
    assert(stats.requests <= requestLimit, name + ' exceeds the D1 request budget')
    assert(stats.requests > 0 && stats.observed > 0, name + ' missing D1 row metadata')
    if (stats.observed !== stats.statements) {
      assert.equal(name, 'setup/login')
      assert.equal(stats.statements - stats.observed, 1)
      stats.read = null
      stats.written = null
    }
    metrics.push({ name, ...stats })
    for (const [sql, count] of shapes) queries?.set(sql, count)
    return result
  }
}

async function measureDigital(worker) {
  const metrics = []
  let now = epoch
  let payment = 'pending'
  const headers = () => ({ 'x-test-time': String(now), 'x-test-payment': payment, 'cf-connecting-ip': '192.0.2.1' })
  const sample = sampler(worker, metrics, headers)
  await worker.data('/api/admin/login', { key: worker.key }, undefined, headers())
  await worker.data('/api/admin/shop', merchant(), 'admin', headers())
  const file = { name: 'capacity.bin', size: 1024 * 1024 + 1 }
  const bytes = randomBytes(file.size)
  const path = '/api/admin/files'
  const { id, partSize, parts } = await sample('upload/begin', path, file, 'admin')
  assert(Number.isSafeInteger(partSize) && partSize > 0)
  assert.equal(parts, Math.ceil(bytes.length / partSize))
  const chunk = (part) => bytes.subarray(part * partSize, (part + 1) * partSize)
  for (let part = 0; part < parts; part++) {
    const result = await sample('upload/part-' + part, path + '/' + id + '/' + part, chunk(part), 'admin')
    assert.equal(result.ok, true)
  }
  const ready = await sample('upload/finish', path + '/' + id + '/finish', {}, 'admin')
  assert.deepEqual(ready, { ok: true, id, ...file, ready: true })
  const list = await sample('files/list', path, undefined, 'admin')
  assert.equal(list.usedBytes, file.size)
  assert.equal(list.files.length, 1)
  const product = { name: 'Download', price: '5.25', fulfillment: 'file', fileId: id }
  const { id: pid } = await sample('product/publish', '/api/admin/product', product, 'admin')
  const buyer = proof()
  const pending = await sample('order/create', '/api/orders', purchase(pid), buyer)
  assert.equal(pending.order.state, 'pending')
  assert.equal(pending.order.file, undefined)
  now += 15000
  const refresh = (name) => sample(name, '/api/order/refresh', {}, buyer)
  assert.equal((await refresh('order/pending-refresh')).order.state, 'pending')
  payment = 'funded'
  now += 15000
  const { order } = await refresh('order/confirm')
  assert.equal(order.state, 'delivered')
  assert.deepEqual(order.file, file)
  const grant = await sample('download/grant', '/api/order/download', {}, buyer)
  const { ticket } = grant
  assert(typeof ticket === 'string' && ticket.length > 0)
  assert.equal(grant.expiresAt, now + 600000)
  const info = await sample('download/metadata', '/api/download', { ticket })
  assert(info.ticket === ticket && info.expiresAt === grant.expiresAt)
  for (const data of [grant, info]) {
    assert.equal(data.name, file.name)
    assert.equal(data.size, file.size)
    assert.equal(data.partSize, partSize)
    assert.equal(data.parts, parts)
  }
  for (let part = 0; part < parts; part++) {
    const data = await sample('download/part-' + part, '/api/download', { ticket, part })
    assert(Buffer.isBuffer(data) && data.equals(chunk(part)), 'Mismatched download part ' + part)
  }
  assert.deepEqual(worker.unexpected, [])
  return { size: file.size, partSize, parts, requestLimit, metrics }
}

async function measure(worker) {
  const metrics = []
  const queries = new Map()
  let now = epoch
  let payment = 'pending'
  let ip = '192.0.2.1'
  const headers = () => ({ 'x-test-time': String(now), 'x-test-payment': payment, 'cf-connecting-ip': ip })
  const sample = sampler(worker, metrics, headers, queries)
  await sample('setup/login', '/api/admin/login', { key: worker.key })
  const codes = Array.from({ length: 25 }, (_, i) => 'CAPACITY-' + i)
  const { id: pid } = await sample(
    'setup/shop+25',
    '/api/admin/shop',
    merchant({ firstProduct: local({ codes }) }),
    'admin',
  )
  const dashboard = (name) => sample(name + '/dashboard', '/api/admin/dashboard', undefined, 'admin')
  async function browse(name, size) {
    assert.match(await sample(name + '/home', '/'), /application\/ld\+json/)
    assert.equal((await sample(name + '/shop', '/api/shop')).products.length, size)
    assert((await sample(name + '/product', '/p/' + pid)).includes(local().name))
  }
  async function cycle(name, start, quantity = 1) {
    now = start
    payment = 'pending'
    assert.equal(await sample(name + '/idle-priority', '/__tick'), false)
    now += 60000
    assert.equal(await sample(name + '/idle', '/__tick'), false)
    const token = proof()
    const order = async (label, path, body) => (await sample(name + '/' + label, path, body, token)).order
    const row = await order('create', '/api/orders', purchase(pid, { quantity }))
    assert.equal(row.state, 'pending')
    assert.equal((await order('pending-read', '/api/order')).state, 'pending')
    now += 15000
    assert.equal((await order('pending-refresh', '/api/order/refresh', {})).state, 'pending')
    payment = 'funded'
    now += 15000
    const delivered = await order('confirm', '/api/order/refresh', {})
    assert.equal(delivered.state, 'delivered')
    assert.equal(delivered.codes.length, quantity)
    assert.deepEqual((await order('delivered-read', '/api/order')).codes, delivered.codes)
    const dash = await dashboard(name)
    assert.equal(dash.stats.unswept, delivered.amount)
    for (const filter of ['all', 'pending', 'review', 'tickets']) {
      const view = await sample(name + '/' + filter, '/api/admin/orders?filter=' + filter, undefined, 'admin')
      assert.equal(view.orders.length, filter === 'all' ? dash.orders.length : 0)
    }
    const sweep = await sample(name + '/sweep-list', '/api/admin/sweep', undefined, 'admin')
    assert.deepEqual(
      sweep.rows.map((r) => r.id),
      [row.id],
    )
    now += 61000
    payment = 'collected'
    assert.equal(await sample(name + '/settle', '/__tick'), true)
    const detail = await sample(name + '/detail', '/api/admin/orders/' + row.id, undefined, 'admin')
    assert.equal(detail.order.settlement, 'swept')
    return row.id
  }
  await browse('fresh', 1)
  const first = await cycle('fresh', epoch)
  await seedHistory(worker, first, pid)
  await browse('history', 1)
  await cycle('history', epoch + 300000)
  ip = '192.0.2.2'
  await cycle('new-ip', epoch + 600000)
  assert.equal(await worker.db.prepare('SELECT count(DISTINCT ip) AS n FROM orders').first('n'), 2)
  await seedCatalogue(worker.db)
  await browse('catalogue', 200)
  await dashboard('catalogue')
  await cycle('bulk-10', epoch + 900000, 10)
  assert.deepEqual(worker.unexpected, [])
  checkGrowth(metrics)
  return { history, requestLimit, metrics, plans: await plansFor(worker.db, queries) }
}

const worker = await runtime(build())
try {
  const digital = process.argv.includes('--digital')
  const result = digital ? await measureDigital(worker) : await measure(worker)
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2))
  else if (digital) {
    console.log('Local workerd + Miniflare D1, simulated payment. Store setup excluded.')
    console.log(`${result.size} bytes, ${result.parts} parts of up to ${result.partSize} bytes. All bytes verified.`)
    console.table(result.metrics.map(({ name, requests, read, written }) => ({ name, requests, read, written })))
  } else {
    console.log('Local workerd + Miniflare D1, simulated payments. Measured SQL row metadata only.')
    console.log(
      'One SKU, then ' +
        history +
        ' earlier orders from the first IP (half expired, half delivered), then 200 active SKUs.',
    )
    console.log(
      'Each batch counts as one D1 request. Null row counts indicate an unmeasured first-login schema probe.',
    )
    console.table(result.metrics)
    for (const { sql, details } of result.plans) console.log(sql + '\n  ' + details.join('\n  '))
    console.log(
      'Peak D1 requests per measured operation versus the local test budget ' +
        Math.max(...result.metrics.map((m) => m.requests)) +
        '/' +
        requestLimit,
    )
  }
} finally {
  await worker.close()
}
