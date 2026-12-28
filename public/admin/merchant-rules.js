import { selfHubFor } from './merchant-hubs.js'
import { knownMarket, marketCatalog } from './sweep-markets.js'
import { check, decimal, HUB, SweepError, units } from './sweep-tx.js'
import { adminKey, message, Problem, wallet } from './values.js'

export const ruleModes = new Map([
  ['manual', '手动归集'],
  ['observe', '仅观察'],
  ['auto', '自动执行'],
])

const errors = new Map(Object.entries({
  merchant_changed: '收款地址、归集合约或归集规则已经改变。请刷新后重新核对。',
  merchant_signer: '付费钱包与最近连接的自动归集执行器不符。请刷新后核对两个钱包地址。',
  merchant_not_ready: '尚未确认自动归集执行器的连接。请检查配置并刷新。',
  merchant_rule: '归集条件无效。请检查金额、时间和费用上限。',
  merchant_pending: '还有待核对的交易。请先查看最近的归集记录，勿重复提交。',
  merchant_data: '无法核对自动归集资料。请刷新并检查店铺程序版本。',
}))

export function merchantError(error) {
  if (error instanceof SweepError) return error.message
  return errors.get(error?.code) || message(error)
}

const reasons = new Map(Object.entries({
  delay: '正在等待验款后的延后时间。',
  minimum: '本批金额还未达到起归金额。直连和委托分开累计，每批最多 10 笔。',
  interval: '距上次提交的时间太短。',
  daily_limit: '今天的批次已用完，等到 UTC 零点重置。',
  gas_price: 'Gas 单价高于上限，等待费用回落。',
  fee_cap: '本批预计网络费高于上限，等待费用回落。',
  insufficient_gas: '付费钱包的网络费余额不足，请核对原链余额。',
  pending_nonce: '付费钱包有待确认的交易，请先核对钱包记录。',
  broadcast_unknown: '尚未确认交易是否发出。请查原链记录，勿重复发送。',
  submitted: '交易已发出，正在等待原链确认。',
  pending: '正在等待原链确认。',
  confirmed: '已核对原链回执和转账。',
  review: '本链还有交易需要复核。',
  reverted: '原链交易执行失败。',
  busy: '本链有任务正在处理，请稍后刷新。',
  cooldown: '正在等待下次检查。',
  signer_changed: '自动归集执行器的付费钱包有变化，请核对钱包地址。',
  treasury_changed: '收款地址已变更，请核对自动归集执行器的绑定地址。',
  merchant_changed: errors.get('merchant_changed'),
  manual_review: '交易需要人工复核，请核对原链回执与收款钱包入账。',
  idle: '暂时没有符合条件的订单。',
  simulated: '模拟通过，未发送交易。',
  unavailable: '暂时无法检查，请稍后刷新。',
  gas_key: '请检查自动归集执行器的付费钱包配置。',
  invalid_rows: '订单资料不一致，请核对原订单。',
  invalid_limits: '归集限制无效，请重新核对规则。',
  invalid_treasury: '收款地址不匹配，请检查店铺和自动归集执行器的配置。',
  gas_wallet: '请检查独立付费钱包，不能使用收款钱包签名。',
  chain_changed: '网络不符，请检查自动归集执行器的链配置。',
  chain_stale: '区块时间异常，请检查节点同步状态。',
  contract: '无法核对链上合约，请检查网络和合约版本。',
  permission: '付费钱包没有归集权限，请核对链上授权。',
  balance_changed: '订单余额已变动，请先复查原订单。',
  simulation: '交易模拟未通过，请核实余额、权限及合约状态。',
  base_fee: '暂时无法核对 Base 的附加费用。',
  rpc: '无法读取区块链，请检查该网络的节点状态。',
  signing: '未完成签名，请检查自动归集执行器配置和钱包状态。',
  invalid_record: '无法核对交易记录，请查原链交易及入账。',
}))

export function reasonText(reason) {
  if (!reason || reason === 'ok') return ''
  return reasons.get(reason) ?? '当前状态需要核实，请刷新并检查自动归集执行器的运行情况。'
}

const time = (value) => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000
const address = (value) => wallet(value).toLowerCase()

const executorIssues = new Map(Object.entries({
  gas_key: 'Gas 钱包私钥无效。请在 Cloudflare 检查 SWEEP_PRIVATE_KEY，切勿在本页填写私钥。',
  gas_wallet: 'Gas 钱包不能与收款钱包相同。请改用本店专用的独立低余额钱包。',
  invalid_treasury: '开店收款地址无效。请在 Cloudflare 核对店铺的 SHOP_TREASURY。',
  treasury_changed: 'SHOP_TREASURY 与本店收款地址不一致。请先核清在途交易，再核对店铺配置。',
  executor_conflict: '自动归集执行器冲突。请勿同时运行内置和独立执行器。',
}))

function executorState(value, signer) {
  if (value === undefined)
    return { embedded: false, configured: false, issue: null, kind: signer ? 'standalone' : null }
  const { embedded, configured, issue, kind } = value ?? {}
  if (typeof embedded !== 'boolean' || typeof configured !== 'boolean' ||
    (issue !== null && !executorIssues.has(issue)) || ![null, 'embedded', 'standalone'].includes(kind) ||
    (!embedded && (kind === 'embedded' || configured)) || Boolean(signer) !== Boolean(kind))
    return { embedded: false, configured: false, issue: 'merchant_data', kind: null }
  return { embedded, configured, issue, kind }
}

function hubAvailable(rule, market, treasury) {
  if (rule.hubUnavailable) return false
  try {
    const hub = selfHubFor(market.chainId)
    return hub === (rule.selfHub ?? null) && hub !== HUB && (hub ?? HUB) !== treasury &&
      !marketCatalog.some((m) => m.chainId === market.chainId && m.token === hub)
  } catch {
    return false
  }
}

export function merchantState(data, shop) {
  const treasury = address(data?.treasury)
  if (treasury !== address(shop.treasury)) throw new Problem('merchant_changed')
  if (!time(data.now) || !Array.isArray(data.rules) || !Array.isArray(data.jobs)) throw new Problem('merchant_data')
  const markets = new Set()
  const rules = data.rules.map((rule) => {
    const market = knownMarket(rule?.market)
    if (!market || market.id !== rule.marketId || markets.has(market.id) || !ruleModes.has(rule.mode) ||
      !Number.isSafeInteger(rule.version) || rule.version < 0) throw new Problem('merchant_data')
    markets.add(market.id)
    return {
      ...rule, market, signer: rule.signer ? address(rule.signer) : null,
      ...(!hubAvailable(rule, market, treasury) && { hubUnavailable: true, selfHub: null }),
    }
  })
  const signer = data.signer && {
    address: address(data.signer.address),
    treasury: address(data.signer.treasury),
    lastSeen: data.signer.lastSeen,
  }
  const executor = executorState(data.executor, signer)
  const opened = performance.now()
  function connectionIssue() {
    if (executor.issue) return executorIssues.get(executor.issue) ?? errors.get('merchant_data')
    if (executor.kind === 'embedded' && !executor.configured)
      return '店铺已移除内置执行器的 Secret。上次连接记录仅供核对。'
    if (executor.configured && executor.kind !== 'embedded')
      return '已配置内置执行器，正在等待首次连接。约 1 分钟后请点「检查连接」。'
    if (!signer) return '尚未收到自动归集执行器的连接。配置完成后请刷新。'
    if (signer.treasury !== treasury) return '自动归集执行器绑定了其他收款地址。请检查配置。'
    if (signer.address === treasury) return '请为网络费单独准备一个小额钱包，与收款钱包分开。'
    if (!time(signer.lastSeen) || signer.lastSeen > data.now ||
      data.now - signer.lastSeen + performance.now() - opened > 600000)
      return '最近 10 分钟内未确认连接，请刷新并检查自动归集执行器的定时任务。'
    return ''
  }
  return { treasury, signer, executor, rules, jobs: data.jobs, connectionIssue }
}

export function fromWei(value, gwei = false) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,77})$/.test(value)) return ''
  return decimal(BigInt(value) * (gwei ? 1000000000n : 1n))
}

function whole(value, min, max, title) {
  check(typeof value === 'string' && /^(?:0|[1-9]\d{0,4})$/.test(value) && Number(value) >= min &&
    Number(value) <= max, title + '须为 ' + min + ' 至 ' + max + ' 的整数。')
  return Number(value)
}

function positive(value, places, max, error) {
  check(typeof value === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.\d{1,18})?$/.test(value) &&
    (value.split('.')[1]?.length ?? 0) <= places, error)
  const scaled = units(value) / 10n ** BigInt(18 - places)
  check(scaled > 0n && scaled <= max, error)
  return scaled.toString()
}

export function merchantRequest(state, rule, key, fields) {
  const { marketId, version } = rule
  const { treasury, signer } = state
  const base = { treasury, marketId, version, ...(rule.selfHub && { selfHub: rule.selfHub }) }
  if (!fields) return { ...base, mode: 'manual', key: adminKey(key) }
  check(hubAvailable(rule, rule.market, treasury), '本链归集合约不可用，请检查店铺和自动归集执行器的配置。')
  const issue = state.connectionIssue()
  check(!issue, issue)
  const { mode, minimum, acknowledged } = fields
  check(mode === 'observe' || mode === 'auto', '请选择仅观察或自动执行。')
  positive(minimum, 6, 10000000000000n, '起归金额须在 0.000001 至 10,000,000 之间，最多 6 位小数。')
  const delayMinutes = whole(fields.delayMinutes, 0, 43200, '验款后等待时间')
  const intervalMinutes = whole(fields.intervalMinutes, 0, 43200, '提交间隔')
  const dailyLimit = whole(fields.dailyLimit, 1, 1440, '每日批次上限')
  const maxGasPriceWei = positive(fields.maxGasPrice, 9, 1000000000000n,
    'Gas 单价上限须大于 0 且不超过 1,000 Gwei，最多 9 位小数。')
  const maxFeeWei = positive(fields.maxFee, 18, 100000000000000000n,
    '每批网络费上限须大于 0 且不超过 0.1，最多 18 位小数。')
  check(acknowledged === true, '请先核对钱包地址、归集条件和费用限制。')
  return {
    ...base, key: adminKey(key), signer: signer.address, mode, minimum, delayMinutes, intervalMinutes,
    dailyLimit, maxGasPriceWei, maxFeeWei, acknowledged,
  }
}
