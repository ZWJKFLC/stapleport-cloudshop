import { validBasketId } from './model.js'

const key = 'cloudshop:language'

export function catalogRoute(path) {
  if (typeof path !== 'string') return null
  const match = /^(\/en)?\/(?:p\/([a-z0-9_]{1,64}))?$/.exec(path)
  if (!match) return null
  const english = !!match[1]
  const id = match[2]
  const canonical = !id || validBasketId(id)
  if (english && !canonical) return null
  return { english, id, canonical }
}

function savedLanguage() {
  try {
    if ((globalThis.history?.state?.locale ?? localStorage.getItem(key)) === 'en') return 'en'
  } catch {}
  return 'zh-CN'
}

function rememberLanguage(value) {
  try {
    localStorage.setItem(key, value)
  } catch {}
}

export let locale = savedLanguage()
export let homePath = '/'
export const productPath = (id) => homePath + 'p/' + id
export const t = (zh, en) => (locale === 'en' ? en : zh)

export function selectLanguage(route, bilingual) {
  homePath = route?.english ? '/en/' : '/'
  const translated = route?.canonical && bilingual
  if (!translated && !route?.english) {
    locale = savedLanguage()
    return
  }
  locale = route.english ? 'en' : 'zh-CN'
  rememberLanguage(locale)
  if (translated) return (route.english ? '/' : '/en/') + (route.id ? 'p/' + route.id : '')
}

export function switchLanguage() {
  locale = t('en', 'zh-CN')
  rememberLanguage(locale)
  history.replaceState({ ...history.state, locale }, '')
}

export function toggleLanguage() {
  switchLanguage()
  location.reload()
}

export const dateText = (time, precise = false) =>
  new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: precise ? '2-digit' : undefined,
    hourCycle: 'h23',
  }).format(time)

export function h(tag, attrs, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === false || value === null) continue
    if (typeof value === 'function') node.addEventListener(name, value)
    else node.setAttribute(name, value === true ? '' : value)
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false))
  return node
}

const paths = {
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 4.5 2.6c-1 .55-1.5 1.15-1.5 2.4m0 3v.1',
  orders: 'M5 3h14v18l-3-2-4 2-4-2-3 2zM9 8h6M9 12h4',
  bag: 'M5 8h14l1 13H4L5 8ZM8 9V7a4 4 0 0 1 8 0v2',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5.5 5-5.5 15 0 20 5.5-5 5.5-15 0-20Z',
  announce: 'M4 9h5l10-5v16L9 15H4a2 2 0 0 1-2-2v-2q0-2 2-2ZM9 9v6M5 15l2 5h3l-2-5M22 10v4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  external: 'M5 19 19 5M6 5h13v13',
  copy: 'M9 9h12v12H9zM15 6V3H3v12h3',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  play: 'M6 4v16l13-8Z',
  check: 'M4 12.5 10 18 20 6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
  alert:
    'm10.4 4.1-8.2 14A1.95 1.95 0 0 0 4 21h16a1.95 1.95 0 0 0 1.8-2.9l-8.2-14a1.85 1.85 0 0 0-3.2 0ZM12 9v5m0 3v.2',
  safe: 'M12 2 3 6v6q.5 7 9 10 8.5-3 9-10V6ZM8 12l3 3 5-6',
  inbox: 'M6 4h12l4 10v6H2v-6ZM2 14h6l1 2h6l1-2h6',
  ticket: 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4ZM15 6v1m0 4v2m0 4v1',
  refresh: 'M20.5 7A9.5 9.5 0 1 0 21 16m0-13v5h-5',
  plus: 'M4 12h16M12 4v16',
  minus: 'M4 12h16',
  eye: 'M1.5 12q10.5-16 21 0-10.5 16-21 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  code: 'M14 3 10 21M17 7l5 5-5 5M7 7l-5 5 5 5',
  message: 'M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-9l-6 4v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 9h10M7 13h6',
  stack: 'm12 2 10 5-10 5L2 7Zm-10 10 10 5 10-5M2 17l10 5 10-5',
}

const ns = 'http://www.w3.org/2000/svg'
export function icon(name) {
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'ico')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}

export function brand() {
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 34 34')
  svg.setAttribute('class', 'brand-mark')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of [
    'M2 9 17 1l15 8-8 4-7-4-8 4Z',
    'M2 12l15 8 15-8v7l-15 8L2 19Z',
    'm2 22 15 8 15-8v3L17 33 2 25Z',
  ]) {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

export const box = (cls, ...children) => h('div', { class: cls }, ...children)
export const link = (href, cls, ...children) => h('a', { href, class: cls }, ...children)
export const note = (text) => h('p', { class: 'muted note' }, text)
export const textBlock = (tag, cls, text) => h(tag, { class: cls, dir: 'auto' }, text)
export const price = (value, symbol = 'USDT') =>
  h('span', { class: 'price', translate: 'no' }, h('strong', {}, value), h('small', {}, symbol))
export const back = (href, title) => link(href, 'back', icon('back'), title)
export const skeleton = () =>
  h('div', { class: 'skeleton', 'aria-busy': 'true' }, box('sk'), box('sk'), box('sk'))
export const warning = (text) =>
  h('div', { class: 'warning', role: 'alert' }, icon('alert'), h('p', {}, text))
export const retry = () =>
  h(
    'button',
    { type: 'button', class: 'btn', click: () => location.reload() },
    icon('refresh'),
    t('重新载入', 'Reload'),
  )
export const empty = (glyph, title, description, action) =>
  box('empty', box('empty-icon', icon(glyph)), h('h2', {}, title), description && note(description), action)

export function copyButton(value, label, testId, allowed = () => true) {
  const button = h(
    'button',
    {
      type: 'button',
      class: 'copy',
      'data-testid': testId,
      'aria-label': label,
      title: label,
      'aria-live': 'polite',
    },
    icon('copy'),
    h('span', {}, label),
  )
  button.addEventListener('click', async () => {
    if (!allowed()) return
    button.disabled = true
    try {
      await navigator.clipboard.writeText(value)
      button.replaceChildren(icon('check'), t('已复制', 'Copied'))
    } catch {
      button.replaceChildren(t('请手动复制', 'Copy manually'))
    }
    setTimeout(() => {
      button.disabled = false
      button.replaceChildren(icon('copy'), h('span', {}, label))
    }, 2200)
  })
  return button
}

export function contact(support) {
  return support
    ? box(
        'contact',
        icon('message'),
        box('', h('strong', {}, t('商家售后', 'Merchant support')), textBlock('p', 'multiline', support)),
      )
    : null
}

export function digitalNotice(method) {
  switch (method) {
    case 'file':
      return t(
        '付款核实后，请在本机订单下载文件。取货期限为下单后 7 天。',
        'Once payment is verified, download the file from Orders within 7 days of placing your order.',
      )
    case 'content':
      return t(
        '付款核实后，请在本机订单查看正文并保存随附文件（如有）。取货期限为下单后 7 天。',
        'Once payment is verified, open Orders to read the content and save any attachment within 7 days of ordering.',
      )
    case 'api':
      return t(
        '付款核实后，店铺将自动提交开通请求。请在下单后 7 天内到本机订单查看并保存结果。',
        'Once payment is verified, the store requests activation automatically. Check Orders and save the result within 7 days of ordering.',
      )
  }
}

export function receiptNotice(manual = false) {
  return box(
    'receipt-note',
    icon('safe'),
    box(
      '',
      h(
        'strong',
        {},
        manual
          ? t('下单后 7 天内可在原浏览器查看交付内容', 'Check delivery here for 7 days from order creation')
          : t('下单后 7 天内可在原浏览器取码', 'Retrieve codes here for 7 days from order creation'),
      ),
      note(
        t(
          '请勿使用无痕模式或清除网站数据。付款前请保存商家售后方式。',
          'Avoid private browsing and clearing site data. Save the support contact before paying.',
        ),
      ),
    ),
  )
}

export function message(error) {
  const text = {
    missing: t(
      '本机没有可用的查单凭证。请使用原浏览器或导入已备份的加密凭证。若凭证已丢失或过期，请凭订单号和付款记录联系商家。',
      'No valid order receipt on this device. Use the original browser or import your encrypted receipt. If it is lost or expired, contact the merchant with your order ID and payment record.',
    ),
    storage: t(
      '浏览器无法保存查单凭证。请允许本站存储数据，再到本机订单核对。',
      'Unable to save your order receipt. Allow site storage, then check Orders on this browser.',
    ),
    out_of_stock: t('商品已售罄，请刷新查看库存。', 'Sold out. Refresh to check availability.'),
    price_changed: t(
      '商品已调价。请刷新并核对新价格。',
      'The price changed. Refresh and review the new price.',
    ),
    shop_paused: t('商家已暂停接单。', 'This shop has paused sales.'),
    invalid_coupon: t(
      '优惠码无效或不适用于本单，请核对。',
      'Check the coupon. It cannot be used for this order.',
    ),
    bad_request: t('请检查输入内容，再试一次。', 'Check the entered details and try again.'),
    supplier_unavailable: t(
      '暂时无法确认供货，请稍后核对订单。',
      'Supply is temporarily unavailable. Check your order later.',
    ),
    rate_limited: t('请求较频繁，请稍后再试。', 'Too many requests. Please try again later.'),
    conflict: t('状态已变化，请先核对原订单。', 'The status changed. Check the original order first.'),
    market_required: t(
      '本店需要选择支付网络和币种。请刷新后选择。',
      'This store requires a payment network and token. Reload to make your choice.',
    ),
    invalid_market: t(
      '支付网络或币种无效。请刷新后重新选择。',
      'Invalid payment network or token. Reload and choose again.',
    ),
    market_unavailable: t(
      '店铺暂不支持此支付网络或币种。请刷新后重新选择。',
      'This payment network or token is unavailable. Reload and choose again.',
    ),
    market_changed: t(
      '支付网络或币种已变更。请刷新并重新核对付款信息。',
      'The payment network or token changed. Reload and check the payment details again.',
    ),
    payment_unavailable: t(
      '目前无法确认收款状态。请稍后查看订单，避免重复转账。',
      'Payment status unavailable. Check back later and do not pay again.',
    ),
    telegram_blocked: t(
      'Telegram 内仅可查看。此店仅支持在独立网页下单和付款。',
      'View only in Telegram. Orders and payments are available on the standalone website.',
    ),
    not_found: t('暂未找到对应记录。', 'No matching record was found.'),
    translation: t(
      '无法核对英文商品信息，请重新载入页面。',
      'We couldn’t verify the English listing. Reload this page to try again.',
    ),
    mismatch: t(
      '订单信息不匹配。请暂停操作，联系商家核实。',
      'The order details do not match. Stop and contact the merchant.',
    ),
  }
  return Object.hasOwn(text, error?.code)
    ? text[error.code]
    : t('暂时无法获取结果，请稍后重试。', 'No response yet. Please try again later.')
}
