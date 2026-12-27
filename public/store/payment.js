import { h, t, box, note, icon, message, price, dateText, copyButton, textBlock, warning } from './ui.js'
import { now } from './api.js'
import { paymentView, remainingTime, inTelegram } from './model.js'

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
      return t(
        '请勿重复付款。有效期内精确足额到账并获链上最终确认后，即发货或启动采购，无需等待归集。',
        'Do not pay again. Once the exact amount reaches on-chain finality within the payment window, delivery or procurement starts without waiting for funds to be swept.',
      )
    case 'paid':
    case 'procuring':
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

function delivered(order, codes) {
  if (!codes.length)
    return warning(
      t('卡密暂时无法显示，请刷新或联系商家。', 'Codes unavailable. Refresh or contact support.'),
    )
  const values = h('div', { class: 'codes stack', 'data-nosnippet': true })
  const button = h(
    'button',
    { type: 'button', class: 'btn primary', 'data-testid': 'web-code-reveal', 'aria-expanded': 'false' },
    icon('eye'),
    t('查看卡密', 'Reveal codes'),
  )
  const allowed = () => now() < order.accessUntil && !document.hidden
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
    status === 'delivered' && delivered(order, view.codes),
  )
}

function line(title, value) {
  return box('detail-line', h('dt', {}, title), h('dd', {}, value))
}

export function orderSummary(order) {
  return box(
    'stack',
    h('h2', {}, t('订单明细', 'Order details')),
    textBlock('h3', 'order-item', order.name),
    h(
      'dl',
      {},
      line(t('单价 × 数量', 'Unit × quantity'), `${order.price} USDT × ${order.quantity}`),
      line(t('优惠', 'Discount'), `${order.discount !== '0' ? '−' : ''}${order.discount} USDT`),
      line(t('应付', 'Total due'), price(order.amount)),
      line(t('已核实到账', 'Verified received'), order.received + ' USDT'),
      line(t('支付网络', 'Network'), 'BNB Smart Chain · BEP-20'),
      line(t('下单时间', 'Created'), dateText(order.createdAt)),
      Number.isSafeInteger(order.expiresAt) && line(t('付款截止', 'Pay by'), dateText(order.expiresAt, true)),
      line(t('取码截止', 'Access until'), dateText(order.accessUntil, true)),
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
        '时间为本地时间。下单后 7 天内请使用原浏览器访问，请勿清除网站数据。',
        'Local times. Use the original browser for 7 days from order creation. Keep site data intact.',
      ),
    ),
  )
}
