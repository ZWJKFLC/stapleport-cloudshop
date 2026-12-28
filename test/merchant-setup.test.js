import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { getAddress } from 'viem'
import { sweepConfiguration } from '../scripts/setup-sweep.mjs'
import { HUB, markets } from '../src/payment/market.js'

const script = fileURLToPath(new URL('../scripts/setup-sweep.mjs', import.meta.url))
const output = 'wrangler.sweep.local.jsonc'
const shop = 'my-test-store'
const treasury = '0x' + 'ab12'.repeat(10)
const options = ['--shop', shop, '--treasury', getAddress(treasury)]
const sentinel = 'never-copy-this-test-value'
const directory = () => mkdtempSync(join(tmpdir(), 'cloudshop-sweep-'))
const read = (cwd) => JSON.parse(readFileSync(join(cwd, output), 'utf8'))

function run(cwd, args, status = 0) {
  const env = Object.fromEntries(['SWEEP_PRIVATE_KEY', 'SWEEP_RPC_URL_56', 'SHOP_KEY'].map((key) => [key, sentinel]))
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env, timeout: 15000 })
  assert.ifError(result.error)
  assert.ok(!(result.stdout + result.stderr).includes(sentinel))
  assert.equal(result.status, status, result.stderr)
  return result
}

test('the standalone sweep executor has a dedicated SQLite object, shop binding and minute trigger', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const ignore = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8').split(/\r?\n/)
  assert.equal(pkg.scripts['setup:sweep'], 'node scripts/setup-sweep.mjs')
  assert.ok(ignore.includes(output))
  const cwd = directory()
  const { stdout } = run(cwd, options)
  assert.ok(stdout.includes(output) && stdout.includes(shop + '-sweep'))
  assert.ok(stdout.includes('wrangler secret put SWEEP_PRIVATE_KEY --config ' + output))
  assert.deepEqual(readdirSync(cwd), [output])
  if (process.platform !== 'win32') assert.equal(statSync(join(cwd, output)).mode & 0o077, 0)
  assert.deepEqual(read(cwd), {
    $schema: './node_modules/wrangler/config-schema.json',
    name: shop + '-sweep',
    main: 'src/merchant/worker.js',
    compatibility_date: '2026-06-01',
    compatibility_flags: ['global_fetch_strictly_public'],
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: false },
    triggers: { crons: ['* * * * *'] },
    durable_objects: { bindings: [{ name: 'SWEEP_ENGINE', class_name: 'MerchantSigner' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['MerchantSigner'] }],
    services: [{ binding: 'SHOP_QUEUE', service: shop, entrypoint: 'MerchantQueue' }],
    vars: { SWEEP_TREASURY: treasury },
  })
})

test('long shop names keep the exact service target and give distinct names within the Wrangler limit', () => {
  const names = ['1', '2', '1'].map((suffix) => {
    const service = 'a'.repeat(62) + suffix
    const config = sweepConfiguration(['--treasury', treasury, '--shop', service])
    assert.equal(config.services[0].service, service)
    assert.notEqual(config.name, service)
    assert.match(config.name, /^[a-z0-9][a-z0-9-]{0,56}-sweep$/)
    return config.name
  })
  assert.notEqual(names[0], names[1])
  assert.equal(names[0], names[2])
})

test('help and rejected secret inputs leave the directory empty and do not echo input', () => {
  const cwd = directory()
  assert.match(run(cwd, ['--help']).stdout, /--shop .*--treasury/)
  run(cwd, [...options, '--private-key', sentinel], 1)
  run(cwd, ['--shop', shop, '--treasury', sentinel], 1)
  assert.deepEqual(readdirSync(cwd), [])
})

test('unsupported arguments, invalid Worker names and bad treasury values are rejected', () => {
  const invalid = [
    [],
    options.slice(0, 3),
    ['--shop', shop, '--shop', shop],
    ['--treasury', treasury, '--private-key', sentinel],
    [...options, '--force'],
  ]
  for (const name of ['', '-store', 'store-', 'store.name', 'Shop', 'a'.repeat(64)]) {
    invalid.push(['--shop', name, '--treasury', treasury])
  }
  const badChecksum = getAddress(treasury).replace(/[a-f]/, (letter) => letter.toUpperCase())
  const tokens = markets.map((market) => market.token)
  for (const address of ['0x' + '1'.repeat(64), 'eoa:' + treasury, badChecksum, '0x' + '0'.repeat(40), HUB, ...tokens]) {
    invalid.push(['--shop', shop, '--treasury', address])
  }
  for (const args of invalid) assert.throws(() => sweepConfiguration(args))
})

test('existing files and symlinks are never overwritten', () => {
  const cwd = directory()
  const original = join(cwd, output)
  writeFileSync(original, sentinel)
  assert.match(run(cwd, options, 1).stderr, /left unchanged/)
  if (process.platform !== 'win32') {
    const linked = directory()
    symlinkSync(original, join(linked, output))
    run(linked, options, 1)
  }
  assert.equal(readFileSync(original, 'utf8'), sentinel)
})
