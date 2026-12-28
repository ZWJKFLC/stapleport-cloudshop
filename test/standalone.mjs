import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runtime } from './runtime.js'
import { error, local, merchant } from './shop-fixture.js'

const root = resolve(import.meta.dirname, '..')
const out = join(mkdtempSync(join(tmpdir(), 'cloudshop-dashboard-')), 'cloud-shop.mjs')
const sentinel = 'shop_' + '0123456789abcdef'.repeat(4)
const build = () =>
  execFileSync(process.execPath, [join(root, 'scripts/standalone.mjs'), out], {
    cwd: tmpdir(),
    env: { ...process.env, SHOP_KEY: sentinel, ['SWEEP_PRIVATE_KEY']: sentinel },
    stdio: 'pipe',
    encoding: 'utf8',
  })
const stats = build()
const script = readFileSync(out, 'utf8')
assert.throws(build, /EEXIST/)
assert.equal(readFileSync(out, 'utf8'), script)
assert(!script.includes(sentinel))
assert(!script.includes(root))
assert.doesNotMatch(script, /sourceMappingURL=|(?:shop|admin)_[a-f\d]{64}/i)
assert.match(script, /Paul Miller/)
assert.match(script, /Kazuhiko Arase/)
assert.match(script, /as MerchantQueue\b/)
assert.doesNotMatch(script, /\b(?:MerchantSigner|SweepExecutor|SWEEP_ENGINE|eth_sendRawTransaction)\b/)
assert(Buffer.byteLength(script) < 1024 * 1024)

const worker = await runtime(script)
const fetchPath = (path, init) => worker.send(new Request(worker.origin + path, init))
const initialized = () =>
  worker.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='app_meta'").first('n')

async function page(path, app) {
  const response = await fetchPath(path)
  assert.equal(response.status, 200, path)
  assert.match(response.headers.get('content-type'), /^text\/html/)
  const html = await response.text()
  assert(html.includes(`src="/${app}/app.js"`))
  assert(html.includes(`href="/${app}/style.css"`))
  return html
}

async function asset(path) {
  const css = path.endsWith('.css')
  const response = await fetchPath(path + '?version=1')
  assert.equal(response.status, 200, path)
  const type = response.headers.get('content-type')
  assert.equal(type, (css ? 'text/css' : 'text/javascript') + '; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'public, max-age=0, must-revalidate')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert(!response.headers.has('set-cookie'))
  const body = await response.text()
  assert(body.length > 500)
  assert(!body.includes(worker.key))
  assert.doesNotMatch(body, /@import\b|sourceMappingURL=|cloud-shop:admin:v1:/)
  const head = await fetchPath(path, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-type'), type)
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(body)))
  assert.equal(await head.text(), '')
  const tag = response.headers.get('etag')
  assert.equal(tag, '"' + createHash('sha256').update(body).digest('hex') + '"')
  assert.equal(head.headers.get('etag'), tag)
  const cached = await fetchPath(path, { headers: { 'if-none-match': 'W/' + tag } })
  assert.equal(cached.status, 304)
  assert.equal(await cached.text(), '')
  assert.equal((await fetchPath(path, { method: 'POST' })).status, 405)
  return body
}

try {
  await page('/', 'store')
  await page('/admin', 'admin')
  await page('/admin/', 'admin')
  await error(worker.send(new Request('http://shop.example/admin/app.js')), 400, 'https_required')
  for (const path of [
    '/shop-keys.html',
    '/src/index.js',
    '/.dev.vars',
    '/_headers',
    '/admin/api.js',
    '/admin/app.js.map',
    '/assets/qr.mjs/',
    '/store/app.js.bak',
    '/__proto__',
  ]) {
    assert.equal((await fetchPath(path)).status, 404, path)
  }
  const team = await fetchPath('/team')
  assert.equal(team.status, 200)
  assert.match(team.headers.get('x-robots-tag'), /noindex/)
  assert((await team.text()).includes('src="/admin/team-portal.js"'))
  await asset('/admin/team-portal.js')
  const admin = await asset('/admin/app.js')
  assert.equal(script.split('SWEEP_PRIVATE_KEY').length, admin.split('SWEEP_PRIVATE_KEY').length)
  assert.doesNotMatch(admin, /\.\s*SWEEP_PRIVATE_KEY\b|\[\s*['"]SWEEP_PRIVATE_KEY['"]\s*\]/)
  await asset('/admin/style.css')
  await asset('/store/style.css')
  assert((await asset('/store/app.js')).includes('/assets/qr.mjs'))
  const qr = await asset('/assets/qr.mjs')
  assert.match(qr, /Kazuhiko Arase/)
  const { default: qrcode } = await import(
    'data:text/javascript;base64,' + Buffer.from(qr).toString('base64')
  )
  const code = qrcode(0, 'M')
  code.addData('local fixture')
  code.make()
  assert(code.getModuleCount() > 0)

  assert.equal((await worker.data('/api/shop')).shop, null)
  await error(worker.request('/api/admin/dashboard'), 401, 'unauthorized')
  await error(worker.request('/api/admin/login', { key: 'admin_' + '0'.repeat(64) }), 403, 'invalid_key')
  await worker.tick()
  assert.equal(await initialized(), 0)
  const item = local()
  const setup = merchant({ firstProduct: item })
  const { id, added } = await worker.open(setup)
  assert.equal(await initialized(), 1)
  assert.equal(added, 1)
  assert.equal((await worker.dash()).products[0].stock, 1)
  assert((await page('/', 'store')).includes(setup.name))
  const detail = await page('/p/' + id, 'store')
  assert(detail.includes(item.name))
  assert(!detail.includes(item.codes[0]))
  await worker.tick()
  assert.deepEqual(worker.unexpected, [])
  console.log(stats.trim())
  console.log('PASS single-file Worker + workerd/D1 · static files, QR, login, schema, shop, product, cron')
} finally {
  await worker.close()
}
