import { h, t, box, note, icon, message, price, dateText, copyButton, textBlock, warning } from './ui.js'
import { now } from './api.js'
import { BASKET, paymentView, remainingTime, inTelegram, subtotal } from './model.js'

const labels = {
  creating: t('正在创建收款单', 'Preparing payment'),
  pending: t('等待付款', 'Awaiting payment'),
  partial: t('部分到账', 'Partial payment'),
  confirming: t('等待链上最终确认', 'Awaiting on-chain finality'),
  paid: t('已收款，等待发货', 'Paid, awaiting delivery'),
  procuring: t('正在备货', 'Preparing delivery'),
  delivered: t('已发货', 'Delivered'),
  expired: t('付款时间已过', 'Payment window closed'),
  review: t('等待人工核实', 'Under review'),
}
export const stateLabel = (state) => labels[state]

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
      if (order.fulfillment === 'manual')
        return t('请勿重复付款。链上确认后，商家将按购买要求交付。', 'Do not pay again. The seller will fulfill your order after on-chain confirmation.')
      return t(
        '请勿重复付款。有效期内精确足额到账并获链上最终确认后，即发货或启动采购，无需等待归集。',
        'Do not pay again. Once the exact amount reaches on-chain finality within the payment window, delivery or procurement starts without waiting for funds to be swept.',
      )
    case 'paid':
    case 'procuring':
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

async function showQR(container, order, allowed) {
  try {
    const { default: qr } = await import('/assets/qr.mjs')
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

function transfer(order) {
  const allowed = () => !document.hidden && !inTelegram() && paymentView(order, now()).canPay
  const qr = box('qr-frame', box('sk'))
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
      price(order.amount),
      copyButton(order.amount, t('复制金额', 'Copy amount'), 'copy-amount', allowed),
    ),
    box(
      'scan',
      qr,
      box(
        'stack',
        box('network', icon('stack'), 'BSC · BEP-20'),
        h('p', {}, t('仅接收 BNB Smart Chain 上的 USDT。', 'Send only USDT on BNB Smart Chain.')),
        note(
          t(
            '二维码只含本单地址，金额需自行填写。请核对到账金额与应付金额一致。',
            'The QR contains only the address. Enter the amount manually and check the recipient receives the exact total.',
          ),
        ),
      ),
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
      t(
        '有效期内精确足额到账并获链上最终确认后，即发货或启动采购，无需等待归集。请勿复用地址或重复付款。',
        'Delivery or procurement starts as soon as the exact amount reaches on-chain finality within the payment window. No sweep is required first. Never reuse an address or pay twice.',
      ),
    ),
  )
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
  const status = view.overdue ? 'expired' : order.state
  const blocked = inTelegram()
  const pay = view.canPay && !offline && !blocked
  const statusClass = ['review', 'expired', 'partial'].includes(status) ? 'caution' : ''
  return box(
    'stack',
    h(
      'h1',
      { class: 'state ' + statusClass, 'data-testid': 'order-status', role: 'status' },
      box('state-icon', icon(status === 'delivered' ? 'check' : statusClass ? 'alert' : 'clock')),
      stateLabel(status),
    ),
    pay ? transfer(order) : h('p', { class: 'description' }, stateHelp(order, view)),
    blocked && view.canPay && warning(message({ code: 'telegram_blocked' })),
    view.short &&
      warning(
        t(
          `已核实 ${order.received} USDT，尚差 ${view.short} USDT。`,
          `Verified ${order.received} USDT. The shortfall is ${view.short} USDT.`,
        ),
      ),
    view.excess &&
      warning(
        t(
          `多付 ${view.excess} USDT。请联系商家核实差额。`,
          `Overpaid by ${view.excess} USDT. Please contact support.`,
        ),
      ),
    status === 'delivered' && order.fulfillment !== 'manual' &&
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
      line(t('应付', 'Total due'), price(order.amount)),
      line(t('已核实到账', 'Verified received'), order.received + ' USDT'),
      line(t('支付网络', 'Network'), 'BNB Smart Chain · BEP-20'),
      line(t('下单时间', 'Created'), dateText(order.createdAt)),
      Number.isSafeInteger(order.expiresAt) && line(t('付款截止', 'Pay by'), dateText(order.expiresAt, true)),
      line(t('查单截止', 'Access until'), dateText(order.accessUntil, true)),
    ),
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
