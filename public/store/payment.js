import { h, t, box, note, icon, message, price, dateText, copyButton, textBlock, warning, digitalNotice } from './ui.js'
import { now } from './api.js'
import { BASKET, digital, paymentView, remainingTime, inTelegram, subtotal } from './model.js'
import { orderMarket, tokenName } from './markets.js'
import { contractCode, denomination, marketLabel, networkLabel } from './market-picker.js'

const labels = {
  creating: ['正在创建收款单', 'Preparing payment'],
  pending: ['等待付款', 'Awaiting payment'],
  partial: ['部分到账', 'Partial payment'],
  confirming: ['等待链上最终确认', 'Awaiting on-chain finality'],
  paid: ['已收款，等待发货', 'Paid, awaiting delivery'],
  procuring: ['正在备货', 'Preparing delivery'],
  delivered: ['已发货', 'Delivered'],
  expired: ['付款时间已过', 'Payment window closed'],
  review: ['等待人工核实', 'Under review'],
}
export function stateLabel(state, order) {
  if (state === 'paid' && order?.fulfillment === 'api') {
    if (order.apiStatus === 'attention') return t('已收款，请联系店主', 'Paid, contact the merchant')
    if (order.apiStatus === 'retrying') return t('已收款，正在重试开通', 'Paid, retrying activation')
    return t('已收款，正在开通', 'Paid, activation in progress')
  }
  if (state === 'delivered') {
    if (order?.fulfillment === 'file') return t('文件可下载', 'File ready')
    if (order?.fulfillment === 'content') return t('内容已解锁', 'Content unlocked')
    if (order?.fulfillment === 'api') return t('开通结果已送达', 'Activation result ready')
  }
  return t(...labels[state])
}

function stateHelp(order, view) {
  if (view.overdue || order.state === 'expired')
    return t(
      '付款时间已过，请勿再转账。已转账可凭订单号及付款记录联系售后核实。',
      'The payment window has closed. Do not send funds. If you paid, contact support with your order ID and payment record.',
    )
  switch (order.state) {
    case 'creating':
      return t(
        '正在准备收款地址。请等待本单更新，暂勿另下单。',
        'The payment address is being prepared. Wait for this order to update.',
      )
    case 'partial':
      return t(
        '请勿重复全额转账。请先核对网络、手续费和实际到账，提交工单确认差额如何处理。',
        'Do not pay the full amount again. Check the network, fees and received amount. Ask support how to resolve the difference.',
      )
    case 'confirming':
      if (digital(order.fulfillment))
        return t('请勿重复付款。', 'Do not pay again. ') + digitalNotice(order.fulfillment)
      if (order.fulfillment === 'manual')
        return t(
          '请勿重复付款。链上最终确认后，商家即可按购买要求交付，无需等待归集。',
          'Do not pay again. The seller can deliver after on-chain finality without waiting for a sweep.',
        )
      return t(
        '请勿重复付款。不同网络的最终确认时间不同。截止前准确到账的款项，在链上最终确认后即发货或启动采购，无需等待归集。',
        'Do not pay again. Confirmation times vary by network. If the exact amount arrived by the deadline, delivery or procurement starts at finality without waiting for a sweep.',
      )
    case 'paid':
    case 'procuring':
      if (order.fulfillment === 'api') {
        if (order.apiStatus === 'attention') return t(
          '开通结果需要店主核实。请通过下方工单联系店主，勿重复下单或付款。',
          'The merchant needs to check your activation. Open a support ticket below. Do not reorder or pay again.',
        )
        if (order.apiStatus === 'retrying') return t(
          '本次开通暂未完成，店铺会自动重试。请稍后查看原订单，勿重复付款。',
          'Activation is taking longer than expected. The store will retry automatically. Check this order later and do not pay again.',
        )
        return t(
          '店铺正在处理开通请求。请在此查看结果，勿重复付款。',
          'Your activation request is being processed. Check here for the result and do not pay again.',
        )
      }
      if (digital(order.fulfillment)) return t(
        '款项已核实。请稍后在本单取货，勿重复付款。',
        'Payment verified. Check this order shortly for delivery. Do not pay again.',
      )
      if (order.fulfillment === 'manual')
        return t('款项已核实，请勿重复付款。', 'Payment verified. Do not pay again.')
      return t(
        '款项已核实。发货后可在本页取码，请勿重复付款。',
        'Payment verified. Your codes will appear here after delivery. Do not pay again.',
      )
    case 'review':
      return t(
        '请暂停付款，保留订单号和付款记录，提交工单联系商家核实。',
        'Do not send more funds. Keep your order ID and payment record and open a support ticket.',
      )
    case 'delivered':
      if (digital(order.fulfillment)) return t(
        '请在下单后 7 天内保存所购内容。取货截止时间为 ',
        'Save your purchase within 7 days of ordering. Access ends ',
      ) + dateText(order.accessUntil, true)
      if (order.fulfillment === 'manual')
        return t('商家已交付，请及时保存交付内容。', 'The seller has fulfilled your order. Save the delivery details securely.')
      return t(
        '请及时妥善保存卡密。再次取码仍为本次交付的内容。',
        'Save your codes securely. Reopening the order returns the same codes.',
      )
    default:
      return t(
        '请暂停付款，等待订单状态更新。已转账请勿重复支付。',
        'Wait for the status to update. Do not send funds again.',
      )
  }
}

export const paymentAssets = { qr: () => import('/assets/qr.mjs') }

async function showQR(container, order, allowed) {
  try {
    const { default: qr } = await paymentAssets.qr()
    if (!allowed() || !container.isConnected) return
    const image = qr(0, 'M')
    image.addData(order.address)
    image.make()
    const src = image.createDataURL(6, 24)
    container.replaceChildren(
      h('img', {
        class: 'qr',
        'data-testid': 'order-qr',
        src,
        alt: t('此订单的收款地址二维码', 'QR code for this payment address'),
      }),
    )
  } catch {
    container.replaceChildren(
      note(t('二维码暂不可用，请核对文字地址。', 'QR unavailable. Check the address in text.')),
    )
  }
}

function canShowPayment(order) {
  return !document.hidden && !inTelegram() && paymentView(order, now()).canPay
}

function transfer(order, market) {
  const qr = box('qr-frame', box('sk'))
  const allowed = () => qr.isConnected && canShowPayment(order)
  showQR(qr, order, allowed)
  return box(
    'transfer',
    box(
      'row',
      h('strong', {}, t('本单应付', 'Total due')),
      box(
        'deadline',
        icon('clock'),
        h('span', { 'data-testid': 'countdown' }, remainingTime(order.expiresAt - now())),
      ),
    ),
    box(
      'due',
      price(order.amount, tokenName(market)),
      copyButton(order.amount, t('复制金额', 'Copy amount'), 'copy-amount', allowed),
    ),
    box(
      'scan',
      qr,
      box(
        'stack',
        box('network', icon('stack'), h('strong', { translate: 'no' }, marketLabel(market))),
        h('p', { class: 'market-caution' }, t(
          '仅用本单指定的网络和币种。选错网络或代币可能造成资金损失。',
          'Use only this network and token. Sending on another network or using the wrong token may result in lost funds.',
        )),
        note(
          t(
            '二维码只含本单地址，金额需自行填写。请核对到账金额与应付金额一致。',
            'The QR contains only the address. Enter the amount manually and check the recipient receives the exact total.',
          ),
        ),
      ),
    ),
    box(
      'market-check',
      h('span', {}, t(
        '代币合约仅供核对，请勿向合约转账。',
        'Check the token contract below. Do not send funds to this contract.',
      )),
      contractCode(market),
    ),
    box(
      'address',
      box(
        'row',
        h('strong', {}, t('本单收款地址', 'Address for this order')),
        copyButton(order.address, t('复制地址', 'Copy address'), 'copy-address', allowed),
      ),
      h('code', { 'data-testid': 'order-address', translate: 'no', dir: 'ltr' }, order.address),
    ),
    note(
      digital(order.fulfillment)
        ? t(
            '请按时足额付款，勿复用地址或重复付款。链上最终确认后即可处理本单。',
            'Pay the exact amount on time. Never reuse an address or pay twice. Processing starts at on-chain finality.',
          )
        : order.fulfillment === 'manual'
          ? t(
              '请按时足额付款。链上最终确认后，商家即可处理，无需等待归集。请勿复用地址或重复付款。',
              'Pay the exact amount on time. The seller can proceed at finality without waiting for a sweep. Never reuse an address or pay twice.',
            )
          : t(
              '请按时足额付款。链上最终确认后即发货或启动采购，无需等待归集。请勿复用地址或重复付款。',
              'Pay the exact amount on time. Delivery or procurement starts at finality without waiting for a sweep. Never reuse an address or pay twice.',
            ),
    ),
  )
}

const foldedHere = new Set()

function paymentDetails(order, market) {
  const key = 'cloudshop:payment-hidden:' + order.id + ':' + market.id
  let folded = foldedHere.has(key)
  try {
    folded ||= sessionStorage.getItem(key) === '1'
  } catch {}
  const content = box('stack')
  const toggle = h('button', { type: 'button', class: 'btn', 'data-testid': 'payment-toggle' })
  function render() {
    toggle.setAttribute('aria-expanded', String(!folded))
    toggle.textContent = folded
      ? t('确认未转账，重新查看付款信息', 'I haven’t sent funds. Show payment details')
      : t('我已转账，收起付款信息', 'I’ve sent funds. Hide payment details')
    if (!folded) return content.replaceChildren(transfer(order, market))
    content.replaceChildren(
      box('network', icon('stack'), marketLabel(market)),
      h('p', { class: 'description', role: 'status' }, t(
        '付款信息已在此标签页收起。尚未核实到账，页面可见时会继续自动核验。请勿重复转账。',
        'Payment details are hidden in this tab. Payment has not been verified. Checks continue while this page is visible. Do not pay again.',
      )),
    )
  }
  toggle.addEventListener('click', () => {
    if (!toggle.isConnected || !canShowPayment(order)) return
    folded = !folded
    if (folded) foldedHere.add(key)
    else foldedHere.delete(key)
    try {
      if (folded) sessionStorage.setItem(key, '1')
      else sessionStorage.removeItem(key)
    } catch {}
    render()
  })
  render()
  return box('stack', content, toggle, digital(order.fulfillment) && note(digitalNotice(order.fulfillment)))
}

function delivered(order, codes, description) {
  if (!Array.isArray(codes) || !codes.length || codes.some((code) => typeof code !== 'string' || !code.trim()))
    return warning(
      t('卡密暂时无法显示，请刷新或联系商家。', 'Codes unavailable. Refresh or contact support.'),
    )
  const values = h('div', { class: 'codes stack', 'data-nosnippet': true })
  const button = h(
    'button',
    {
      type: 'button',
      class: 'btn primary',
      'data-testid': 'web-code-reveal',
      'aria-expanded': 'false',
      'aria-describedby': description,
    },
    icon('eye'),
    t('查看卡密', 'Reveal codes'),
  )
  const allowed = () => button.isConnected && now() < order.accessUntil && !document.hidden
  button.addEventListener('click', () => {
    if (!allowed()) return
    const show = !values.childElementCount
    button.setAttribute('aria-expanded', String(show))
    button.replaceChildren(icon('eye'), show ? t('隐藏卡密', 'Hide codes') : t('查看卡密', 'Reveal codes'))
    if (!show) return values.replaceChildren()
    values.replaceChildren(
      ...codes.map((code, index) =>
        box(
          'address',
          box(
            'row',
            h('strong', {}, t(`卡密 ${index + 1}`, `Code ${index + 1}`)),
            copyButton(code, t('复制卡密', 'Copy code'), 'web-code-copy', allowed),
          ),
          h(
            'code',
            { translate: 'no', 'data-nosnippet': true, 'data-testid': 'web-code-value', dir: 'ltr' },
            code,
          ),
        ),
      ),
    )
  })
  return box('stack', button, values)
}

export function instructions(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  return h(
    'section',
    { class: 'receipt-instructions', 'data-testid': 'order-instructions', 'data-nosnippet': true },
    h('h3', {}, t('使用说明', 'Instructions')),
    textBlock('p', 'multiline', value),
  )
}

function itemTitle(item, id) {
  return h(
    'h3',
    { class: 'receipt-item-title', id },
    textBlock('span', '', item.name),
    item.variant && textBlock('span', 'note', item.variant),
    h('span', { class: 'count' }, '× ' + item.quantity),
  )
}

function basketDelivery(order) {
  return order.items.map((item, index) => {
    const id = 'basket-delivery-' + index
    return h(
      'section',
      { class: 'receipt-delivery', 'data-testid': 'basket-delivery', 'data-nosnippet': true, 'aria-labelledby': id },
      itemTitle(item, id),
      delivered(order, item.codes, id),
      instructions(item.instructions),
    )
  })
}

export function paymentSection(order, view, offline) {
  const market = orderMarket(order)
  if (!market) return warning(message({ code: 'mismatch' }))
  const token = tokenName(market)
  const status = view.overdue ? 'expired' : order.state
  const blocked = inTelegram()
  const pay = view.canPay && !offline && !blocked
  const attention = status === 'paid' && order.fulfillment === 'api' && order.apiStatus === 'attention'
  const statusClass = attention || ['review', 'expired', 'partial'].includes(status) ? 'caution' : ''
  return box(
    'stack',
    h(
      'h1',
      { class: 'state ' + statusClass, 'data-testid': 'order-status', role: 'status' },
      box('state-icon', icon(status === 'delivered' ? 'check' : statusClass ? 'alert' : 'clock')),
      stateLabel(status, order),
    ),
    !pay && box('network', icon('stack'), marketLabel(market)),
    pay ? paymentDetails(order, market) : h('p', { class: 'description' }, stateHelp(order, view)),
    blocked && view.canPay && warning(message({ code: 'telegram_blocked' })),
    view.short &&
      warning(
        t(
          `已核实 ${order.received} ${token}，尚差 ${view.short} ${token}。`,
          `Verified ${order.received} ${token}. The shortfall is ${view.short} ${token}.`,
        ),
      ),
    view.excess &&
      warning(
        t(
          `多付 ${view.excess} ${token}。请联系商家核实差额。`,
          `Overpaid by ${view.excess} ${token}. Please contact support.`,
        ),
      ),
    status === 'delivered' && order.fulfillment !== 'manual' && !digital(order.fulfillment) &&
      (order.productId === BASKET ? basketDelivery(order) : delivered(order, view.codes)),
  )
}

function line(title, value) {
  return box('detail-line', h('dt', {}, title), h('dd', {}, value))
}

function basketLine(item) {
  const tiered = subtotal(item.price, item.quantity) !== subtotal(item.amount, 1)
  const label = tiered ? t('阶梯价小计 ', 'Volume subtotal ') : t('小计 ', 'Subtotal ')
  return h(
    'li',
    { 'data-testid': 'basket-line' },
    itemTitle(item),
    box(
      'row',
      h('span', { class: 'muted' }, t('原单价 ', 'List price each ') + item.price + ' USDT'),
      h('strong', {}, label + item.amount + ' USDT'),
    ),
  )
}

function basketSummary(items) {
  const count = items.reduce((sum, item) => sum + item.quantity, 0)
  return box(
    'stack',
    note(t(
      `合并订单 · ${items.length} 款，共 ${count} 件。各款小计为用券前金额。`,
      `Combined order · ${items.length} products, ${count} units. Subtotals are before coupons.`,
    )),
    h('ul', { class: 'receipt-items' }, items.map(basketLine)),
  )
}

export function orderSummary(order) {
  const market = orderMarket(order)
  if (!market) return warning(message({ code: 'mismatch' }))
  const token = tokenName(market)
  const volume = typeof order.tierDiscount === 'string' && order.tierDiscount !== '0'
  const coupon = typeof order.couponDiscount === 'string' && order.couponDiscount !== '0'
  const basket = order.productId === BASKET
  return box(
    'stack',
    h('h2', {}, t('订单明细', 'Order details')),
    basket ? basketSummary(order.items) : textBlock('h3', 'order-item', order.name),
    h(
      'dl',
      {},
      !basket && typeof order.variant === 'string' && order.variant.trim() &&
        line(t('选项', 'Option'), textBlock('span', '', order.variant)),
      basket
        ? line(t('商品原价合计', 'List price total'), order.price + ' USDT')
        : line(t('单价 × 数量', 'Unit × quantity'), `${order.price} USDT × ${order.quantity}`),
      volume && line(t('数量优惠', 'Volume savings'), '−' + order.tierDiscount + ' USDT'),
      coupon && line(t('优惠码减免', 'Coupon savings'), '−' + order.couponDiscount + ' USDT'),
      !volume && !coupon && line(t('优惠', 'Discount'), `${order.discount !== '0' ? '−' : ''}${order.discount} USDT`),
      line(t('应付', 'Total due'), price(order.amount, token)),
      line(t('已核实到账', 'Verified received'), order.received + ' ' + token),
      line(t('支付网络', 'Network'), networkLabel(market)),
      line(t('代币合约（仅供核对）', 'Token contract for verification'), contractCode(market)),
      line(t('下单时间', 'Created'), dateText(order.createdAt)),
      Number.isSafeInteger(order.expiresAt) && line(t('付款截止', 'Pay by'), dateText(order.expiresAt, true)),
      line(t('查单截止', 'Access until'), dateText(order.accessUntil, true)),
    ),
    denomination(market),
    box(
      'reference',
      box(
        'row',
        h('strong', {}, t('订单号', 'Order ID')),
        copyButton(order.id, t('复制订单号', 'Copy ID'), 'copy-id'),
      ),
      h('code', { translate: 'no' }, order.id),
    ),
    note(
      t(
        '时间为本地时间。下单后 7 天内可用原浏览器查单，换设备前请导出加密凭证。',
        'Local times. For 7 days, use this browser or import an encrypted receipt. Export it before switching devices.',
      ),
    ),
  )
}
