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
} from './ui.js'
import { paymentSection, orderSummary, stateLabel } from './payment.js'
import { receipts, findReceipt, loadOrder } from './receipts.js'
import { paymentView, safeMessage, TERMINAL, pollDelay, remainingTime } from './model.js'
import { now } from './api.js'

export function orderList(shop, products) {
  const page = box(
    'order-list stack',
    back('/', t('返回店铺', 'Back to store')),
    h('h1', {}, t('本机订单', 'Orders on this browser')),
    note(
      t(
        '仅显示本浏览器保存的 7 天内订单。打开订单可核对最新进度、取码和提交售后。',
        'Orders from the past 7 days in this browser. Open one to check its latest status, retrieve codes or get support.',
      ),
    ),
  )
  let records
  try {
    records = receipts()
  } catch (error) {
    page.append(warning(message(error)), retry())
    return page
  }
  const names = new Map(products.map((item) => [item.id, item.name]))
  function row(record) {
    return link(
      '/order/' + record.id,
      'order-link',
      box(
        'record',
        textBlock('strong', '', names.get(record.productId) || t('数字商品', 'Digital item')),
        h('code', { translate: 'no' }, record.id),
        note(dateText(record.createdAt)),
      ),
      box('last-state', h('span', {}, t('上次查看', 'Last seen')), h('strong', {}, stateLabel(record.state))),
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
          request.replaceWith(row(order))
        } catch (error) {
          feedback.replaceChildren(warning(message(error)))
          if (error.code === 'not_found' && names.has(record.productId)) {
            feedback.append(
              link(
                '/p/' + record.productId,
                'back',
                t('返回商品页核对', 'Check the product page'),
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
        t('下单后，请使用原浏览器回到这里取码。', 'Return here in the same browser after placing an order.'),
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
        '请勿填写卡密、取码凭证、私钥或助记词。',
        'Do not include codes, access credentials, private keys or recovery phrases.',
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
    if (!safeMessage(body, order.codes)) {
      feedback.replaceChildren(
        warning(
          t('请移除凭证、卡密等敏感内容后再发送。', 'Remove codes and sensitive credentials before sending.'),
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

export function orderPage(id, shop) {
  const backLink = back('/orders', t('本机订单', 'Orders'))
  const page = box('detail', backLink, skeleton())
  let receipt,
    order,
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

  function unavailable(error) {
    done = true
    clearTimeout(timer)
    clearInterval(monitor)
    const copy = ['storage', 'mismatch'].includes(error?.code) ? error : { code: 'missing' }
    const panel = empty('orders', t('无法访问此订单', 'Order unavailable'), message(copy), retry())
    page.replaceChildren(backLink, panel)
    const contactText = order?.support || shop?.support
    if (contactText) page.append(contact(contactText))
  }
  try {
    receipt = findReceipt(id)
  } catch (error) {
    unavailable(error)
    return page
  }
  if (!receipt) {
    unavailable()
    return page
  }

  function paint(force) {
    if (done || !order) return
    const time = now()
    const view = paymentView(order, time)
    if (view.locked) return unavailable()
    if (document.hidden || (!previousView && !force)) return
    if (force || view.canPay !== previousView?.canPay || view.overdue !== previousView?.overdue) {
      previousView = view
      status.replaceChildren(paymentSection(order, view, lastError))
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
  async function check(action = order && !TERMINAL.has(order.state) ? 'check' : 'read', body) {
    if (busy || done) return false
    clearTimeout(timer)
    busy = true
    updateActions()
    try {
      const next = await loadOrder(receipt, action, body)
      if (done) return false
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
        page.replaceChildren(backLink, content, support.node, standalone)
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
      if (!monitor) page.replaceChildren(backLink, feedback, actions)
      else paint(true)
      return false
    } finally {
      busy = false
      updateActions()
      schedule()
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (done) return
    if (document.hidden) {
      clearTimeout(timer)
      status.replaceChildren(skeleton())
      previousView = undefined
    } else if (!busy) check('read')
  })
  window.addEventListener(
    'pagehide',
    () => {
      done = true
      clearTimeout(timer)
      clearInterval(monitor)
      page.replaceChildren(skeleton())
    },
    { once: true },
  )
  check('read')
  return page
}
