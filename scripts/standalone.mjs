import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const root = resolve(import.meta.dirname, '..')
const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const { buildSync } = wrangler('esbuild')
const qrSource = 'node_modules/qrcode-generator/dist/qrcode.mjs'
const qrRoute = '/assets/qr.mjs'

function sourcePath(path) {
  const file = join(root, path)
  if (realpathSync(file) !== file) throw new Error('打包来源不可使用符号链接 ' + path)
  return file
}

const mit = readFileSync(sourcePath('node_modules/@noble/hashes/LICENSE'), 'utf8').trim()
const qrNotice = readFileSync(sourcePath(qrSource), 'utf8').split(/\r?\n\r?\n/)[0]
if (!qrNotice.includes('Kazuhiko Arase') || !mit.includes('Permission is hereby granted')) {
  throw new Error('请核对依赖的版权声明')
}

function build(options, allowed) {
  const result = buildSync({
    absWorkingDir: root,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    minify: true,
    legalComments: 'inline',
    write: false,
    metafile: true,
    tsconfigRaw: {},
    ...options,
  })
  for (const path of Object.keys(result.metafile.inputs)) {
    if (path === '<stdin>') continue
    if (!allowed(path)) throw new Error('未授权的打包来源 ' + path)
    sourcePath(path)
  }
  const [output] = Object.values(result.metafile.outputs)
  if (
    result.outputFiles.length !== 1 ||
    output.imports.some((item) => !options.external?.includes(item.path))
  ) {
    throw new Error('发现未打包的模块或额外文件')
  }
  return result.outputFiles[0].text
}

function asset(path) {
  const qr = path === qrRoute
  const entry = qr ? qrSource : 'public' + path
  const options = { entryPoints: [entry] }
  if (path === '/store/app.js') options.external = [qrRoute]
  if (qr)
    options.banner = {
      js: qrNotice + '\n/*! ' + mit.slice(mit.indexOf('Permission is hereby granted')) + ' */',
    }
  const body = build(options, (input) =>
    qr ? input === qrSource : /^public\/(admin|store)\/[\w-]+\.(js|css)$/.test(input),
  )
  const type = path.endsWith('.css') ? 'text/css' : 'text/javascript'
  const etag = '"' + createHash('sha256').update(body).digest('hex') + '"'
  return [path, { body, etag, type, length: Buffer.byteLength(body) }]
}

function standalone(worker, assets) {
  return {
    ...worker,
    fetch(request, env, ctx) {
      const url = new URL(request.url)
      const file = assets.get(url.pathname)
      if (
        !file ||
        !['GET', 'HEAD'].includes(request.method) ||
        (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      ) {
        return worker.fetch(request, env, ctx)
      }
      const headers = {
        'Content-Type': file.type + '; charset=utf-8',
        'Cache-Control': 'public, max-age=0, must-revalidate',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
        ETag: file.etag,
      }
      const match = request.headers.get('if-none-match')
      if (
        match
          ?.split(',')
          .some((value) => value.trim().replace(/^W\//, '') === file.etag || value.trim() === '*')
      ) {
        return new Response(null, { status: 304, headers })
      }
      headers['Content-Length'] = String(file.length)
      return new Response(request.method === 'HEAD' ? null : file.body, { headers })
    },
  }
}

if (process.argv.length > 3) throw new Error('用法为 node scripts/standalone.mjs [新文件路径]')
const target = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dist/cloud-shop.mjs')
const assets = ['/admin/app.js', '/admin/team-portal.js', '/admin/style.css', '/store/app.js', '/store/style.css', qrRoute].map(asset)
const script = build(
  {
    stdin: {
      resolveDir: root,
      contents: `import worker, { MerchantQueue } from './src/d1/index.js'
      export { MerchantQueue }
      export default (${standalone})(worker, new Map(${JSON.stringify(assets)}))`,
    },
    external: ['cloudflare:workers'],
    banner: { js: '/*! @noble/hashes\n' + mit + '\n*/' },
  },
  (path) => ['public/admin/legacy-path.js','public/admin/merchant-hubs.js'].includes(path) ||
    /^(src|migrations|node_modules\/@noble\/hashes)\/[\w/-]+\.js$/.test(path),
)

if (/(?:shop|admin)_[a-f\d]{64}/i.test(script)) throw new Error('文件中发现疑似密钥，已停止导出')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, script, { flag: 'wx' })
console.log(`${target} · ${Buffer.byteLength(script)} bytes · gzip ${gzipSync(script).length} bytes`)
