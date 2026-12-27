import { box, copyButton, h, icon, message, note, t, textBlock, warning } from './ui.js'
import { now, requestLoyalty } from './api.js'
import { validId, validProof } from './model.js'

const claim = t('领取或查看会员码', 'Claim or view member code')
const hide = t('隐藏会员码', 'Hide member code')
const waiting = t('正在领取…', 'Checking…')

function explanation(error) {
  switch (error?.code) {
    case 'loyalty_unavailable':
      return t(
        '本单暂时无法领取会员码。店铺可能已暂停会员折扣，请刷新订单或联系商家。',
        'A member code is unavailable for this order. The store may have paused member discounts. Refresh or contact the merchant.',
      )
    case 'invalid_coupon':
      return t(
        '此会员码已失效或被停用。请联系商家核实，下单前请重新核对金额。',
        'This member code has expired or been disabled. Contact the merchant and check the total before ordering.',
      )
    case 'missing':
    case 'not_found':
      return t(
        '本单查单凭证无效或已过期。请核对原订单或联系商家。',
        'Access to this order is invalid or has expired. Check the original order or contact the merchant.',
      )
    case 'rate_limited':
    case 'telegram_blocked':
      return message(error)
    default:
      return t('暂时无法核实会员折扣，请稍后重试。', 'Could not verify your member discount. Try again later.')
  }
}

export function loyaltyPanel(order, receipt) {
  if (
    order?.state !== 'delivered' ||
    order.loyalty !== true ||
    !validId(order.id) ||
    order.id !== receipt?.id ||
    order.productId !== receipt.productId ||
    !validProof(receipt.proof) ||
    !Number.isSafeInteger(order.accessUntil) ||
    order.accessUntil !== receipt.accessUntil ||
    order.accessUntil <= now()
  )
    return null
  const button = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      'data-testid': 'loyalty-claim',
      'aria-expanded': 'false',
      'aria-controls': 'loyalty-result',
    },
    claim,
  )
  const result = h('div', { id: 'loyalty-result', class: 'stack' })
  const node = h(
    'section',
    { class: 'receipt-loyalty stack', 'data-testid': 'order-loyalty', 'data-nosnippet': true },
    h('h2', {}, icon('ticket'), t('会员折扣', 'Member discount')),
    note(t(
      '限本店自营商品。每次在商品页或购物车的优惠码框输入同一会员码，按已完成的订单金额累计升级。同一单不能叠加其他优惠券。',
      'For this store’s own products only. Enter the same member code in the coupon field on the product page or in the basket. Spending on completed orders counts toward upgrades. Only one code applies per order.',
    )),
    button,
    result,
    note(t(
      '请自行保存会员码。持码人可享折扣，无法用它查单、取码或提款。本单查单期内可重新领取，商家可停用会员折扣。',
      'Save the code privately. Anyone with it can get a discount. It grants no access to orders, deliveries or funds. Reclaim it while order access lasts. The merchant can disable discounts.',
    )),
  )
  let pending
  let timer
  let destroyed = false
  const allowed = () => !destroyed && node.isConnected && !document.hidden && now() < order.accessUntil
  function clear() {
    clearTimeout(timer)
    timer = undefined
    result.replaceChildren()
    button.setAttribute('aria-expanded', 'false')
    button.textContent = claim
  }
  function display({ name, code, percent }) {
    const expires = Math.min(now() + 30_000, order.accessUntil)
    const value = h('code', { dir: 'ltr', translate: 'no', 'data-testid': 'loyalty-code' }, code)
    const canCopy = () => allowed() && value.isConnected && now() < expires
    result.replaceChildren(
      box(
        'address',
        h(
          'div',
          { class: 'row', 'data-testid': 'loyalty-tier', role: 'status' },
          textBlock('strong', '', name),
          h('strong', { class: 'accent' }, t('减免 ' + percent + '%', percent + '% off')),
        ),
        value,
        box(
          'row',
          note(t('30 秒后自动隐藏', 'Hides after 30 seconds')),
          copyButton(code, t('复制会员码', 'Copy member code'), 'loyalty-copy', canCopy),
        ),
      ),
    )
    button.setAttribute('aria-expanded', 'true')
    button.textContent = hide
    timer = setTimeout(clear, Math.max(0, expires - now()))
  }
  button.addEventListener('click', async () => {
    if (pending || destroyed) return
    const expanded = timer !== undefined
    clear()
    if (expanded || !allowed()) return
    pending = new AbortController()
    button.disabled = true
    button.textContent = waiting
    try {
      const data = await requestLoyalty(receipt, pending.signal)
      if (!allowed()) return
      display(data)
    } catch (error) {
      if (allowed()) result.replaceChildren(warning(explanation(error)))
    } finally {
      pending = null
      button.disabled = destroyed
      if (timer === undefined) button.textContent = claim
    }
  })
  function destroy() {
    destroyed = true
    pending?.abort()
    clear()
    button.disabled = true
  }
  return { node, destroy }
}
