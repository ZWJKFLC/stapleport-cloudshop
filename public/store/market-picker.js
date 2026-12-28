import { box, h, icon, note, t } from './ui.js'
import { orderMarket, tokenName } from './markets.js'

export function networkLabel(market) {
  return market.network + ' · ' + t('链 ID ', 'Chain ID ') + market.chainId
}

export function marketLabel(market) {
  return tokenName(market) + ' · ' + networkLabel(market)
}

export function contractCode(market) {
  return h('code', { class: 'market-contract', translate: 'no', dir: 'ltr' }, market.token)
}

export function denomination(market) {
  const token = tokenName(market)
  if (token === 'USDT') return null
  return note(t(
    `商品以 USDT 标价。店主按 1 USDT = 1 ${token} 收款。`,
    `Prices are in USDT. This store accepts 1 ${token} for each 1 USDT.`,
  ))
}

export function marketHistory(record) {
  const market = orderMarket(record)
  if (!market || (!record.id && !record.market)) return null
  return box(
    'market-history',
    h('span', { translate: 'no' }, marketLabel(market)),
    h('span', { class: 'muted' }, t('代币合约 ', 'Token contract '), contractCode(market)),
  )
}

export function marketPicker(markets, previousId, change) {
  if (!markets?.length) return null
  const select = h(
    'select',
    {
      name: 'marketId',
      id: 'payment-market',
      'data-testid': 'payment-market',
      'aria-describedby': 'market-info',
      required: true,
      autocomplete: 'off',
    },
    markets.length > 1 && h(
      'option', { value: '', disabled: true }, t('请选择网络和币种', 'Select network and token'),
    ),
    markets.map((market) => h(
      'option',
      { value: market.id, translate: 'no' },
      `${tokenName(market)} · ${market.network} (${market.chainId})`,
    )),
  )
  const info = h('div', { class: 'market-info', id: 'market-info', 'aria-live': 'polite', 'aria-atomic': 'true' })
  const current = () => markets.find(({ id }) => id === select.value)
  select.value = markets.length === 1 ? markets[0].id : markets.find((item) => item.id === previousId)?.id ?? ''
  function describe() {
    const market = current()
    if (!market) return info.replaceChildren()
    info.replaceChildren(
      box('network', icon('stack'), marketLabel(market)),
      h('p', { class: 'note' }, t('代币合约，仅供核对', 'Token contract for verification only'), contractCode(market)),
      ...[denomination(market)].filter(Boolean),
    )
  }
  select.addEventListener('change', () => {
    describe()
    change(current()?.id)
  })
  describe()
  const node = box(
    'market-picker',
    h('label', { for: 'payment-market' }, t('支付网络和币种', 'Payment network and token')),
    select,
    info,
  )
  return { node, select, current }
}
