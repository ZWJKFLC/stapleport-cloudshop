import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createRequire } from 'node:module'
import { id } from '../src/basic.js'
import { client } from './shop-fixture.js'

const root = resolve(import.meta.dirname, '..')
const local = createRequire(import.meta.url)
const wrangler = createRequire(local.resolve('wrangler/package.json'))
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare')

export function bundle() {
  const out = mkdtempSync(join(tmpdir(), 'cloudshop-bundle-'))
  execFileSync(
    process.execPath,
    [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '-c', 'wrangler.d1.jsonc', '--dry-run', '--outdir', out],
    {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  return readFileSync(join(out, 'index.js'), 'utf8')
}

export async function runtime(
  script,
  { outboundService, origin = 'https://shop.example', rpc, shopKey, telegramToken } = {},
) {
  const config = JSON.parse(readFileSync(join(root, 'wrangler.d1.jsonc'), 'utf8'))
  const bindings = { SHOP_KEY: shopKey ?? 'shop_' + id() + id(), ...(rpc ? { SHOP_RPC_URL: rpc } : {}) }
  if (telegramToken) bindings.TELEGRAM_BOT_TOKEN = telegramToken
  const unexpected = []
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      telemetry: { enabled: false },
      workers: [
        {
          name: config.name,
          script,
          modules: true,
          compatibilityDate: config.compatibility_date,
          compatibilityFlags: config.compatibility_flags,
          bindings,
          d1Databases: { DB: 'd1-' + id() },
          outboundService: async (request) => {
            try {
              if (outboundService) return await outboundService(request)
              throw new Error('unhandled offline request')
            } catch (error) {
              unexpected.push(error)
              return new Response('blocked', { status: 503 })
            }
          },
        },
      ],
    }),
  )
  try {
    await mf.ready
    const db = await mf.getD1Database('DB')
    const send = async (req) => {
      const headers = Object.fromEntries(req.headers)
      return mf.dispatchFetch(req.url, {
        method: req.method,
        headers,
        body: req.body ? await req.arrayBuffer() : undefined,
      })
    }
    const api = await client(send, bindings, origin)
    return {
      ...api,
      db,
      mf,
      send,
      unexpected,
      close: () => mf.dispose(),
      async tick() {
        const handler = await mf.getWorker()
        return handler.scheduled({ scheduledTime: Date.now(), cron: '* * * * *' })
      },
    }
  } catch (error) {
    await mf.dispose()
    throw error
  }
}
