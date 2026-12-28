import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { payoutAddress } from '../src/payment/evm.js'
import { markets } from '../src/payment/market.js'

const output = 'wrangler.sweep.local.jsonc'
const usage = 'npm run setup:sweep -- --shop <worker-name> --treasury <0x-public-address>'

export function sweepConfiguration(args) {
  const flags = new Map([[args[0], args[1]], [args[2], args[3]]])
  if (args.length !== 4 || !flags.has('--shop') || !flags.has('--treasury')) {
    throw new Error(usage)
  }
  const shop = flags.get('--shop')
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(shop)) {
    throw new Error('请填店铺 Worker 名称。Enter the shop Worker name, without a URL.')
  }

  let treasury
  try {
    treasury = payoutAddress(flags.get('--treasury'))
    if (markets.some((market) => market.token === treasury)) throw new Error()
  } catch {
    throw new Error('只填本店公开收款地址。Use the shop’s public 0x address only.')
  }

  const prefix = shop.length <= 57
    ? shop
    : shop.slice(0, 44) + '-' + createHash('sha256').update(shop).digest('hex').slice(0, 12)
  const name = prefix + '-sweep'
  if (name === shop) throw new Error('独立归集执行器不能与店铺同名。Use a different name for the standalone sweep executor.')
  return {
    ...privateWorker(name, shop),
    vars: { SWEEP_TREASURY: treasury },
  }
}

export function privateWorker(name, shop) {
  return {
    $schema: './node_modules/wrangler/config-schema.json',
    name,
    main: 'src/merchant/worker.js',
    compatibility_date: '2026-06-01',
    compatibility_flags: ['global_fetch_strictly_public'],
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: false },
    triggers: { crons: ['* * * * *'] },
    durable_objects: { bindings: [{ name: 'SWEEP_ENGINE', class_name: 'MerchantSigner' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['MerchantSigner'] }],
    ...(shop ? { services: [{ binding: 'SHOP_QUEUE', service: shop, entrypoint: 'MerchantQueue' }] } : {}),
  }
}

function setup(args) {
  if (args.length === 1 && args[0] === '--help') return console.log(usage)
  const config = sweepConfiguration(args)
  try {
    writeFileSync(output, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(output + ' 已存在，未覆盖。File exists, left unchanged.')
    throw new Error('无法创建配置。Could not create ' + output)
  }
  console.log(output + ' → ' + config.name)
  console.log('仅生成独立归集执行器配置。先核对账号、项目名和收款地址，勿与内置执行器同时运行。请参阅 docs/merchant-sweep.md')
  console.log('Local file only. Check the account, standalone sweep executor name and payout address. Never run both executors at once.')
  console.log('npx wrangler deploy --config ' + output)
  console.log('只在提示时输入独立低余额 Gas 钱包私钥。切勿使用收款钱包私钥或助记词。')
  console.log('Enter only a separate, low-balance gas key at the prompt. Never use the payout wallet key or a seed phrase.')
  console.log('npx wrangler secret put SWEEP_PRIVATE_KEY --config ' + output)
}

if (process.argv[1] === import.meta.filename) {
  try {
    setup(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
