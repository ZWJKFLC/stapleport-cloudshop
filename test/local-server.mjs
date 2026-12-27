import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { client, merchant, local } from './shop-fixture.js'
import { id } from '../src/basic.js'

const dir = mkdtempSync(join(tmpdir(), 'cloudshop-dev-'))
const root = resolve(import.meta.dirname, '..')
const key = 'shop_' + id() + id()
const port = 8787
const host = '127.0.0.1'
const origin = 'http://' + host + ':' + port
const api = await client((request) => fetch(request, { redirect: 'manual' }), { SHOP_KEY: key }, origin)
const child = spawn(
  process.execPath,
  [
    join(root, 'node_modules/wrangler/bin/wrangler.js'),
    'dev',
    '-c',
    'wrangler.d1.jsonc',
    '--local',
    '--test-scheduled',
    '--ip',
    host,
    '--port',
    String(port),
    '--inspector-port',
    '0',
    '--persist-to',
    dir,
    '--var',
    'SHOP_KEY:' + key,
  ],
  {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: dir, CI: '1', WRANGLER_SEND_METRICS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)
const done = once(child, 'exit')
let logs = ''
child.stdout.on('data', (buf) => {
  logs += buf
})
child.stderr.on('data', (buf) => {
  logs += buf
})
try {
  for (let n = 0; n < 160; n++) {
    if (child.exitCode !== null) throw new Error('Wrangler stopped before readiness')
    if (logs.includes('Ready on') || logs.includes('Local:')) break
    if (n === 159) throw new Error('Timeout during startup')
    await delay(200)
  }
  const paths = {
    '/': 'text/html',
    '/admin': 'text/html',
    '/admin/': 'text/html',
    '/orders': 'text/html',
    '/admin/app.js': 'javascript',
    '/admin/style.css': 'text/css',
    '/store/app.js': 'javascript',
    '/store/style.css': 'text/css',
    '/assets/qr.mjs': 'javascript',
    '/robots.txt': 'text/plain',
    '/sitemap.xml': 'application/xml',
  }
  for (const [path, type] of Object.entries(paths)) {
    const result = await api.request(path)
    assert.equal(
      result.status,
      200,
      path + ' ' + result.status + ' ' + (result.headers.get('Location') ?? ''),
    )
    assert(result.headers.get('Content-Type').includes(type), path + ' wrong MIME')
    assert((await result.text()).length > 24, path)
  }
  const product = await api.open(merchant({ firstProduct: local() }))
  assert.equal((await api.dash()).products[0].id, product.id)
  assert.equal((await api.request('/p/' + product.id)).status, 200)
  const info = await api.request('/llms.txt')
  assert.equal(info.status, 200)
  assert((await info.text()).includes('/p/' + product.id))
  const event = await api.request('/__scheduled?cron=*+*+*+*+*')
  assert.equal(event.status, 200)
  assert.equal((await api.request('/.dev.vars')).status, 404)
  console.log(
    'PASS Wrangler dev · Worker and static file routing, QR MIME, first D1 bootstrap, dashboard, product, llms.txt and cron',
  )
} catch (e) {
  console.error(logs.replaceAll(key, '[test key]').slice(-1400))
  throw e
} finally {
  if (child.exitCode === null) child.kill('SIGTERM')
  await done
}
