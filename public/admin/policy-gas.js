import { api } from './api.js'
import { smallOrder } from './policy-limits.js'
import { knownMarket, nativeSymbol } from './sweep-markets.js'
import { decimal, units } from './sweep-tx.js'
import { button, div, el, field, hint, label, row } from './ui.js'
import { marketSymbol, money } from './values.js'

const { sampleAmount, maxFee, maxBps, minNet } = smallOrder
const sample = { amount: decimal(units(sampleAmount, 6), 6), maxFee, maxBps, minNet }
const positive = (value) => Number.isSafeInteger(value) && value > 0
const time = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function reference({ market, document: rule, time: opened }, result) {
  const { preview: quote, checkedAt } = result
  if (knownMarket(result.market) !== market || units(result.amount, 6) !== units(sample.amount, 6) ||
    !positive(checkedAt) || checkedAt < (opened - 5) * 1000 || quote?.state !== 'quoted' ||
    quote.version !== rule.version || !positive(quote.block) || !positive(quote.quotedAt) ||
    !positive(quote.expiresAt) || quote.quotedAt < rule.issuedAt * 1000 || quote.quotedAt > checkedAt + 5000 ||
    quote.expiresAt <= quote.quotedAt || quote.expiresAt > rule.expiresAt * 1000 ||
    quote.expiresAt - quote.quotedAt > rule.ttl * 1000 ||
    typeof quote.networkWei !== 'string' || !/^[1-9]\d{0,77}$/.test(quote.networkWei)) return null
  const network = BigInt(quote.networkWei)
  const cost = units(quote.cost, market.decimals)
  if (network >= 1n << 256n || !cost) return null
  return {
    cost, divisor: network * 10n ** BigInt(market.decimals - 6),
    until: time.format(quote.expiresAt), end: performance.now() + (quote.expiresAt - checkedAt),
  }
}

function equivalent(wei, { cost, divisor }, symbol) {
  const scaled = wei * cost
  if (scaled < divisor) return '折合不足 ' + money('0.000001', symbol)
  return '约 ' + money(decimal((scaled + divisor / 2n) / divisor, 6), symbol)
}

export function policyGas(context, amount) {
  const { market } = context
  const help = el('span')
  const limit = field('单笔 Gas 垫付上限', 'maxGasAdvance', { ...amount, suffix: nativeSymbol(market) }, help)
  const input = limit.querySelector('input')
  const query = button('查询折算', null, load, 'compact')
  query.setAttribute('id', 'policy-gas-quote')
  const output = el('div', { id: 'policy-gas-preview', role: 'status', 'aria-atomic': 'true' })
  let quote
  let timer
  function expire() {
    quote = null
    if (output.isConnected) output.replaceChildren(hint('折算报价已过期，请重新查询。'))
  }
  function update() {
    const value = input.value.trim()
    let wei
    try {
      wei = value && units(value)
      help.textContent = !value ? '执行器每笔最多可垫付的原生币，最多 18 位小数。'
        : wei > 0n ? '每笔最多垫付 ' + money(wei, 'wei') + '。' : '垫付上限须大于零。'
    } catch {
      help.textContent = '请填写十进制正数，最多 18 位小数。'
    }
    if (!quote) return
    if (quote.end <= performance.now()) return expire()
    output.replaceChildren(div('tight',
      wei > 0n ? label(equivalent(wei, quote, marketSymbol(market))) : hint('填写有效的垫付上限即可查看折算。'),
      hint('按本次链上成本折算，仅供参考。有效至 ' + quote.until + '（本地时间）。'),
    ))
  }
  async function load() {
    if (query.disabled || !output.isConnected) return
    query.disabled = true
    clearTimeout(timer)
    quote = null
    output.replaceChildren(hint('正在查询折算报价…'))
    try {
      const result = await api('/collection/estimate', { marketId: market.id, ...sample })
      if (!output.isConnected) return
      quote = reference(context, result)
    } catch {
      quote = null
    } finally {
      query.disabled = false
    }
    if (!output.isConnected) return
    if (!quote) return output.replaceChildren(hint('暂时无法核对折算报价，可继续手动设置垫付上限。'))
    update()
    if (quote) {
      timer = setTimeout(expire, Math.ceil(quote.end - performance.now()))
      timer.unref?.()
    }
  }
  input.addEventListener('input', update)
  input.addEventListener('change', update)
  update()
  return div('tight', limit, row(query), output)
}
