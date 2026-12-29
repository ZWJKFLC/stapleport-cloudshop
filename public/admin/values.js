export class Problem extends Error {
  constructor(code, status = 0) {
    super(code)
    this.code = code
    this.status = status
  }
}

const messages = new Map(
  Object.entries({
    demo_only: '本店仅供只读演示，无法保存经营设置、连接机器人或接单。请勿提交真实资料或转账。',
    setup_required: '服务尚未配置。请在 Cloudflare 设置部署时生成的 SHOP_KEY。',
    key_mismatch: '部署密钥与本店记录不符。请找回原 SHOP_KEY 并核对数据库绑定，切勿重设密钥。',
    shop_limit: '已达到店铺容量限制。最多支持 200 款商品、500 张优惠券、50 家供应商和 200 家分销商。',
    open_in_browser: '请使用独立浏览器打开商家后台。',
    invalid_key: '管理钥匙有误，请使用与本店部署密钥配套的 admin_ 钥匙。',
    telegram_missing: '请先在本店 Worker 的密钥中配置 TELEGRAM_BOT_TOKEN 并部署。',
    telegram_token: '机器人 Token 格式有误或已失效，请在自己的 Cloudflare Worker 中核对。',
    telegram_origin: '请从本店正式的公网 HTTPS 域名进入后台，再连接机器人。',
    telegram_busy: '机器人已绑定或正在处理其他操作，请先刷新状态。',
    telegram_in_use: '该机器人已有 Webhook，无法覆盖。请使用为本店新建的专用机器人。',
    telegram_unavailable: '暂时无法连接 Telegram，请稍后刷新状态再试。',
    telegram_expired: '配对已过期，请重新连接机器人。',
    telegram_wait: '请先在自己机器人的私聊中点击 START，再回来填写配对码。',
    telegram_code: '配对码有误，请核对私聊中收到的 6 位数字。',
    telegram_mismatch: '机器人 Token 或店铺域名已变更，请先断开原连接，再重新配对。',
    rpc_required: '请先在 Cloudflare 里配置 SHOP_RPC_URL，或选择其他收款方案。',
    payment_mode_required: '请先选择收款方案，再继续开店。',
    invalid_payment_mode: '收款方案无效，请刷新后重新选择。',
    invalid_market: '请核对收款网络与币种，保留 BSC USDT，并确认收款钱包可用。',
    market_unavailable: '收款方案与所选网络、币种不匹配。使用委托收款时，请先为每条已开通的网络配置独立 RPC。',
    market_changed: '收款设置已变更，请刷新后重新核对钱包、网络与币种。',
    market_change_treasury: '更换收款地址前，请先在「收款网络与币种」中只保留 BSC USDT 并保存。',
    market_upgrade_required: '请先备份店铺并启用 0.10 USDT 零售底价，再开通多链收款。',
    unauthorized: '登录已过期，请重新验证管理钥匙。',
    forbidden: '操作未获授权，请检查本站地址和登录状态。',
    not_found: '没有找到这条记录，请刷新后核对。',
    conflict: '记录已变更，请刷新核对后再操作。',
    bad_request: '提交内容有误，请检查标价、长度和必填项。',
    invalid_amount: '请填写 0.1 至 1,000,000 的金额，最多 6 位小数。',
    invalid_deposit: '请填写 1 至 1,000,000 的预存金额，最多 6 位小数。',
    retail_upgrade_failed: '升级未完成。请核对数据库版本及可用空间后再试。',
    invalid_discount: '优惠金额须大于 0 且不超过 1,000,000，最多 6 位小数。',
    invalid_wholesale: '供货价须大于 0 且不超过 1,000,000，最多 6 位小数。',
    invalid_limit: '可用次数须为 1 至 999,999 的整数，不能少于已用次数。',
    invalid_variant: '请同时填写规格组名和规格名，或同时留空。',
    variant_conflict: '同组已有这个规格。请选其他规格名，或直接编辑原商品。',
    ticket_expired: '买家查单已到期，无法从订单页收到回复。请另行跟进售后。',
    delivery_expired: '买家查单权限已到期，无法再从订单页交付。请另行处理售后。',
    invalid_manual: '人工交付商品不能批发或导入卡密，请改用接单量。',
    invalid_digital: '请核对交付方式。文件、付费内容和 API 商品仅支持每单 1 份，不能批发或导入卡密。',
    invalid_content: '请填写 1 至 20,000 字的付费正文，去掉不支持的控制字符。',
    invalid_api_sku: '商品编码须用英文字母或数字开头，只能包含英文字母、数字和 . _ : -，最多 80 位。',
    api_not_configured: '请在本店 Worker 的私有绑定中配置 SHOP_FULFILLMENT_URL 和 SHOP_FULFILLMENT_SECRET，完成后刷新后台。',
    api_unavailable: '暂时无法通过 API 交付，请核对本店接口配置和原订单的处理结果。',
    file_unavailable: '请先上传文件或选择已传好的文件。若文件状态有变，请刷新文件列表。',
    invalid_digital_file: '请选取非空文件。文件名最多 180 字，不能只有点号，也不能含控制字符或路径分隔符。',
    file_too_large: '单个文件不能超过 64 MiB，请缩小文件后重试。',
    file_quota: '私有文件空间或数量已达上限。请先清理未使用的文件，包括未完成的上传。',
    invalid_part: '文件分块大小或编号有误，请核对原文件后重新上传。',
    part_conflict: '已上传的分块与本次文件不一致，请重新选择文件上传。',
    file_incomplete: '文件还未传完，请重试上传。',
    file_in_use: '商品或订单仍在使用这个文件，暂时无法删除。',
    invalid_fields: '请检查买家需求。最多设置 5 个不同的问题，每道单选题需有 2 至 10 个不同的选项。',
    report_limit: '筛选结果超过 5000 笔，请缩短日期范围或选择具体商品。',
    quantity_limit: '数量超过这款商品的单笔限购数。',
    invalid_coupon: '请核对优惠码、优惠金额和次数。',
    invalid_address: '请核对地址。仅支持非零 EVM 钱包地址，混合大小写须通过校验。',
    invalid_codes: '卡密须每行一条，单条最多 500 字，不能包含控制字符。',
    empty_codes: '请先粘贴卡密或选取 TXT 文件。',
    invalid_file: '请使用 5 MB 以内的 UTF-8 纯文本文件，每行一条卡密。',
    file_pending: '请等待文件读取完成。',
    rate_limited: '操作频繁，请稍等片刻再试。',
    payment_unavailable: '暂时无法核验支付，请稍后复查原单。',
    supplier_unavailable: '暂时无法连接供应商，请检查站点或稍后重试。',
    supplier_timeout: '供应商未及时回应，请稍后重试。',
    supplier_auth_failed: '供应商拒绝了连接，请核对站点与对接凭据。',
    supplier_rejected: '供应商未接受请求，请检查上游授权。',
    invalid_supplier_response: '上游返回的数据不完整，请核对接口版本。',
    supplier_catalogue_too_large: '目录超过单页限制，请联系上游拆分规格。',
    unsupported_supplier_protocol: '上游协议版本不兼容。',
    invalid_supplier_origin: '请填写完整的 HTTPS 站点根地址，不含路径、账号或参数。',
    invalid_supplier_key: '请核对供应商提供的 API Key。',
    invalid_supplier_secret: '请核对供应商提供的 API Secret。',
    currency_mismatch: '上游币种已变化，请重新核对目录和价格。',
    price_changed: '上游价格已变化，请刷新目录并重新定价。',
    sku_unavailable: '此规格已不可用，请刷新上游目录。',
    insufficient_balance: '上游采购余额不足，请先核对余额。',
    insufficient_stock: '库存不足，请先复查上游货源。',
    out_of_stock: '当前库存不足。',
    no_selection: '请先选择至少一款商品。',
    price_missing: '请为选中的每个规格填写有效的 USDT 售价。',
    invalid_cost_rate: '请填写每 1 USDT 对应的上游币种数量，须大于零，最多 12 位小数。',
    invalid_markup: '请填写加价率或每份加价。加价率最多 2 位小数，每份加价最多 6 位小数，均不能为负。',
    invalid_cost: '所选规格的成本格式有误或币种不同，请刷新目录核对。',
    markup_limit: '有规格的售价超过 1,000,000 USDT，未填入任何售价。请调整加价或取消选择。',
    required: '请填写必填内容，不能仅有空格。',
    invalid_reference: '预存凭据无效，请核对原单。',
    storage_unavailable: '无法在本机保存预存单号。请先允许本站使用浏览器存储。',
    uncertain: '未收到完整结果，请先刷新核对记录，避免重复提交。',
    unavailable: '暂时无法读取数据，请检查网络并重试。',
  }),
)

export function message(error) {
  if (error?.status === 429) return messages.get('rate_limited')
  return messages.get(error?.code) ?? '操作未完成，请检查输入和网络，刷新核对后再试。'
}

export const idPattern = /^[a-z0-9_]{1,64}$/
export const keyPattern = /^admin_[\da-f]{64}$/
export const refPattern = /^[\da-f]{32}$/

export const modeNames = new Map([
  ['direct', '钱包直连'],
  ['delegated', '自托管或第三方委托'],
  ['hosted', '官方托管'],
])

export function paymentMode(value, configured) {
  if (!modeNames.has(value)) throw new Problem('invalid_payment_mode')
  if (value === 'delegated' && configured !== true) throw new Problem('rpc_required')
  return value
}

export function validId(id) {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Problem('not_found')
  return id
}

export function adminKey(value) {
  if (typeof value !== 'string' || !keyPattern.test(value)) throw new Problem('invalid_key')
  return value
}

export function wallet(value) {
  if (typeof value !== 'string' || !/^0x[\da-fA-F]{40}$/.test(value) || /^0x0{40}$/.test(value))
    throw new Problem('invalid_address')
  return value
}

export function required(value) {
  if (!value) throw new Problem('required')
  return value
}

export let retailMinimum = '0.1'
export let retailMicros = 100_000n

export function setRetailMinimum(value) {
  retailMinimum = value === '0.1' ? '0.1' : '1'
  retailMicros = scaled(retailMinimum, 6)
  messages.set('invalid_amount', '请填写 ' + retailMinimum + ' 至 1,000,000 的金额，最多 6 位小数。')
}

export const depositAmount = (value) => amount(value, 'deposit')

export function amount(value, kind = 'retail') {
  const issue =
    kind === 'deposit' ? 'invalid_deposit' : kind === 'discount' ? 'invalid_discount' : kind === 'wholesale' ? 'invalid_wholesale' : 'invalid_amount'
  if (typeof value !== 'string') throw new Problem(issue)
  if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,6})?$/.test(value)) throw new Problem(issue)
  const [whole, fraction = ''] = value.split('.')
  const units = BigInt(whole + fraction.padEnd(6, '0'))
  const minimum = issue === 'invalid_deposit' ? 1_000_000n : issue === 'invalid_amount' ? retailMicros : 1n
  if (units < minimum || units > 1_000_000_000_000n)
    throw new Problem(issue)
  return value
}

const precisePrice = /^\d{1,30}(?:\.\d{1,18})?$/

function scaled(value, places) {
  const [integer, digits = ''] = value.split('.')
  return BigInt(integer + digits.padEnd(places, '0'))
}

export function belowCost(price, { currency, price: cost }) {
  if (currency !== 'USDT' || !precisePrice.test(cost)) return false
  return scaled(amount(price), 18) < scaled(cost, 18)
}

export function batchPricing(items, currency, { rate = '', percent = '', flat = '' }) {
  if (!items.length) throw new Problem('no_selection')
  if (typeof currency !== 'string' || !/^[A-Z]{3,12}$/.test(currency)) throw new Problem('invalid_cost')
  if (currency === 'USDT') rate = '1'
  if (
    typeof rate !== 'string' ||
    !/^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/.test(rate) ||
    scaled(rate, 18) === 0n
  )
    throw new Problem('invalid_cost_rate')
  if (
    typeof percent !== 'string' ||
    typeof flat !== 'string' ||
    (!percent && !flat) ||
    !/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(percent || '0') ||
    !/^(?:0|[1-9]\d{0,6})(?:\.\d{1,6})?$/.test(flat || '0')
  )
    throw new Problem('invalid_markup')
  const multiplier = (10000n + scaled(percent || '0', 2)) * 1000000n
  const divisor = scaled(rate, 18) * 10000n
  const extra = scaled(flat || '0', 6)
  let raised = 0
  const prices = items.map((item) => {
    if (item.currency !== currency || typeof item.price !== 'string' || !precisePrice.test(item.price))
      throw new Problem('invalid_cost')
    const micros = (scaled(item.price, 18) * multiplier + divisor - 1n) / divisor + extra
    if (micros > 1000000000000n) throw new Problem('markup_limit')
    if (micros < retailMicros) {
      raised++
      return retailMinimum
    }
    const digits = micros.toString().padStart(7, '0')
    return digits.slice(0, -6) + ('.' + digits.slice(-6)).replace(/0+$/, '').replace(/\.$/, '')
  })
  return { prices, raised }
}

export function money(value, currency = 'USDT') {
  if (value == null || value === '') return '—'
  const [integer, fraction] = String(value).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return grouped + (fraction ? '.' + fraction : '') + (currency ? ' ' + currency : '')
}

export function marketSymbol(market) {
  if (!market) return 'USDT'
  return market.chainId === 42161 && market.symbol === 'USDT' ? 'USD₮0' : market.symbol
}

export function marketName(market) {
  return (market?.network ?? 'BSC') + ' · ' + marketSymbol(market)
}

const formatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function timestamp(value) {
  return value && Number.isFinite(new Date(value).getTime()) ? formatter.format(new Date(value)) : '—'
}

export function safeOrigin(value) {
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::443)?\/?$/i.test(value))
    throw new Problem('invalid_supplier_origin')
  try {
    const url = new URL(value)
    if (!/\.(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(url.hostname)) throw new Problem('invalid_supplier_origin')
    return url.origin
  } catch {
    throw new Problem('invalid_supplier_origin')
  }
}

export function supplierCredentials(kind, key, secret) {
  const reserved = /^(?:shop_|admin_|wc_)[\da-f]{64}$/i
  if (
    typeof key !== 'string' ||
    !/^[!-~]{1,256}$/.test(key) ||
    reserved.test(key) ||
    (kind === 'peer' && !/^d_[\da-f]{32}$/.test(key))
  ) {
    throw new Problem('invalid_supplier_key')
  }
  if (
    typeof secret !== 'string' ||
    !/^[!-~]{1,512}$/.test(secret) ||
    reserved.test(secret) ||
    (kind === 'peer' && !/^dealer_[\da-f]{64}$/.test(secret))
  ) {
    throw new Problem('invalid_supplier_secret')
  }
  return { key, secret }
}

export function parseCodes(raw) {
  const seen = new Set()
  let duplicates = 0
  let blank = 0
  let invalid = 0
  for (const line of raw.split(/\r\n?|\n/)) {
    const code = line.trim()
    if (!code) {
      if (raw) blank++
    } else if (
      code.length > 500 ||
      /[\p{Cs}\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(code)
    ) {
      invalid++
    } else if (seen.has(code)) {
      duplicates++
    } else {
      seen.add(code)
    }
  }
  return { codes: [...seen], duplicates, blank, invalid }
}

export function validateCodes(raw, mandatory = false) {
  const parsed = parseCodes(raw)
  if (parsed.invalid) throw new Problem('invalid_codes')
  if (mandatory && !parsed.codes.length) throw new Problem('empty_codes')
  return parsed
}

export async function sendBatches({ codes, create, id, stock, report }) {
  let added = 0
  let processed = 0
  const send = async (fn) => {
    const batch = codes.slice(processed, processed + 25)
    const result = await fn(batch)
    if (
      !result ||
      (id && result.id != null && result.id !== id) ||
      typeof (result.id ?? id) !== 'string' ||
      !idPattern.test(result.id ?? id) ||
      !Number.isSafeInteger(result.added) ||
      result.added < 0 ||
      result.added > batch.length
    ) {
      throw new Problem('uncertain')
    }
    id = result.id ?? id
    added += result.added
    processed += batch.length
    report?.({ id, added, processed, total: codes.length })
  }
  if (create) await send(create)
  while (processed < codes.length) await send((batch) => stock(validId(id), batch))
  return { id, added, processed }
}

export function offerPayload(item, price, fields) {
  return {
    productId: item.productId,
    skuId: item.skuId,
    price: amount(price),
    ...(fields.category && { category: fields.category }),
    ...(fields.description && { description: fields.description }),
    active: fields.active,
    expectedCost: item.price,
    currency: item.currency,
  }
}

export function newReference() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

export function payable(topup, now = Date.now()) {
  if (
    topup?.state !== 'pending' ||
    !Number.isSafeInteger(topup.expiresAt) ||
    topup.expiresAt <= now ||
    typeof topup.received !== 'string' ||
    !/^0(?:\.0{1,18})?$/.test(topup.received)
  )
    return false
  try {
    wallet(topup.address)
    depositAmount(topup.amount)
    return true
  } catch {
    return false
  }
}
