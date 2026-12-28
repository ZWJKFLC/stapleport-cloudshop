import { box, h, icon, link, note, price, t, textBlock } from './ui.js'
import { productArt } from './art.js'
import { BASKET, basketTotals, localQuote, maximum } from './model.js'
import { basketCount, eligible } from './basket-store.js'

export function planBasket(entries, products) {
  const rows = entries.map(({ productId, quantity }) => {
    const product = products.find((item) => item.id === productId)
    const quote = eligible(product) ? localQuote(product, quantity) : null
    return { productId, product, quantity, quote }
  })
  const count = basketCount(entries)
  if (!rows.length || rows.some((item) => !item.quote)) return { rows, count }
  const items = rows.map(({ productId, product, quantity }) => ({
    productId,
    quantity,
    price: product.price,
    version: product.version,
  }))
  const totals = basketTotals(items.map((item, i) => ({ ...item, amount: rows[i].quote.amount })))
  const input = items.length === 1 ? items[0] : { productId: BASKET, items }
  return { rows, count, input, totals }
}

export function matchesEstimate(plan, result) {
  if (!plan.totals || result.tierDiscount !== plan.totals.tierDiscount) return false
  if (plan.rows.length === 1) return result.unitPrice === plan.rows[0].quote.unitPrice
  return plan.rows.every(({ product, quote }, i) => {
    const item = result.items[i]
    return item.amount === quote.amount && item.name === product.name && item.variant === (product.variant ?? '')
  })
}

function issue(product) {
  if (!product) return t('此商品已下架，请移除。', 'This item is no longer listed. Remove it to continue.')
  if (!eligible(product)) return t('不支持合单，请移除后单独购买。', 'Remove this item and order it separately.')
  const max = maximum(product)
  if (!max) return t('已售罄，请移除或稍后再试。', 'Sold out. Remove this item or try later.')
  return t('本单最多可购 ' + max + ' 件，请减少数量。', 'Reduce the quantity to ' + max + ' or fewer.')
}

function line(row, index, count, change) {
  const { product, productId, quantity, quote } = row
  const title = product
    ? [product.name, product.variant].filter(Boolean).join(' · ')
    : t('已下架商品', 'Unlisted item') + ' ' + (index + 1)
  const type = (action, label, content, disabled) =>
    h(
      'button',
      {
        type: 'button',
        class: 'basket-' + action,
        'data-testid': 'basket-' + action,
        'aria-label': label + ' · ' + title,
        click: () => change(index, action),
        disabled,
      },
      content,
    )
  const remove = t('移除', 'Remove')
  const details = quote
    ? note(
        (quote.tierDiscount !== '0' ? t('阶梯价 ', 'Volume price ') : '') +
          quote.unitPrice + t(' USDT / 件', ' USDT each'),
      )
    : h('p', { class: 'note basket-issue' }, issue(product))
  return h(
    'article',
    { class: 'basket-line', 'data-product': productId, 'data-testid': 'basket-item' },
    box(
      'basket-row-title',
      product ? productArt(product, index) : box('basket-placeholder', icon('inbox')),
      box(
        'basket-name',
        product
          ? link('/p/' + productId, '', textBlock('strong', '', title))
          : textBlock('strong', '', title),
        details,
      ),
      type('remove', remove, remove, false),
    ),
    box(
      'row',
      box(
        'stepper',
        type('decrease', t('减少数量', 'Decrease quantity'), icon('minus'), quantity < 2),
        h('span', { 'data-testid': 'basket-quantity' }, String(quantity)),
        type(
          'increase',
          t('增加数量', 'Increase quantity'),
          icon('plus'),
          !quote || quantity >= maximum(product) || count >= 10,
        ),
      ),
      quote ? price(quote.amount) : '—',
    ),
  )
}

export function basketLines(plan, change) {
  return box('sheet basket-lines', plan.rows.map((item, index) => line(item, index, plan.count, change)))
}

export function basketSummary(plan, quote, token) {
  const values = quote ?? plan.totals
  const detail = (label, value) =>
    box('row product-discount', h('span', {}, label), h('span', { translate: 'no' }, value + ' USDT'))
  const lines = []
  if (values && (values.tierDiscount !== '0' || (quote && quote.couponDiscount !== '0'))) {
    lines.push(detail(t('标价合计', 'List price total'), plan.totals.price))
    if (values.tierDiscount !== '0') lines.push(detail(t('阶梯优惠', 'Volume discount'), '−' + values.tierDiscount))
    if (quote && quote.couponDiscount !== '0')
      lines.push(detail(t('优惠码抵扣', 'Coupon discount'), '−' + quote.couponDiscount))
  }
  const label = quote ? t('最终应付', 'Total due') : t('预计合计', 'Estimated total')
  lines.push(box('row subtotal', h('span', {}, label), values ? price(values.amount, token) : '—'))
  return lines
}
