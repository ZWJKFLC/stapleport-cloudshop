import {
  h,
  t,
  catalogRoute,
  homePath,
  locale,
  selectLanguage,
  toggleLanguage,
  icon,
  box,
  link,
  message,
  empty,
  skeleton,
  retry,
  contact,
} from './ui.js'
import { getShop } from './api.js'
import { shopMark } from './art.js'
import { inTelegram, validId } from './model.js'
import { catalog, unopened } from './catalog.js'
import { productPage } from './product.js'
import { orderList, orderPage } from './orders.js'
import { basketLink } from './basket-controls.js'
import { applyTheme } from './themes.js'
import { captureReferral } from './referral.js'

const root = document.getElementById('app')
const guides = document.getElementById('store-categories')
const path = location.pathname
const route = catalogRoute(path)
const alternate = selectLanguage(route, root.dataset.bilingual === '1')
const single = /^\/order\/([a-z0-9_]{1,64})$/.exec(path)
const isPrivate = path === '/orders' || !!single
const isBasket = path === '/basket'
document.documentElement.lang = locale
if (isPrivate) document.title = t('我的订单', 'My orders')
if (isBasket) document.title = t('购物车', 'Cart')
inTelegram()
const showReferral = captureReferral()

function mount(shop, view) {
  const name = shop?.name || t('数字商店', 'Digital Store')
  const header = h(
    'header',
    { class: 'topbar' },
    link(homePath, 'brand', shopMark(shop), h('bdi', {}, name)),
    h(
      'nav',
      { 'aria-label': t('店铺导航', 'Store navigation') },
      h(
        alternate ? 'a' : 'button',
        {
          class: 'language',
          lang: t('en', 'zh-Hans'),
          ...(alternate
            ? { href: alternate, hreflang: t('en', 'zh-Hans') }
            : { type: 'button', click: toggleLanguage }),
          'aria-label': t('Switch to English', '切换到中文'),
        },
        icon('globe'),
        t('EN', '中文'),
      ),
      root.dataset.help === '1' &&
        link(
          homePath + 'help/',
          'shop-help',
          icon('help'),
          h('span', {}, locale === 'zh-CN' && h('span', { class: 'help-prefix' }, '店铺'), t('帮助', 'Help')),
        ),
      shop && basketLink(isBasket),
      link('/orders', 'orders-btn' + (isPrivate ? ' current' : ''), icon('orders'), t('本机订单', 'Orders')),
    ),
  )
  const main = h('main', { 'data-nosnippet': isPrivate || isBasket }, view)
  const footer = h(
    'footer',
    {},
    path === homePath && shop?.support ? contact(shop.support) : null,
    box(
      'row footer-line',
      h('span', {}, t('由 Stapleport 提供支付支持', 'Payments by Stapleport')),
      link(homePath, '', t('店铺首页', 'Storefront'), icon('arrow')),
    ),
  )
  showReferral(footer)
  root.replaceChildren(header, main, footer)
}

async function boot() {
  let data
  try {
    data = await getShop(path)
    applyTheme(data.shop?.theme)
  } catch (error) {
    if (!isPrivate) {
      mount(null, empty('alert', t('暂时无法打开店铺', 'Store unavailable'), message(error), retry()))
      return
    }
    data = { shop: null, products: [] }
  }
  const demo = root.dataset.demo === '1'
  const shop = demo && data.shop
    ? { ...data.shop, name: t('CloudShop · 部署演示', 'CloudShop · Demo') }
    : data.shop
  if (demo && shop && path === homePath) document.title = shop.name
  const products = data.products.filter((item) => validId(item?.id))
  let view
  if (path === '/orders') view = orderList(shop, products)
  else if (single) view = orderPage(single[1], shop)
  else if (!shop) view = unopened()
  else if (isBasket) view = (await import('./basket.js')).basketPage({ shop, products })
  else if (route?.id) view = productPage({ shop, products }, route.id)
  else if (demo) view = (await import('./sample.js')).sample(shop)
  else view = catalog({ shop, products, guides, quick: root.dataset.quick === '1' })
  if (route?.id && guides) view.append(guides)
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
