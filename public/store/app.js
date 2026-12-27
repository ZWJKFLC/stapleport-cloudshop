import {
  h,
  t,
  locale,
  toggleLanguage,
  icon,
  brand,
  box,
  link,
  message,
  empty,
  skeleton,
  retry,
  contact,
} from './ui.js'
import { getShop } from './api.js'
import { inTelegram, validId } from './model.js'
import { catalog, unopened } from './catalog.js'
import { productPage } from './product.js'
import { orderList, orderPage } from './orders.js'

const root = document.getElementById('app')
const path = location.pathname
const isPrivate = path === '/orders' || path.startsWith('/order/')
document.documentElement.lang = locale
inTelegram()

function mount(shop, view) {
  const name = shop?.name || t('数字商店', 'Digital Store')
  const header = h(
    'header',
    { class: 'topbar' },
    link('/', 'brand', brand(), h('bdi', {}, name)),
    h(
      'nav',
      {},
      h(
        'button',
        {
          class: 'language',
          type: 'button',
          click: toggleLanguage,
          'aria-label': t('Switch to English', '切换到中文'),
        },
        icon('globe'),
        t('EN', '中文'),
      ),
      link('/orders', 'orders-btn' + (isPrivate ? ' current' : ''), icon('orders'), t('本机订单', 'Orders')),
    ),
  )
  const main = h('main', { 'data-nosnippet': isPrivate }, view)
  const footer = h(
    'footer',
    {},
    path === '/' && shop?.support ? contact(shop.support) : null,
    box(
      'row footer-line',
      h('span', {}, t('由 Stapleport 提供支付支持', 'Payments by Stapleport')),
      link('/', '', t('店铺首页', 'Storefront'), icon('arrow')),
    ),
  )
  root.replaceChildren(header, main, footer)
}

async function boot() {
  let data
  try {
    data = await getShop(path)
  } catch (error) {
    if (!isPrivate) {
      mount(null, empty('alert', t('暂时无法打开店铺', 'Store unavailable'), message(error), retry()))
      return
    }
    data = { shop: null, products: [] }
  }
  const { shop } = data
  const products = data.products.filter((item) => validId(item?.id))
  const item = /^\/p\/([a-z0-9_]+)$/.exec(path)
  const single = /^\/order\/([a-z0-9_]+)$/.exec(path)
  let view
  if (path === '/orders') view = orderList(shop, products)
  else if (single) view = orderPage(single[1], shop)
  else if (!shop) view = unopened()
  else if (item) view = productPage({ shop, products }, item[1])
  else view = catalog({ shop, products })
  mount(shop, view)
}

if (!root.textContent.trim()) mount(null, skeleton())
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload()
})
boot().catch(() =>
  mount(
    null,
    empty(
      'alert',
      t('暂时无法显示页面', 'Page unavailable'),
      t(
        '请重新载入。已有订单请先到本机订单核对。',
        'Reload the page. Check Orders before trying to buy again.',
      ),
      retry(),
    ),
  ),
)
