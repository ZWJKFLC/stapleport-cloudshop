import {
  back,
  box,
  contact,
  dateText,
  empty,
  h,
  icon,
  link,
  message,
  note,
  receiptNotice,
  retry,
  t,
  warning,
} from './ui.js'
import { failure, requestQuote } from './api.js'
import { BASKET, inTelegram } from './model.js'
import { loadOrder, placeOrder, unfinished } from './receipts.js'
import { checkoutMessage } from './product-options.js'
import { basketKey, readBasket, sameSelection, updateBasket } from './basket-store.js'
import { basketMessage } from './basket-controls.js'
import { basketLines, basketSummary, matchesEstimate, planBasket } from './basket-lines.js'
import { marketErrors, orderMarket, sameMarket, tokenName } from './markets.js'
import { marketHistory, marketPicker } from './market-picker.js'

function priorOrder(previous, confirm) {
  if (!previous) return null
  const feedback = box('feedback')
  const check = h(
    'button',
    {
      type: 'button',
      class: 'back',
      'data-testid': 'basket-recover',
      click: async () => {
        if (check.disabled) return
        check.disabled = true
        try {
          const order = await loadOrder(previous)
          location.assign('/order/' + order.id)
        } catch (error) {
          feedback.replaceChildren(warning(message(error)))
          check.disabled = false
        }
      },
    },
    t('找回原订单', 'Recover order'),
    icon('arrow'),
  )
  return box(
    'prior',
    h('strong', {}, t('本机有待处理订单', 'Unfinished order found')),
    note(dateText(previous.createdAt)),
    marketHistory(previous),
    previous.id
      ? link('/order/' + previous.id, 'back', t('查看原订单', 'View original order'), icon('arrow'))
      : check,
    feedback,
    !previous.id && confirm
      ? note(
          t(
            '将先找回原单。查无记录才按当前选择下单。',
            'We will look for the original order before submitting your cart.',
          ),
        )
      : null,
    previous.id && confirm
      ? h('label', { class: 'confirm' }, confirm, t('我已核对，仍需另购', 'I checked and want to buy again'))
      : null,
  )
}

function couponField(value, multiple) {
  const field = h('input', {
    id: 'basket-coupon',
    type: 'text',
    name: 'coupon',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    maxlength: 24,
    placeholder: t('或会员码', 'or member code'),
    'aria-label': multiple
      ? t('全店优惠码或会员码（选填）', 'Store coupon or member code (optional)')
      : t('优惠码或会员码（选填）', 'Coupon or member code (optional)'),
  })
  field.value = value
  return field
}

function availability(shop, plan) {
  if (!shop.open) return message({ code: 'shop_paused' })
  if (inTelegram()) return message({ code: 'telegram_blocked' })
  if (!plan.totals)
    return t('请调整数量或移除无法购买的商品。', 'Adjust quantities or remove unavailable items.')
}

function submittedSelection(order, input) {
  if (order.productId !== input.productId || order.amount !== input.expectedAmount) return false
  if (input.marketId && input.marketId !== orderMarket(order)?.id) return false
  if (order.productId === BASKET) {
    return (
      sameSelection(input.items, order.items) &&
      input.items.every((item, i) => item.price === order.items[i].price)
    )
  }
  return order.quantity === input.quantity && order.price === input.price
}

export function basketPage({ shop, products }) {
  const content = box('stack')
  const page = box(
    'stack basket',
    back('/', t('继续选购', 'Continue shopping')),
    box(
      'row',
      h('h1', {}, t('购物车', 'Cart')),
      link('/orders', 'back', t('核对已有订单', 'Check existing orders'), icon('arrow')),
    ),
    content,
  )
  let busy = false
  let couponText = ''
  let selectedMarketId

  function render(notice) {
    try {
      const entries = readBasket()
      if (!entries.length) {
        couponText = ''
        selectedMarketId = undefined
      }
      const plan = planBasket(entries, products)
      const id = entries.length === 1 ? entries[0].productId : BASKET
      const previous = unfinished(id)
      const heading = note(
        t(
          '仅限本店自动交付商品，每单共 10 件以内。数量保存在本机，核价不会锁定库存。',
          'Combine up to 10 items delivered automatically by this store. Your cart stays on this device. Quotes do not reserve stock.',
        ),
      )
      const body = entries.length
        ? checkout(entries, plan, previous)
        : box(
            'stack',
            priorOrder(previous),
            empty(
              'bag',
              t('购物车是空的', 'Your cart is empty'),
              t('在商品页选择数量后即可加入。', 'Choose a quantity on a product page to add it here.'),
              link('/', 'btn', t('浏览商品', 'Browse products'), icon('arrow')),
            ),
          )
      content.replaceChildren(heading, ...(notice ? [warning(notice)] : []), body)
    } catch (error) {
      content.replaceChildren(warning(basketMessage(error)), retry())
    }
  }

  function checkout(entries, plan, previous) {
    const blocked = availability(shop, plan)
    const multiple = plan.rows.length > 1
    const coupon = couponField(couponText, multiple)
    const summary = h('div', { class: 'product-totals', 'aria-live': 'polite', 'aria-atomic': 'true' })
    const feedback = box('feedback')
    const confirm = h('input', { type: 'checkbox', id: 'basket-confirm' })
    const buy = h('button', { type: 'submit', class: 'btn primary full', 'data-testid': 'basket-checkout' })
    const fields = h('fieldset', { class: 'basket-fields' })
    const draftMarket = !previous?.id && (previous?.market?.id ?? previous?.marketId)
    const picker = marketPicker(shop.markets, selectedMarketId ?? draftMarket, (id) => {
      selectedMarketId = id
      reset()
    })
    const currentCode = () => coupon.value.trim().toUpperCase()
    let verified = null
    let stale = false

    function update() {
      fields.disabled = busy
      coupon.disabled = !!blocked || stale
      if (picker) picker.select.disabled = busy || !!blocked || stale
      const market = picker?.current()
      const token = market ? tokenName(verified ? orderMarket(verified.quote) : market) : undefined
      summary.replaceChildren(...basketSummary(plan, verified?.quote, token))
      buy.disabled = busy || !!blocked || stale || (!!picker && !market) || !!(verified && previous?.id && !confirm.checked)
      let label = t('核算总价', 'Check total')
      if (verified) {
        const total = verified.quote.amount + ' ' + (token ?? 'USDT')
        label = t('确认 ' + total + ' 并下单', 'Confirm ' + total + ' and order')
      }
      if (busy) label = verified ? t('正在核对订单…', 'Checking order…') : t('正在核价…', 'Checking total…')
      buy.replaceChildren(label, icon('arrow'))
    }

    function change(index, action) {
      if (busy) return
      const next = entries.slice()
      if (action === 'remove') next.splice(index, 1)
      else {
        const item = next[index]
        next[index] = { ...item, quantity: item.quantity + (action === 'increase' ? 1 : -1) }
      }
      try {
        updateBasket(entries, next)
        render()
        const rows = content.querySelectorAll('.basket-line')
        const row = rows[Math.min(index, rows.length - 1)]
        const control = row?.querySelector('.basket-' + action + ':enabled') ?? row?.querySelector('button')
        control?.focus({ preventScroll: true })
      } catch (error) {
        render(basketMessage(error))
      }
    }

    function reset() {
      couponText = coupon.value
      verified = null
      feedback.replaceChildren()
      update()
    }
    coupon.addEventListener('input', reset)
    confirm.addEventListener('change', update)
    buy.addEventListener('click', (event) => {
      if (verified && event.detail > 1) event.preventDefault()
    })

    async function submit(event) {
      event.preventDefault()
      if (busy || buy.disabled || !plan.input) return
      const code = currentCode()
      const market = picker?.current()
      if (picker && !market) return reset()
      if (verified && (verified.code !== code || market?.id !== verified.marketId)) return reset()
      if (code && !/^[A-Z0-9_-]{3,24}$/.test(code)) {
        feedback.replaceChildren(warning(message({ code: 'invalid_coupon' })))
        coupon.focus()
        return
      }
      const input = { ...plan.input }
      if (market) input.marketId = market.id
      if (code) input.coupon = code
      busy = true
      update()
      feedback.replaceChildren()
      try {
        if (!sameSelection(entries, readBasket())) throw failure('basket_changed')
        if (!verified) {
          const quote = await requestQuote(input)
          if (!sameSelection(entries, readBasket())) throw failure('basket_changed')
          if (market && !sameMarket(orderMarket(quote), market)) throw failure('market_changed')
          if (!matchesEstimate(plan, quote)) throw failure('price_changed')
          verified = market?.id === picker?.current()?.id ? { code, quote, marketId: market?.id } : null
          busy = false
          update()
          return
        }
        input.expectedAmount = verified.quote.amount
        const recovering = unfinished(input.productId)?.id === null
        const order = await placeOrder(input, previous?.id, verified.quote.market)
        if (!recovering && submittedSelection(order, input)) {
          try {
            updateBasket(entries, [])
          } catch {}
        }
        location.assign('/order/' + order.id)
      } catch (error) {
        busy = false
        if (error.code === 'basket_changed') return render(basketMessage(error))
        const creating = !!verified
        verified = null
        stale = [
          'price_changed',
          ...marketErrors,
          'basket_unavailable',
          'not_found',
          'shop_paused',
          'telegram_blocked',
          'quantity_limit',
          'out_of_stock',
        ].includes(error.code)
        const text = error.code === 'basket_unavailable' ? basketMessage(error) : checkoutMessage(error, plan.count)
        feedback.replaceChildren(warning(text))
        if (stale) feedback.append(retry())
        else if (creating && !['bad_request', 'invalid_coupon'].includes(error.code))
          feedback.append(link('/orders', 'back', t('先核对本机订单', 'Check existing orders'), icon('arrow')))
        update()
      }
    }

    const title = t(plan.count + ' 件商品', plan.count === 1 ? '1 item' : plan.count + ' items')
    fields.append(
      box(
        'basket-grid',
        basketLines(plan, change),
        box(
          'sheet stack basket-review',
          box('row', h('h2', {}, t('结算', 'Checkout')), h('span', { class: 'muted' }, title)),
          priorOrder(previous, confirm),
          box(
            'row coupon',
            h(
              'label',
              { for: 'basket-coupon' },
              icon('ticket'),
              multiple ? t('全店优惠码', 'Store coupon') : t('优惠码', 'Coupon'),
            ),
            coupon,
          ),
          picker?.node,
          summary,
          note(
            picker
              ? t(
                  '核算总价并确认后生成一个付款地址，整单使用所选网络和币种。',
                  'Check the total, then confirm. All items share one payment address, network and token.',
                )
              : t(
                  '请先核算总价，确认后才会生成一个付款地址。使用 BNB Smart Chain（BEP-20）支付 USDT。',
                  'Check the total, then confirm to create one payment address. Pay in USDT on BNB Smart Chain (BEP-20).',
                ),
          ),
          blocked && warning(blocked),
          feedback,
          buy,
          receiptNotice(),
          contact(shop.support),
        ),
      ),
    )
    update()
    return h('form', { submit, autocomplete: 'off' }, fields)
  }

  render()
  window.addEventListener('storage', (event) => {
    if (!busy && (event.key === basketKey || event.key === null)) render(basketMessage({ code: 'basket_changed' }))
  })
  return page
}
