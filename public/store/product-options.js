import { h, t, box, textBlock, price, message, productPath } from './ui.js'
import { maximum, sameGroup, subtotal } from './model.js'
import { stockLabel } from './catalog.js'
import { saleLabel } from './sale.js'

export function variants(product, products) {
  if (!product.group) return null
  const options = products
    .filter((item) => sameGroup(product, item))
    .sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0) || b.id.localeCompare(a.id))
  if (options.length < 2)
    return textBlock('p', 'product-option', [product.group, product.variant].filter(Boolean).join(' · '))
  return box(
    'product-variants',
    box('product-group', h('span', {}, t('选择规格', 'Choose an option')), h('bdi', {}, product.group)),
    h(
      'nav',
      { class: 'product-choices', 'aria-label': t('商品规格', 'Product options') },
      options.map((item) =>
        h(
          'a',
          {
            href: productPath(item.id),
            'data-testid': 'product-variant',
            'aria-current': item.id === product.id ? 'page' : null,
          },
          textBlock('strong', '', item.variant || item.name),
          h(
            'small',
            {},
            maximum(item) ? item.price + ' USDT' + (item.sale ? ' · ' + saleLabel() : '') : stockLabel(item),
          ),
        ),
      ),
    ),
  )
}

export function tierList(product) {
  const tiers = product.tiers?.filter((item) => item.quantity <= maximum(product))
  if (!tiers?.length) return null
  return box(
    'product-tiers',
    h('strong', {}, t('阶梯价', 'Volume pricing')),
    tiers.map(({ quantity, price }) =>
      h(
        'span',
        {},
        t(`${quantity} 件起`, `${quantity}+ items`),
        h('b', {}, price + t(' USDT / 件', ' USDT each')),
      ),
    ),
  )
}

export function totals(product, quantity, quote, needsCoupon, token, estimate) {
  const rows = []
  if (quote && quote.discount !== '0') {
    const detail = (label, value) =>
      box('row product-discount', h('span', {}, label), h('span', { translate: 'no' }, value + ' USDT'))
    const label = product.sale ? t('活动价小计', 'Sale subtotal') : t('标价小计', 'List price total')
    rows.push(detail(label, subtotal(product.price, quantity)))
    if (quote.tierDiscount !== '0')
      rows.push(
        detail(
          t(`阶梯优惠（${quote.unitPrice} USDT / 件）`, `Volume discount (${quote.unitPrice} USDT each)`),
          '−' + quote.tierDiscount,
        ),
      )
    if (quote.couponDiscount !== '0')
      rows.push(detail(t('优惠码抵扣', 'Coupon discount'), '−' + quote.couponDiscount))
  }
  const heading = needsCoupon
    ? t('用券前小计', 'Before coupon')
    : estimate
      ? t('预计合计', 'Estimated total')
      : rows.length || token
        ? t('最终应付', 'Total due')
        : t('商品小计', 'Subtotal')
  rows.push(box('row subtotal', h('span', {}, heading), quote ? price(quote.amount, token) : '—'))
  return rows
}

export function checkoutMessage(error, quantity, sale) {
  switch (error.code) {
    case 'quantity_limit':
      return t('购买数量超过当前限购，请刷新并重新选择数量。', 'The order limit changed. Reload and choose a quantity.')
    case 'price_changed':
      if (sale)
        return t(
          '活动可能已结束，或商品信息已变更。请刷新并核对新的应付金额。',
          'The sale may have ended or the item changed. Reload and check the new total.',
        )
      return t(
        '商品信息、价格或优惠已变更。请刷新并核对新的应付金额。',
        'The product, price or discount changed. Reload and check the new total.',
      )
    case 'out_of_stock':
      return quantity > 1
        ? t(
            '所选数量库存不足，请减少数量或刷新查看库存。',
            'Insufficient stock. Try a smaller quantity or reload to check availability.',
          )
        : message(error)
    case 'invalid_answer':
      return t(
        '请按要求填写 1 至 240 字的非敏感信息。',
        'Enter 1–240 characters as requested. Leave out sensitive information.',
      )
    case 'invalid_quote':
      return t('暂时无法核对应付金额，未创建订单。请重新核算。', 'Could not verify the total. No order was created. Try again.')
    default:
      return message(error)
  }
}
