import { api } from './api.js'
import { BSC_USDT, knownMarket } from './sweep-markets.js'
import { adminKey, marketName, modeNames, Problem } from './values.js'
import {
  badge, banner, button, code, control, decision, div, el, fold, form, hint, keyField, label,
  read, row, stack, submit,
} from './ui.js'

const primary = BSC_USDT.id

export function walletLabel(markets) {
  const count = markets?.enabled?.length
  return count > 1 ? 'BSC · USDT 等 ' + count + ' 项' : 'BSC · USDT'
}

function validMarkets({ version, choices, enabled, supported }) {
  if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER ||
    !Array.isArray(choices)) return false
  if (!choices.every(knownMarket) || !Array.isArray(enabled) || !enabled.includes(primary) ||
    (!version && enabled.length !== 1)) return false
  const ids = new Set(choices.map((item) => item.id))
  return ids.size === choices.length && [enabled, supported].every((list) =>
    Array.isArray(list) && list.every((id) => ids.has(id)) &&
    new Set(list).size === list.length,
  )
}

function choiceView({ item, input, available }) {
  return el(
    'label',
    { class: 'choice record' },
    input,
    div(
      'tight',
      row(
        label(marketName(item)),
        hint('链 ID ' + item.chainId),
        item.id === primary && badge('默认'),
        !available && badge('当前方案不可用', 'amber'),
      ),
      hint(code(item.token)),
    ),
  )
}

export function paymentMarkets(ctx) {
  const { shop, paymentMarkets: markets } = ctx.data
  if (!markets || ctx.data.retailMinimum !== '0.1') return null
  if (!validMarkets(markets)) return banner('收款网络与币种信息不完整，请刷新核对。')
  const { version, choices, enabled, supported } = markets
  const consent = el('input', { type: 'checkbox', name: 'acknowledged', required: true, onchange: update })
  const save = submit('保存收款网络与币种', 'shield')
  const refresh = button('刷新收款设置', 'refresh', () => ctx.sync('settings'))
  refresh.hidden = true
  const mode = modeNames.get(shop.paymentMode ?? 'hosted')
  const options = choices.map((item) => {
    const active = enabled.includes(item.id)
    const available = supported.includes(item.id)
    const input = el('input', {
      type: 'checkbox', name: 'enabled', value: item.id, checked: active,
      disabled: ctx.demo || item.id === primary || (!available && !active),
      'aria-label': marketName(item),
      onchange() {
        consent.checked = false
        update()
      },
    })
    return { item, input, active, available }
  })
  const changed = () => options.some(({ input, active }) => active !== input.checked)
  const blocked = () => options.some(({ input, available }) => input.checked && !available)
  function update() {
    save.disabled = ctx.demo || !refresh.hidden || !changed() || blocked() || !consent.checked
    ctx.markChanged?.(changed())
  }
  async function apply(target) {
    if (ctx.demo || !refresh.hidden || !changed()) return
    const selected = options.filter(({ input }) => input.checked).map(({ item }) => item)
    const ids = selected.map(({ id }) => id)
    if (!ids.includes(primary) || !consent.checked) throw new Problem('invalid_market')
    if (blocked()) throw new Problem('market_unavailable')
    const value = read(target, 'key')
    control(target, 'key').value = ''
    const key = adminKey(value)
    if (!(await decision(
      '确认更新收款网络与币种？',
      stack(
        div('tight', hint('新零售订单 · ' + mode), label(selected.map(marketName).join('、'))),
        div('tight', hint('已保存的收款钱包'), code(shop.treasury)),
        version === 0 && hint('建议先备份店铺。开通后须用支持多链的新版程序读取订单。'),
        hint('只保存本次选择。关闭选项仅影响新订单，已有订单仍按原网络与币种处理。'),
      ),
      '确认保存',
    ))) return
    try {
      const result = await api('/payment-markets', {
        version, enabled: ids, key, acknowledged: true,
        treasury: shop.treasury, paymentMode: shop.paymentMode,
      })
      if (result.version !== version + 1) throw new Problem('uncertain')
    } catch (error) {
      if (['market_changed', 'market_upgrade_required', 'uncertain'].includes(error.code) || error.status >= 500) {
        ctx.invalidate?.()
        refresh.hidden = false
        for (const input of target.querySelectorAll('input')) input.disabled = true
        update()
      }
      throw error
    }
    await ctx.sync('settings', '收款网络与币种已更新，仅影响新订单')
  }
  update()
  return fold(
    '收款网络与币种（可选）',
    form(
      'payment-markets',
      apply,
      version === 0 && banner(
        '仅启用 0.10 USDT 零售底价的店铺可主动开通多链收款。建议先备份数据库、配置和密钥。开通后须用新版程序读取订单。',
        'neutral',
      ),
      div(
        'tight',
        label('当前收款方案 · ' + mode),
        hint('单独保存以下选项。更换收款方案或钱包时，请先保存对应设置。'),
        supported.length < choices.length && shop.paymentMode === 'delegated' &&
          hint('委托收款需为每条网络配置独立 RPC。请补齐配置并刷新，或取消不可用的可选币种。'),
        choices.some(({ token }) => token === shop.treasury) && hint('收款地址不能与所选币种的代币合约地址相同。'),
      ),
      div('records', options.map(choiceView)),
      div(
        'tight',
        hint('商品按 USDT 标价，USDC 按相同面额支付。资金留在原网络，不跨链、不自动兑换。'),
        hint('部分网络的最终确认较慢。官方托管金额未达到自动归集门槛时，仍需你自行归集。'),
        hint('关闭选项只影响新订单。已有订单仍按原网络与币种处理。'),
      ),
      el('label', { class: 'choice' }, consent, '我已逐链确认能控制收款钱包，并可接收所选币种。'),
      keyField(),
      row(save, refresh),
    ),
  )
}
