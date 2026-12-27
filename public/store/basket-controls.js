import { h, icon, link, t, warning, message } from './ui.js'
import { addProduct, basketKey, basketCount, basketEvent, eligible, readBasket } from './basket-store.js'

export function basketMessage(error) {
  switch (error.code) {
    case 'basket_unavailable':
      return t(
        '购物车中有商品已不支持合单，请刷新后核对。',
        'An item can no longer be combined. Reload and check your cart.',
      )
    case 'basket_quantity':
      return t(
        '加上购物车中的数量后，已超过该商品限购或库存。请在购物车中调整数量。',
        'This would exceed the available stock or order limit. Adjust the quantity in your cart.',
      )
    case 'basket_limit':
      return t('购物车最多可放 10 件，请先调整数量。', 'Your cart holds up to 10 items. Adjust the quantities first.')
    case 'basket_changed':
      return t('购物车已在其他页面更新，请重新核对。', 'Your cart changed in another tab. Please review it.')
    case 'storage':
      return t(
        '浏览器无法读写购物车。请允许本站存储数据后再试。',
        'Cannot access your cart. Allow site storage and try again.',
      )
    default:
      return message(error)
  }
}

export function basketLink(active) {
  const count = h('span', { class: 'basket-count', 'aria-live': 'polite' })
  const label = t('购物车', 'Cart')
  const anchor = h(
    'a',
    {
      href: '/basket',
      class: 'basket-link',
      'aria-current': active ? 'page' : null,
      'data-testid': 'basket-link',
      title: label,
    },
    icon('bag'),
    h('span', { class: 'basket-label' }, label),
    count,
  )
  function refresh() {
    let total
    try {
      total = basketCount(readBasket())
    } catch {}
    count.textContent = total ? String(total) : ''
    anchor.setAttribute('aria-label', total ? label + ' (' + total + ')' : label)
  }
  refresh()
  window.addEventListener(basketEvent, refresh)
  window.addEventListener('storage', (event) => {
    if (event.key === basketKey || event.key === null) refresh()
  })
  return anchor
}

export function addButton(product, quantity, feedback) {
  if (!eligible(product)) return null
  return h(
    'button',
    {
      type: 'button',
      class: 'btn full basket-add',
      'data-testid': 'basket-add',
      click: () => {
        const open = link('/basket', 'back', t('查看购物车', 'View cart'), icon('arrow'))
        try {
          addProduct(product, quantity.valueAsNumber)
          feedback.replaceChildren(
            h('p', { role: 'status', class: 'basket-added' }, t('已加入购物车', 'Added to cart'), open),
          )
        } catch (error) {
          feedback.replaceChildren(warning(basketMessage(error)), open)
        }
      },
    },
    icon('bag'),
    t('加入购物车', 'Add to cart'),
  )
}
