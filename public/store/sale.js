import { box, h, price, t } from './ui.js'

export const saleLabel = () => t('限时特价', 'Limited-time sale')

export function productPrice(value) {
  const amount = price(value)
  if (value.length > 8) amount.setAttribute('data-compact', '')
  return amount
}

export function saleDetails(sale) {
  if (!sale) return null
  const iso = new Date(sale.endsAt).toISOString()
  const deadline = iso.replace('T', ' ').replace(/(?:\.000)?Z$/, ' UTC')
  return box(
    'sale-info',
    box(
      'sale-heading',
      h('span', { class: 'sale-label' }, saleLabel()),
      h(
        'span',
        { class: 'sale-regular' },
        t('原价 ', 'Regular price '),
        h('del', { translate: 'no' }, sale.regularPrice + ' USDT'),
      ),
    ),
    h(
      'span',
      { class: 'sale-end' },
      t('截止 ', 'Ends '),
      h('time', { datetime: iso, translate: 'no' }, deadline),
    ),
  )
}
