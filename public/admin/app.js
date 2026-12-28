import { api, onUnauthorized } from './api.js'
import { message, modeNames, setRetailMinimum } from './values.js'
import {
  banner,
  brand,
  button,
  decision,
  div,
  el,
  errorPage,
  hint,
  icon,
  label,
  link,
  perform,
  skeleton,
  stack,
  storefront,
  titleBar,
  toast,
} from './ui.js'
import { loginPage, setupPage, setupSource, settingsPage, telegramReturn } from './shop.js'
import { paymentModePage } from './onboarding.js'
import { quickLogin } from './quick.js'
import { overview } from './overview.js'
import { productsPage, couponsPage } from './products.js'
import { ordersPage } from './orders.js'

const app = document.querySelector('#app')
const feedback = el('div', { id: 'feedback', role: 'status', 'aria-live': 'polite' })
app.after(feedback)
const pages = new Map([
  ['overview', ['经营概览', 'grid', overview]],
  ['products', ['商品库存', 'box', productsPage]],
  ['inventory', ['卡密批次', 'key', async (...args) => (await import('./inventory.js')).inventory(...args)]],
  ['orders', ['订单工单', 'receipt', ordersPage]],
  ['reports', ['经营报表', 'chart', async (...args) => (await import('./reports.js')).reports(...args)]],
  ['sweep', ['资金归集', 'wallet', async (ctx) => (await import('./sweep.js')).sweepPage(ctx)]],
  [
    'suppliers',
    ['供应商', 'supplier', async (...args) => (await import('./suppliers.js')).suppliersPage(...args)],
  ],
  ['dealers', ['分销授权', 'dealers', async (...args) => (await import('./dealers.js')).dealersPage(...args)]],
  ['coupons', ['优惠券', 'coupon', couponsPage]],
  ['articles', ['内容管理', 'article', async (...args) => (await import('./articles.js')).articlesPage(...args)]],
  ['discovery', ['搜索展示', 'search', async (ctx, section) => {
    if (section === 'redirects') return (await import('./redirects.js')).redirectsPage(ctx)
    if (section === 'english') return (await import('./english.js')).englishPage(ctx)
    if (section === 'categories') return (await import('./categories.js')).categoriesPage(ctx)
    return (await import('./discovery.js')).discoveryPage(ctx)
  }]],
  ['media', ['图片管理', 'image', async (ctx) => (await import('./media.js')).media(ctx)]],
  ['team', ['员工权限', 'team', async (ctx, section) => section === 'changes'
    ? (await import('./changes.js')).changesPage(ctx)
    : (await import('./team.js')).teamPage(ctx)]],
  ['settings', ['店铺设置', 'settings', settingsPage]],
])
let dashboard
let stale = false
let version = 0
let renderedHash = ''
let returnHash = ''
let closeTelegram
let quick = app.dataset.quick === '1'
const demo = app.dataset.demo === '1'
let closeQuick
let unsaved = false

function warnBeforeUnload(event) {
  event.preventDefault()
  event.returnValue = true
}

function setUnsaved(value) {
  if (value === unsaved) return
  unsaved = value
  if (value) {
    window.addEventListener('beforeunload', warnBeforeUnload)
    app.addEventListener('click', followLink)
  } else {
    window.removeEventListener('beforeunload', warnBeforeUnload)
    app.removeEventListener('click', followLink)
  }
}

function discardChanges() {
  if (document.querySelector('dialog[open]')) return false
  return decision('放弃未保存的修改？', '离开后将丢失这次修改。', '放弃修改')
}

async function followLink(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const anchor = event.target.closest('a[href^="#"]')
  if (!anchor || anchor.target || anchor.hash === renderedHash) return
  event.preventDefault()
  if (app.querySelector('[aria-busy=true]')) return toast('请等待当前操作完成。', 'warn')
  if (await discardChanges()) {
    setUnsaved(false)
    location.hash = anchor.hash
  }
}

function footer() {
  const mode = modeNames.get(dashboard.shop.paymentMode) ?? 'Stapleport Collect'
  const payment = dashboard.paymentMarkets?.version > 0 ? mode : mode + '  /  BSC USDT'
  return el('footer', {}, hint('CloudShop · 商家后台'), hint(payment))
}

function topbar(setup = false) {
  const logoutButton = button('退出', 'logout', logout, 'compact quiet')
  const refresh = button('刷新', 'refresh', () => perform(refresh, async () => {
    if (!unsaved || await discardChanges()) return render(true)
  }), 'compact quiet')
  return el(
    'header',
    { class: 'topbar' },
    div(
      'top-inner',
      brand(),
      div('top-tools', setup ? null : [storefront('查看店铺', '/', 'button compact'), refresh], logoutButton),
    ),
  )
}

function navigation(current) {
  const nav = el('nav', { class: 'menu', 'aria-label': '商家后台栏目' })
  for (const [slug, [text, symbol]] of pages) {
    const target = link(text, '#' + slug, symbol, 'nav-item')
    if (slug === current) target.setAttribute('aria-current', 'page')
    if (slug === 'orders' && dashboard.stats.openTickets > 0)
      target.append(el('span', { class: 'dot', 'aria-label': '有待回复工单' }))
    nav.append(target)
  }
  const { shop } = dashboard
  return div(
    'sidebar',
    div('shop-name', icon('shop'), div('tight', label(shop.name), hint(shop.open ? '营业中' : '已暂停'))),
    nav,
  )
}

function clearPrivate() {
  version++
  setUnsaved(false)
  closeQuick?.()
  closeQuick = undefined
  closeTelegram?.()
  closeTelegram = undefined
  returnHash = ''
  stale = false
  dashboard = undefined
  document.querySelectorAll('dialog[open]').forEach((node) => node.close('cancel'))
  feedback.replaceChildren()
  app.replaceChildren()
}

function login() {
  const expired = !!dashboard
  clearPrivate()
  document.title = '商家登录 · CloudShop'
  const manual = () => {
    quick = false
    app.replaceChildren(loginPage({ sync: () => render(true) }, expired))
  }
  if (!quick) return manual()
  const sync = (next) => {
    closeQuick?.()
    closeQuick = undefined
    const wizard = !demo && (setupSource(location.hash) || location.hash === '#telegram')
    if (next === 'overview' && !wizard) history.replaceState(null, '', '#overview')
    return render(true)
  }
  closeQuick = quickLogin(app, { sync, manual, demo }, expired)
}

function logout(event) {
  return perform(event.currentTarget, async () => {
    if (unsaved && !(await discardChanges())) return
    await api('/logout', {})
    clearPrivate()
    history.replaceState(null, '', location.pathname)
    login()
  })
}

function go(path) {
  if (location.hash === '#' + path) return render(false)
  location.hash = path
}

async function render(refresh, notice, receipt) {
  const ticket = ++version
  setUnsaved(false)
  closeTelegram?.()
  closeTelegram = undefined
  feedback.replaceChildren()
  const telegram = location.hash === '#telegram'
  if (telegram && renderedHash !== location.hash) returnHash = telegramReturn(renderedHash, !!dashboard?.shop)
  renderedHash = location.hash
  const fresh = () => ticket === version
  const context = {
    logout,
    go,
    quick,
    demo,
    receipt,
    markChanged(value) {
      if (fresh()) setUnsaved(value)
    },
    invalidate() {
      if (fresh()) stale = true
    },
    sync(next, success, info) {
      if (!fresh()) return
      if (next) history.replaceState(null, '', '#' + next)
      return render(true, success, !context.data.shop && next ? { ...info, opened: true } : info)
    },
  }
  if (!dashboard || refresh || stale) {
    app.replaceChildren(el('main', { class: 'preload' }, skeleton()))
    try {
      const result = await api('/dashboard')
      if (!fresh()) return
      setRetailMinimum(result.retailMinimum)
      dashboard = result
      stale = false
    } catch (error) {
      if (fresh())
        app.replaceChildren(
          el(
            'main',
            { class: 'preload' },
            errorPage(error, () => render(true, notice, receipt)),
          ),
        )
      return
    }
  }
  context.data = dashboard
  window.scrollTo(0, 0)
  if (dashboard.shop?.paymentMode === null) {
    document.title = '选择收款方案 · CloudShop'
    app.replaceChildren(topbar(true), paymentModePage(context))
    return
  }
  const source = dashboard.shop && !demo && setupSource(renderedHash)
  if (source) {
    renderedHash = source === 'stock' ? '#products/new' : '#suppliers'
    history.replaceState(null, '', renderedHash)
  }
  const [path, query] = renderedHash.slice(1).split('?')
  const [slug, id, action] = path.split('/')
  const current = telegram ? 'settings' : pages.has(slug) ? slug : 'overview'
  const [title, , page] = pages.get(current)
  context.params = new URLSearchParams(query)
  if (!dashboard.shop && !telegram) {
    document.title = '开设商店 · CloudShop'
    app.replaceChildren(topbar(true), setupPage(context, renderedHash))
    return
  }
  document.title = (telegram ? 'Telegram 机器人' : title) + ' · CloudShop'
  const main = el('main', { id: 'main', tabindex: -1, class: dashboard.shop ? null : 'setup-page' }, skeleton())
  if (dashboard.shop) {
    const warning = demo && div('demo-alert', banner(message({ code: 'demo_only' })))
    app.replaceChildren(topbar(), div('workspace', navigation(current), div('content', warning, main, footer())))
  } else app.replaceChildren(topbar(true), main)
  if (notice) toast(notice)
  if (telegram) {
    const back = link(
      dashboard.shop ? '返回店铺设置' : '返回开店',
      telegramReturn(returnHash, !!dashboard.shop),
      'back',
    )
    if (demo) {
      main.replaceChildren(titleBar('Telegram 机器人', '演示店不连接机器人，无需填写 Bot Token。', back))
      return
    }
    try {
      const { telegramPage } = await import('./telegram.js')
      if (fresh()) closeTelegram = telegramPage(main, back, quick && !dashboard.products?.length && dashboard.shop)
    } catch (error) {
      if (fresh()) main.replaceChildren(stack(back, errorPage(error, () => render(true))))
    }
    return
  }
  try {
    const view = await page(context, id, action)
    if (!fresh()) return
    if (demo) {
      for (const group of view.querySelectorAll('fieldset')) {
        if (!['order-search', 'ledger-search', 'report-search'].includes(group.form?.id)) group.disabled = true
      }
      for (const file of view.querySelectorAll('[type=file]')) file.disabled = true
    }
    if (receipt?.opened) {
      const check = link('开店自检', '#settings/checks', 'checkRing')
      main.replaceChildren(stack(div('spread', hint('分享商品前，请检查收款与定时任务。'), check), view))
    } else main.replaceChildren(view)
  } catch (error) {
    if (!fresh()) return
    main.replaceChildren(
      errorPage(error, () => render(true)),
      link('回到概览', '#overview', 'back'),
    )
  }
}

onUnauthorized(login)
window.addEventListener('hashchange', async () => {
  if (!dashboard || renderedHash === location.hash) return
  if (app.querySelector('[aria-busy=true]')) {
    history.replaceState(null, '', location.pathname + renderedHash)
    toast('请等待当前操作完成。', 'warn')
    return
  }
  if (unsaved && !(await discardChanges())) {
    history.pushState(null, '', location.pathname + location.search + renderedHash)
    return
  }
  render(false)
})
window.addEventListener('pagehide', clearPrivate)
window.addEventListener('pageshow', (event) => {
  if (event.persisted) render(true)
})
render(true)
