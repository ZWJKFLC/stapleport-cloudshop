import { lstatSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { privateWorker } from './setup-sweep.mjs'

export function prepareSigner(input, checkOnly = false) {
  const name = input?.name
  const match = typeof name === 'string' && /^([a-z0-9](?:[a-z0-9-]{0,55}[a-z0-9])?)-sweep$/.exec(name)
  if (!match || match[0] !== name) {
    throw new Error('独立归集执行器的项目名须为店铺 Worker 名加 -sweep。Use <store-worker-name>-sweep (store name up to 57 characters).')
  }
  const expected = {
    ...privateWorker(name, match[1]),
    build: { command: 'node scripts/prepare-sweep.mjs --check' },
  }
  const configured = isDeepStrictEqual(input, expected)
  const { services, ...empty } = expected
  if (!configured && (checkOnly || !isDeepStrictEqual(input, empty))) {
    throw new Error('请核对独立归集执行器配置与店铺绑定。Check the standalone sweep executor configuration and run npm run build first.')
  }
  return { config: expected, configured }
}

async function configure() {
  const file = 'wrangler.jsonc'
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Use the standalone sweep executor template configuration.')
  const { experimental_readRawConfig } = await import('wrangler')
  const { rawConfig } = experimental_readRawConfig({ config: file })
  const { config, configured } = prepareSigner(rawConfig, process.argv.includes('--check'))
  if (!configured) writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  console.log(config.name + ' → ' + config.services[0].service + ' · SHOP_QUEUE / MerchantQueue')
}

if (process.argv[1] === import.meta.filename) {
  configure().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
