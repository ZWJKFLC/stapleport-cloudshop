import { api } from './api.js'
import { bpsToPercent, percentToBps, smallOrder } from './policy-limits.js'
import { BSC_USDT, knownMarket } from './sweep-markets.js'
import { marketName, marketSymbol, message, money } from './values.js'
import {
  badge, banner, code, control, div, el, facts, field, fieldError, fold, form, hint, label,
  link, read, row, stack, submit, summary,
} from './ui.js'

const liveStates = new Map([
  ['eligible', '达到当前门槛'],
  ['below_threshold', '低于当前门槛，需自行归集'],
  ['limited', '链上费用受限，暂不能自动归集'],
  ['manual', '当前需自行归集'],
  ['unavailable', '暂时无法核对官方门槛'],
])
const reasons = new Map([
  ['ok', '满足本次试算条件'],
  ['absolute_cap', '费用超过单笔上限，提高订单金额也无法满足该上限。'],
  ['share_cap', '费用占比超过本次上限。'],
  ['min_net', '扣除费用后低于最低净收。'],
  ['min_gross', '低于规则的最低订单金额。'],
])
const time = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const positive = (value) => Number.isSafeInteger(value) && value > 0
const instant = (value) => positive(value) && Number.isFinite(new Date(value).getTime())
const bps = (value) => positive(value) && value <= 10000
const percent = (value) => Math.floor(value / 100) + '.' + String(value % 100).padStart(2, '0') + '%'

function units(value, decimals = 6) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,77})(?:\.\d{1,18})?$/.test(value)) return null
  const [whole, digits = ''] = value.split('.')
  if (digits.length > decimals) return null
  return BigInt(whole + digits.padEnd(decimals, '0'))
}

function validAmount(value, min) {
  const n = units(value)
  return n !== null && n >= min && n <= 10_000_000_000_000n
}

function currentThreshold(live, market, gross) {
  const { state, minimum, shareBps, quotedAt } = live ?? {}
  const graded = state === 'eligible' || state === 'below_threshold'
  const floor = units(minimum)
  if (!liveStates.has(state) || (shareBps !== null && !bps(shareBps)) ||
    (quotedAt !== null && !instant(quotedAt)) ||
    (graded && (!floor || !quotedAt || (gross >= floor) !== (state === 'eligible'))) ||
    (!graded && minimum !== null)) return hint(liveStates.get('unavailable'))
  return stack(
    row(label('当前官方门槛'), badge(liveStates.get(state), state === 'eligible' ? 'mint' : 'amber')),
    (graded || shareBps) && facts(
      graded && summary('最低归集金额', money(minimum, marketSymbol(market))),
      shareBps && summary('官方费用占比上限', percent(shareBps)),
    ),
    quotedAt && hint('官方报价时间 ' + time.format(quotedAt)),
  )
}

function validPreview(quote, market, input) {
  if (!positive(quote.version) || !positive(quote.block) || !instant(quote.quotedAt) ||
    !instant(quote.expiresAt) || quote.expiresAt <= quote.quotedAt || !reasons.has(quote.reason)) return false
  const value = (name) => units(quote[name], market.decimals)
  if (['cost', 'reserve', 'markup', 'totalFee', 'maxFee', 'minNet', 'minGross'].some((name) => value(name) === null))
    return false
  const fee = value('totalFee')
  if (!value('cost') || fee !== value('cost') + value('reserve') + value('markup')) return false
  if (market.chainId === 42161) {
    const data = units(quote.arbitrum?.l1Data, market.decimals)
    const execution = units(quote.arbitrum?.execution, market.decimals)
    if (data === null || execution === null || execution + data !== value('cost')) return false
  } else if (Object.hasOwn(quote, 'arbitrum')) return false
  if (quote.reason === 'absolute_cap' ? quote.minimum !== null : !units(quote.minimum)) return false
  if (quote.reason !== 'ok') return quote.estimatedNet === null
  const gross = units(input.amount, market.decimals)
  const net = value('estimatedNet')
  return net !== null && net + fee === gross && gross >= value('minGross') && gross >= value('minimum') &&
    fee <= value('maxFee') && fee <= units(input.maxFee, market.decimals) &&
    net >= value('minNet') && net >= units(input.minNet, market.decimals) &&
    fee * 10000n <= gross * BigInt(input.maxBps)
}

function previewResult(quote, market, input) {
  if (quote === null) return hint('官方暂未提供该网络与币种的试算报价。')
  if (quote?.state === 'paused') return hint('该网络与币种的试算已暂停。')
  if (quote?.state !== 'quoted' || !validPreview(quote, market, input))
    return hint('暂时无法核对试算报价，请稍后再试。')
  const price = (value) => money(value, marketSymbol(market))
  const portion = (value) => value === '0' ? '<' + price('0.000001') : price(value)
  const ok = quote.reason === 'ok'
  return stack(
    row(label('下发规则试算'), badge('规则版本 ' + quote.version)),
    banner(reasons.get(quote.reason), ok ? 'good' : 'warn'),
    facts(
      summary('试算手续费', price(quote.totalFee)),
      summary('试算最低金额', quote.minimum === null ? '超过单笔费用上限' : price(quote.minimum)),
      ok && summary('预计净收', price(quote.estimatedNet)),
    ),
    div('tight',
      hint('报价时间 ' + time.format(quote.quotedAt)),
      hint('有效至 ' + time.format(quote.expiresAt)),
    ),
    fold(
      '费用明细与试算条件',
      facts(
        summary('链上成本', price(quote.cost)),
        quote.arbitrum && summary('其中 L2 执行费', portion(quote.arbitrum.execution)),
        quote.arbitrum && summary('其中 L1 数据费', portion(quote.arbitrum.l1Data)),
        summary('执行缓冲', price(quote.reserve)),
        summary('加价', price(quote.markup)),
        summary('单笔费用上限', price(quote.maxFee)),
        summary('费用占比上限', percent(input.maxBps)),
        summary('最低净收', price(quote.minNet)),
        summary('规则最低订单额', price(quote.minGross)),
        summary('报价区块', '#' + quote.block),
      ),
      quote.arbitrum && hint('L2 执行费和 L1 数据费按网络费占比分摊，已计入链上成本。实际扣费以归集回执为准。'),
      hint('规则与本次输入同时适用。单笔费用上限取较低值，最低净收取较高值。'),
    ),
  )
}

export function collectionEstimate(ctx) {
  const { shop, paymentMarkets } = ctx.data
  if (!shop || !paymentMarkets) return null
  const title = '试算自动归集门槛'
  if (shop.paymentMode !== 'hosted') {
    return fold(
      title,
      hint('钱包直连和委托收款无需查询官方门槛。你可手动归集，或在自有 Worker 上启用自动归集并设置延后条件，链上费用由独立的 Gas 钱包支付。'),
      link('查看资金归集', '#sweep', 'wallet', 'text-link'),
    )
  }
  const { choices, enabled } = paymentMarkets
  if (!Array.isArray(choices) || !choices.every(knownMarket) || !Array.isArray(enabled) ||
    !choices.some((item) => item.id === BSC_USDT.id)) return null
  const markets = new Map(choices.map((item) => [item.id, knownMarket(item)]))
  const decimal = { inputmode: 'decimal', maxlength: 15, autocomplete: 'off' }
  const priceUnit = el('span')
  const feeUnit = el('span')
  const netUnit = el('span')
  const ratio = el('span', { 'aria-live': 'polite' })
  const token = div('tight')
  const limits = fold(
    '本次试算上限',
    hint('只用于本次试算，不会保存，也不会改变当前官方门槛。'),
    field('单笔费用上限', 'maxFee', { ...decimal, value: '0.02', suffix: feeUnit }),
    field('费用占比上限', 'maxPercent', { ...decimal, value: '1.5', suffix: '%' }, ratio),
    field('最低净收', 'minNet', { ...decimal, value: '0.08', suffix: netUnit }),
  )
  const output = el('div', { role: 'status', 'aria-live': 'polite' })
  const timers = new Set()
  let revision = 0
  function clear() {
    revision++
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    target.querySelector('[role=alert]')?.replaceChildren()
    output.replaceChildren()
  }
  function changed() {
    const previous = output.childElementCount
    clear()
    if (previous) output.replaceChildren(hint('参数已更改，请重新试算。'))
    const market = markets.get(read(target, 'marketId'))
    priceUnit.textContent = feeUnit.textContent = netUnit.textContent = market ? marketSymbol(market) : ''
    token.replaceChildren()
    if (market) token.append(hint('链 ID ' + market.chainId + ' · 代币合约'), code(market.token))
    const value = percentToBps(read(target, 'maxPercent'))
    ratio.textContent = value ? value + ' 基点等于 ' + percent(value) + '。' : '请输入 0.01 至 100，最多两位小数。'
  }
  function smallExample() {
    control(target, 'amount').value = smallOrder.sampleAmount
    control(target, 'maxFee').value = smallOrder.maxFee
    control(target, 'minNet').value = smallOrder.minNet
    control(target, 'maxPercent').value = bpsToPercent(smallOrder.maxBps)
    limits.open = true
    changed()
  }
  async function run() {
    if (ctx.demo) return
    clear()
    const request = revision
    const market = markets.get(read(target, 'marketId'))
    const input = {
      marketId: market?.id, amount: read(target, 'amount'), maxFee: read(target, 'maxFee'),
      maxBps: percentToBps(read(target, 'maxPercent')), minNet: read(target, 'minNet'),
    }
    if (!market) return fieldError(target, '请重新选择网络与币种。')
    if (!validAmount(input.amount, 100000n))
      return fieldError(target, '订单标价须为 0.1 至 10,000,000，最多 6 位小数。')
    if (!validAmount(input.maxFee, 1n) || !validAmount(input.minNet, 0n) || !input.maxBps) {
      limits.open = true
      return fieldError(target, !input.maxBps
        ? '费用占比须为 0.01% 至 100%，最多两位小数。'
        : '单笔费用上限至少为 0.000001，最低净收可为 0。两者最大为 10,000,000，最多 6 位小数。')
    }
    const current = () => request === revision && target.isConnected
    output.replaceChildren(hint('正在查询 ' + marketName(market) + ' 的自动归集门槛…'))
    let result
    try {
      result = await api('/collection/estimate', input)
    } catch (error) {
      if (!current()) return
      output.replaceChildren()
      const notice = error.code === 'rate_limited' || error.status === 429 ? message(error)
        : error.code === 'market_unavailable' ? '收款方案已变更，请刷新后核对。'
          : '暂时无法获取归集试算，请稍后重试。'
      return fieldError(target, notice)
    }
    if (!current()) return
    const receivedAt = performance.now()
    const { live, preview, checkedAt } = result
    if (knownMarket(result.market) !== market || units(result.amount) !== units(input.amount) || !instant(checkedAt)) {
      output.replaceChildren()
      return fieldError(target, '未能核对网络、币种或订单金额，请重新试算。')
    }
    function expiring(view, expiresAt, name) {
      if (!instant(expiresAt)) return view
      const container = div('', view)
      const expire = () => {
        if (current()) container.replaceChildren(banner(name + '已过期，请重新试算。'))
      }
      const left = expiresAt - checkedAt - (performance.now() - receivedAt)
      if (left <= 0) expire()
      else {
        const timer = setTimeout(expire, Math.ceil(left))
        timer.unref?.()
        timers.add(timer)
      }
      return container
    }
    output.replaceChildren(stack(
      div('tight',
        label(marketName(market) + ' · ' + money(result.amount, marketSymbol(market))),
        hint('查询时间 ' + time.format(checkedAt) + '（本地时间）'),
      ),
      expiring(currentThreshold(live, market, units(input.amount)),
        instant(live?.quotedAt) ? live.quotedAt + 120000 : null, '官方门槛报价'),
      expiring(previewResult(preview, market, input), preview?.expiresAt, '试算报价'),
      hint('实际费用可能变化，执行前须重新计算。未达到自动归集门槛时，请自行归集。'),
    ))
  }
  const target = form(
    'collection-estimate',
    run,
    hint('官方托管支持在开通币种前查询。试算不会建单、授权或扣款。结果不限制开单，也不保证自动归集或延后执行。'),
    field('网络与币种', 'marketId', {
      value: BSC_USDT.id,
      choices: [...markets.values()].map((item) =>
        [item.id, marketName(item) + (enabled.includes(item.id) ? '' : '（未开通）')]),
    }),
    token,
    field('订单标价', 'amount', { ...decimal, value: '0.1', suffix: priceUnit }, '按所选币种的相同面额试算。'),
    limits,
    row(
      submit('试算归集门槛', 'coins', ''),
      el('button', { type: 'button', class: 'button', id: 'estimate-small', onclick: smallExample }, '填入 0.1 U 小单示例'),
    ),
    output,
  )
  for (const name of ['marketId', 'amount', 'maxFee', 'maxPercent', 'minNet']) {
    control(target, name).addEventListener('input', changed)
    control(target, name).addEventListener('change', changed)
  }
  changed()
  return fold(title, target)
}
