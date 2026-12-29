import {
  h,
  t,
  box,
  icon,
  note,
  textBlock,
  message,
  empty,
  warning,
  skeleton,
  retry,
  contact,
  link,
  back,
  dateText,
  copyButton,
} from './ui.js'
import { instructions, paymentSection, orderSummary, stateLabel } from './payment.js'
import { receipts, findReceipt, loadOrder } from './receipts.js'
import { receiptPanel } from './receipt-panel.js'
import { loyaltyPanel } from './loyalty.js'
import { orderFilePanel } from './file-panel.js'
import { BASKET, paymentView, safeMessage, TERMINAL, pollDelay, remainingTime, takesAnswers, validOrderAnswers, validProof } from './model.js'
import { failure, now } from './api.js'
import { answerList } from './manual-fields.js'
import { marketHistory } from './market-picker.js'
import { orderMarket, sameMarket } from './markets.js'

export function orderList(shop, products) {
  const page = box(
    'order-list stack',
    back('/', t('返回店铺', 'Back to store')),
    h('h1', {}, t('本机订单', 'Orders on this browser')),
    note(
      t(
        '这里显示本浏览器保存的 7 天内订单。打开订单可核对进度、查看交付内容和提交售后。',
        'Open an order saved here in the last 7 days to check its status, view delivery or get support.',
      ),
    ),
  )
  let records = []
  let blocked = false
  try {
    records = receipts()
  } catch (error) {
    blocked = true
    page.append(warning(message(error)), retry())
  }
  page.append(receiptPanel(records, undefined, (result) => {
    page.replaceWith(orderPage(result.order.id, shop, result))
    window.scrollTo(0, 0)
  }))
  if (blocked) {
    if (shop?.support) page.append(contact(shop.support))
    return page
  }
  const names = new Map(products.map((item) => [item.id, item.name]))
  names.set(BASKET, t('合并订单', 'Combined order'))
  function row(record) {
    return link(
      '/order/' + record.id,
      'order-link',
      box(
        'record',
        textBlock('strong', '', names.get(record.productId) || t('数字商品', 'Digital item')),
        h('code', { translate: 'no' }, record.id),
        marketHistory(record),
        note(dateText(record.createdAt)),
      ),
      box('last-state', h('span', {}, t('上次查看', 'Last seen')), h('strong', {}, stateLabel(record.state, record))),
      icon('arrow'),
    )
  }
  if (records.length) {
    const list = h('div', { class: 'history-list', 'data-testid': 'web-code-orders' })
    page.append(list)
    let automatic = 0
    for (const record of records) {
      if (record.id) {
        list.append(row(record))
        continue
      }
      const button = h(
        'button',
        { type: 'button', class: 'btn', 'data-testid': 'recover-order' },
        icon('refresh'),
        t('找回原单', 'Recover'),
      )
      const feedback = box('feedback')
      const request = box(
        'draft stack',
        textBlock('strong', '', names.get(record.productId) || t('待确认的订单', 'Unconfirmed order')),
        record.priorMarkets
          ? note(t(
              '曾尝试多个网络或币种，请先找回原单再核对付款信息。',
              'You tried multiple networks or tokens. Recover the order to verify how to pay.',
            ))
          : marketHistory(record),
        note(dateText(record.createdAt)),
        button,
        feedback,
      )
      async function recover() {
        if (button.disabled) return
        button.disabled = true
        feedback.replaceChildren(skeleton())
        try {
          const order = await loadOrder(record)
          const { id, createdAt, accessUntil, market, state } = order
          delete record.priorMarkets
          delete record.marketId
          Object.assign(record, { id, createdAt, accessUntil, market, state })
          request.replaceWith(row(order))
        } catch (error) {
          feedback.replaceChildren(warning(message(error)))
          if (error.code === 'not_found' && names.has(record.productId)) {
            const basket = record.productId === BASKET
            feedback.append(
              link(
                basket ? '/basket' : '/p/' + record.productId,
                'back',
                basket ? t('返回购物车核对', 'Check the basket') : t('返回商品页核对', 'Check the product page'),
                icon('arrow'),
              ),
            )
          }
          button.disabled = false
        }
      }
      list.append(request)
      button.addEventListener('click', recover)
      if (++automatic <= 3) recover()
    }
  } else {
    page.append(
      empty(
        'orders',
        t('本机暂无订单', 'No orders here'),
        t(
          '已在其他设备下单？导入原设备导出的加密凭证即可找回订单。',
          'Ordered on another device? Import the encrypted receipt you exported there.',
        ),
        link('/', 'btn primary', t('浏览商品', 'Browse products'), icon('arrow')),
      ),
    )
  }
  page.append(
    note(
      t(
        '凭证丢失或过期时，请保留订单号及付款记录，联系商家核实。切勿分享凭证、私钥或助记词。',
        'If access is lost or expired, contact the merchant with your order ID and payment record. Never share access credentials, private keys or recovery phrases.',
      ),
    ),
  )
  if (shop?.support) page.append(contact(shop.support))
  return page
}

const roles = {
  buyer: t('我', 'You'),
  merchant: t('商家', 'Merchant'),
  system: t('系统', 'System'),
}
const ticketLabels = {
  open: t('待商家回复', 'Awaiting reply'),
  replied: t('商家已回复', 'Merchant replied'),
  closed: t('已关闭', 'Closed'),
}

function ticketPanel(send) {
  const status = h('span', { class: 'accent' })
  const thread = h('div', { class: 'thread', 'aria-live': 'polite' })
  const textarea = h('textarea', {
    name: 'body',
    id: 'ticket-body',
    rows: 4,
    maxlength: 800,
    required: true,
    autocomplete: 'off',
    placeholder: t('描述订单遇到的问题…', 'Describe the issue with this order…'),
  })
  const counter = h('span', { class: 'muted' })
  const button = h('button', { type: 'submit', class: 'btn', 'data-testid': 'ticket-submit' })
  const feedback = box('feedback')
  const form = h(
    'form',
    { class: 'stack', autocomplete: 'off' },
    h('label', { for: 'ticket-body' }, t('留言给商家', 'Message the merchant')),
    textarea,
    note(
      t(
        '请勿填写卡密、会员码、查单凭证、私钥或助记词。',
        'Do not include delivery or member codes, order receipts, private keys or recovery phrases.',
      ),
    ),
    feedback,
    box('row', counter, button),
  )
  const node = box(
    'sheet stack tickets',
    box('row', h('h2', {}, icon('message'), t('售后工单', 'Support ticket')), status),
    thread,
    form,
  )
  let order
  let busy = false
  function updateButton() {
    counter.textContent = textarea.value.length + '/800'
    button.disabled = busy || !order || !textarea.value.trim()
    const label = !order?.ticket
      ? t('提交工单', 'Open ticket')
      : order.ticket.status === 'closed'
        ? t('重新打开工单', 'Reopen ticket')
        : t('发送追问', 'Follow up')
    button.replaceChildren(label, icon('arrow'))
  }
  function update(next, pending) {
    busy = pending
    if (next && next !== order) {
      order = next
      const { ticket } = next
      status.textContent = ticket ? ticketLabels[ticket.status] : ''
      thread.replaceChildren(
        ...(ticket?.messages || []).map((entry) =>
          box(
            'entry ' + (entry.role === 'buyer' ? 'mine' : ''),
            box('row', h('strong', {}, roles[entry.role]), h('time', {}, dateText(entry.createdAt))),
            textBlock('p', 'multiline', entry.body),
          ),
        ),
      )
    }
    updateButton()
  }
  textarea.addEventListener('input', () => {
    feedback.replaceChildren()
    updateButton()
  })
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const body = textarea.value.trim()
    if (button.disabled) return
    const codes = order.productId === BASKET ? order.items.flatMap((item) => item.codes || []) : order.codes || []
    if (!safeMessage(body, [...codes, order.delivery || ''])) {
      feedback.replaceChildren(
        warning(
          t('请移除凭证、卡密、会员码、下载链接等敏感内容后再发送。', 'Remove codes, download links and sensitive credentials before sending.'),
        ),
      )
      return
    }
    feedback.replaceChildren()
    textarea.readOnly = true
    try {
      const sent = await send(body)
      if (sent) {
        textarea.value = ''
        feedback.replaceChildren(
          h('p', { class: 'accent', role: 'status' }, t('留言已提交。', 'Message sent.')),
        )
      } else {
        feedback.replaceChildren(
          note(
            t(
              '提交结果未确认。请刷新工单核对后再发送。',
              'Submission unconfirmed. Check the thread before resending.',
            ),
          ),
        )
      }
    } finally {
      textarea.readOnly = false
      updateButton()
    }
  })
  return { node, update }
}

function privateText(order, value, delivery) {
  const id = delivery ? 'order-delivery-content' : 'order-answer-content'
  const button = h(
    'button',
    {
      type: 'button',
      class: delivery ? 'btn primary' : 'btn',
      'aria-expanded': 'false',
      'aria-controls': id,
      'data-testid': delivery ? 'order-delivery-reveal' : 'order-answer-reveal',
    },
  )
  const content = h('div', { class: 'stack', id })
  const allowed = () => button.isConnected && !document.hidden && now() < order.accessUntil
  const paidContent = delivery && order.fulfillment === 'content'
  const activation = delivery && order.fulfillment === 'api'
  const label = delivery
    ? paidContent
      ? t('查看付费内容', 'Read paid content')
      : activation ? t('查看开通结果', 'View activation result') : t('查看交付内容', 'View delivery')
    : t('查看下单信息', Array.isArray(value) ? 'View your answers' : 'View your answer')
  const hide = delivery
    ? activation ? t('隐藏开通结果', 'Hide activation result') : t('隐藏内容', 'Hide content')
    : t('隐藏下单信息', Array.isArray(value) ? 'Hide your answers' : 'Hide your answer')
  button.replaceChildren(icon('eye'), label)
  button.addEventListener('click', () => {
    if (!allowed()) return
    const show = !content.childElementCount
    button.setAttribute('aria-expanded', String(show))
    button.replaceChildren(icon('eye'), show ? hide : label)
    if (!show) return content.replaceChildren()
    if (Array.isArray(value)) return content.append(answerList(value))
    const title = delivery
      ? paidContent ? t('付费内容', 'Paid content') : activation ? t('开通结果', 'Activation result') : t('交付内容', 'Delivery')
      : order.prompt || t('下单信息', 'Your answer')
    const long = delivery && (value.length > 600 || value.split('\n', 12).length >= 12)
    const canCopy = () => allowed() && content.childElementCount > 0
    content.append(
      box(
        'address',
        box(
          'row',
          textBlock('strong', 'multiline', title),
          delivery && copyButton(value, t('复制内容', 'Copy delivery'), 'order-delivery-copy', canCopy),
        ),
        h('p', {
          class: 'multiline receipt-value' + (long ? ' receipt-reading' : ''),
          role: long ? 'region' : undefined,
          'aria-label': long ? title : undefined,
          tabindex: long ? 0 : undefined,
          dir: 'auto',
          translate: 'no',
          'data-nosnippet': true,
          'data-testid': delivery ? 'order-delivery' : 'order-answer',
        }, value),
      ),
    )
  })
  return box('stack', button, content)
}

function orderStatus(order, view, lastError, file) {
  const section = paymentSection(order, view, lastError)
  if (order.fulfillment === 'manual' && order.state === 'paid') {
    section.append(
      note(t(
        '商家将手动交付。请稍后回到这里查看结果，也可通过下方工单联系商家。',
        'The merchant will fulfill this order manually. Check back here or contact them using the ticket below.',
      )),
    )
  }
  if (order.state === 'delivered' && order.productId !== BASKET) {
    if (['manual', 'content', 'api'].includes(order.fulfillment)) {
      section.append(
        typeof order.delivery === 'string' && order.delivery.trim() && order.delivery.length <= 20_000
          ? privateText(order, order.delivery, true)
          : warning(t('暂时无法显示交付内容，请刷新或联系商家。', 'Refresh or contact the merchant to view delivery.')),
      )
    }
    if (file) section.append(file.node)
    const guide = instructions(order.instructions)
    if (guide) section.append(guide)
  }
  if (takesAnswers(order.fulfillment) && order.answers?.length)
    section.append(privateText(order, order.answers, false))
  else if (takesAnswers(order.fulfillment) && typeof order.answer === 'string' && order.answer.trim())
    section.append(privateText(order, order.answer, false))
  return section
}

export function orderPage(id, shop, temporary) {
  const backLink = back('/orders', t('本机订单', 'Orders'))
  const page = box('detail', backLink, skeleton())
  let receipt,
    order,
    loyalty,
    file,
    timer,
    monitor,
    lastError,
    failures = 0
  let busy = false,
    done = false,
    previousView
  const status = box('live stack')
  const details = box('sheet details')
  const feedback = box('feedback')
  const progress = h('span', { class: 'muted note' })
  const refresh = h('button', {
    type: 'button',
    class: 'btn',
    'data-testid': 'order-refresh',
    click: () => check(),
  })
  const support = ticketPanel((body) => check('ticket', body))
  const actions = box('row refresh', progress, refresh)
  const payment = box('sheet stack payment', status, feedback, actions)
  const content = box('split order-split', payment, details)
  const standalone = box('stack')

  function closePrivatePanels() {
    loyalty?.destroy()
    loyalty = null
    file?.destroy?.()
    file = null
  }
  function stop() {
    done = true
    closePrivatePanels()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', hidePage)
    status.replaceChildren()
    clearTimeout(timer)
    clearInterval(monitor)
  }
  function hidePage() {
    stop()
    page.replaceChildren(skeleton())
  }
  function openTemporary(result) {
    stop()
    page.replaceWith(orderPage(id, shop, result))
    window.scrollTo(0, 0)
  }
  function unavailable(error) {
    stop()
    const copy = ['storage', 'mismatch'].includes(error?.code) ? error : { code: 'missing' }
    const panel = empty('orders', t('无法访问此订单', 'Order unavailable'), message(copy), retry())
    page.replaceChildren(backLink, panel, receiptPanel([], id, openTemporary))
    const contactText = order?.support || shop?.support
    if (contactText) page.append(contact(contactText))
  }
  try {
    receipt = temporary?.receipt || findReceipt(id)
  } catch (error) {
    unavailable(error)
    return page
  }
  if (!receipt) {
    unavailable()
    return page
  }

  const tools = receiptPanel([receipt], id, openTemporary)
  const header = [backLink]
  if (temporary) {
    header.push(
      h('div', { class: 'receipt-temporary', 'data-testid': 'receipt-temporary' },
        warning(t(
          '订单已核实，但浏览器无法保存凭证。仅当前页面可用，刷新或离开后需重新导入。请保留加密文件和口令。',
          'Order verified. This browser cannot save the receipt. Keep your file and passphrase to import it again after refreshing or leaving this page.',
        )),
      ),
    )
  }
  function paint(force) {
    if (done || !order) return
    const time = now()
    const view = paymentView(order, time)
    if (view.locked) return unavailable()
    if (document.hidden || (!previousView && !force)) return
    if (force || view.canPay !== previousView?.canPay || view.overdue !== previousView?.overdue) {
      previousView = view
      closePrivatePanels()
      file = orderFilePanel(order, receipt)
      const section = orderStatus(order, view, lastError, file)
      loyalty = loyaltyPanel(order, receipt)
      if (loyalty) section.append(loyalty.node)
      status.replaceChildren(section)
    }
    const clock = status.querySelector('[data-testid="countdown"]')
    if (clock) clock.textContent = remainingTime(order.expiresAt - time)
  }
  function schedule() {
    clearTimeout(timer)
    if (document.hidden || done || busy || (order && TERMINAL.has(order.state))) return
    timer = setTimeout(() => check(order ? 'check' : 'read'), pollDelay(failures))
  }
  function updateActions() {
    const active = !!order && !TERMINAL.has(order.state)
    support.update(order, busy)
    refresh.disabled = busy
    refresh.replaceChildren(
      icon('refresh'),
      busy
        ? t('核对中…', 'Checking…')
        : active
          ? t('核验进度', 'Check progress')
          : t('刷新订单', 'Refresh order'),
    )
    progress.textContent = active ? t('页面可见时自动更新', 'Auto-refreshes while visible') : ''
  }
  async function check(action = order && !TERMINAL.has(order.state) ? 'check' : 'read', body, verified) {
    if (busy || done) return false
    clearTimeout(timer)
    busy = true
    updateActions()
    try {
      const next = verified ?? await loadOrder(receipt, action, body, !temporary)
      if (done) return false
      if (!orderMarket(next) || (order && !sameMarket(orderMarket(next), orderMarket(order))))
        throw failure('mismatch')
      if (verified && (
        !validProof(receipt.proof) || receipt.id !== id || next.id !== id ||
        (receipt.market && !sameMarket(orderMarket(next), receipt.market)) ||
        receipt.productId !== next.productId || receipt.createdAt !== next.createdAt ||
        receipt.accessUntil !== next.accessUntil || !validOrderAnswers(next)
      )) throw failure('mismatch')
      const initial = !monitor
      const changed =
        initial || !previousView || !!lastError || JSON.stringify(next) !== JSON.stringify(order)
      lastError = null
      failures = 0
      feedback.replaceChildren()
      if (changed) {
        order = next
        details.replaceChildren(orderSummary(order))
        standalone.replaceChildren()
        if (order.support || shop?.support) standalone.append(contact(order.support || shop.support))
      }
      paint(changed)
      if (initial && !done) {
        payment.replaceChildren(status, feedback, actions)
        page.replaceChildren(...header, content, tools, support.node, standalone)
        monitor = setInterval(() => paint(false), 1000)
      }
      return !done
    } catch (error) {
      if (['missing', 'not_found', 'mismatch'].includes(error.code)) {
        unavailable(error)
        return false
      }
      lastError = error
      failures++
      feedback.replaceChildren(
        warning(message(error)),
        note(t('状态更新失败，请勿重复转账。', 'Status update failed. Do not pay again.')),
      )
      if (!monitor) page.replaceChildren(...header, feedback, actions, tools)
      else paint(true)
      return false
    } finally {
      busy = false
      updateActions()
      schedule()
    }
  }
  function onVisibility() {
    if (done) return
    if (document.hidden) {
      clearTimeout(timer)
      closePrivatePanels()
      status.replaceChildren(skeleton())
      previousView = undefined
    } else if (!busy) check('read')
  }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', hidePage, { once: true })
  check('read', undefined, temporary?.order)
  return page
}
