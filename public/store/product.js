import {
  h,
  t,
  homePath,
  box,
  icon,
  link,
  empty,
  note,
  textBlock,
  message,
  warning,
  back,
  contact,
  digitalNotice,
  receiptNotice,
  retry,
  dateText,
} from './ui.js'
import { digital, maximum, localQuote, inTelegram, validAnswer } from './model.js'
import { failure, requestQuote } from './api.js'
import { placeOrder, unfinished } from './receipts.js'
import { productArt } from './art.js'
import { stockBadge, deliveryLabel, notice } from './catalog.js'
import { variants, tierList, totals, checkoutMessage } from './product-options.js'
import { addButton } from './basket-controls.js'
import { productPrice, saleDetails } from './sale.js'
import { manualFields } from './manual-fields.js'
import { marketErrors, orderMarket, sameMarket, tokenName } from './markets.js'
import { marketHistory, marketPicker } from './market-picker.js'

function checkout(product, markets) {
  const max = maximum(product)
  let previous
  try {
    previous = unfinished(product.id)
  } catch (error) {
    return box('stack', warning(message(error)), retry())
  }
  const quantity = h('input', {
    type: 'number',
    id: 'quantity',
    name: 'quantity',
    inputmode: 'numeric',
    min: 1,
    max,
    value: 1,
    required: true,
  })
  const decrease = h(
    'button',
    { type: 'button', 'aria-label': t('减少数量', 'Decrease quantity') },
    icon('minus'),
  )
  const increase = h(
    'button',
    { type: 'button', 'aria-label': t('增加数量', 'Increase quantity') },
    icon('plus'),
  )
  const coupon = h('input', {
    type: 'text',
    name: 'coupon',
    id: 'coupon',
    autocomplete: 'off',
    spellcheck: 'false',
    maxlength: 24,
    placeholder: t('或会员码', 'or member code'),
    'aria-label': t('优惠码或会员码（选填）', 'Coupon or member code (optional)'),
    autocapitalize: 'characters',
  })
  const answer = product.prompt
    ? h('textarea', {
        id: 'answer',
        required: true,
        maxlength: 240,
        autocomplete: 'off',
        spellcheck: 'false',
        dir: 'auto',
        'aria-describedby': 'answer-hint',
      })
    : null
  const summary = h('div', { class: 'product-totals', 'aria-live': 'polite', 'aria-atomic': 'true' })
  const feedback = box('feedback')
  const draftMarket = !previous?.id && (previous?.market?.id ?? previous?.marketId)
  const picker = marketPicker(markets, draftMarket, resetQuote)
  const fields = product.fields?.length ? manualFields(product.fields, update) : null
  const addFeedback = box('feedback')
  const add = addButton(product, quantity, addFeedback)
  const buy = h('button', { type: 'submit', class: 'btn primary full', 'data-testid': 'web-code-buy' })
  const confirm = h('input', { type: 'checkbox' })
  const limit = h('p', { class: 'note', id: 'quantity-limit' })
  quantity.setAttribute('aria-describedby', 'quantity-limit')
  let verified = null
  let busy = false
  let stale = false

  function clearAnswers() {
    fields?.clear()
    if (answer) answer.value = ''
  }
  if (fields || answer) window.addEventListener('pagehide', clearAnswers, { once: true })

  function update() {
    const n = quantity.valueAsNumber
    const code = coupon.value.trim().toUpperCase()
    const local = localQuote(product, n)
    const market = picker?.current()
    if (verified && (n !== verified.quantity || code !== verified.coupon || market?.id !== verified.marketId))
      verified = null
    const needsQuote = !!(code || picker) && !verified
    const quote = verified?.quote ?? local
    const token = market ? tokenName(verified ? orderMarket(quote) : market) : undefined
    summary.replaceChildren(...totals(product, n, quote, !!code && needsQuote, token, !!picker && !verified))
    quantity.setAttribute('aria-invalid', String(!local))
    limit.textContent = local
      ? t(`本单最多 ${max} 件`, `Up to ${max} per order`)
      : t(`请输入 1 至 ${max} 的整数`, `Enter a whole number from 1 to ${max}`)
    decrease.disabled = busy || n <= 1 || !Number.isFinite(n)
    increase.disabled = busy || n >= max || !Number.isFinite(n)
    quantity.disabled = busy || max === 1
    coupon.disabled = busy
    if (picker) picker.select.disabled = busy || stale
    if (answer) answer.disabled = busy
    const answers = fields?.read(busy)
    confirm.disabled = busy
    const ready = answers !== null && (!answer || validAnswer(answer.value)) && (!previous?.id || confirm.checked)
    buy.disabled = busy || stale || !quote || (!!picker && !market) || (!needsQuote && !ready)
    if (add) add.disabled = busy || stale || !local
    buy.formNoValidate = needsQuote
    const action = previous?.id
      ? t('另建一笔订单', 'Create another order')
      : previous
        ? t('找回或继续下单', 'Recover or continue')
        : t('创建订单', 'Create order')
    const label = needsQuote
      ? code ? t('核算优惠', 'Check discount') : t('核算总价', 'Check total')
      : verified
        ? t(`确认 ${quote.amount} ${token ?? 'USDT'} 并下单`, `Confirm ${quote.amount} ${token ?? 'USDT'} and order`)
        : action
    const progress = needsQuote
      ? code ? t('正在核算优惠…', 'Checking discount…') : t('正在核价…', 'Checking total…')
      : t('正在核对订单…', 'Checking order…')
    buy.replaceChildren(busy ? progress : label, icon('arrow'))
    return { code, n, quote, needsQuote, answers, market }
  }
  function resetQuote() {
    verified = null
    addFeedback.replaceChildren()
    if (!stale) feedback.replaceChildren()
    update()
  }
  decrease.addEventListener('click', () => {
    quantity.stepDown()
    resetQuote()
  })
  increase.addEventListener('click', () => {
    quantity.stepUp()
    resetQuote()
  })
  quantity.addEventListener('input', resetQuote)
  coupon.addEventListener('input', resetQuote)
  buy.addEventListener('click', (event) => {
    if (verified && event.detail > 1) event.preventDefault()
  })
  confirm.addEventListener('change', update)
  answer?.addEventListener('input', () => {
    const valid = validAnswer(answer.value)
    answer.setAttribute('aria-invalid', String(!valid))
    update()
  })

  async function submit(event) {
    event.preventDefault()
    const { code, n, quote, needsQuote, answers, market } = update()
    if (buy.disabled) return
    if (code && !/^[A-Z0-9_-]{3,24}$/.test(code)) {
      feedback.replaceChildren(
        warning(
          t(
            '优惠码应为 3 至 24 位字母、数字、横线或下划线。',
            'Use 3–24 letters, numbers, hyphens or underscores.',
          ),
        ),
      )
      coupon.focus()
      return
    }
    busy = true
    update()
    feedback.replaceChildren()
    addFeedback.replaceChildren()
    try {
      const input = { productId: product.id, price: product.price, quantity: n }
      if (market) input.marketId = market.id
      if (code) input.coupon = code
      if (needsQuote) {
        const result = await requestQuote(input, fields ? product.version : undefined)
        if (market && !sameMarket(orderMarket(result), market)) throw failure('market_changed')
        if (result.unitPrice !== quote.unitPrice) throw failure('price_changed')
        verified = { quantity: n, coupon: code, quote: result, marketId: market?.id }
        busy = false
        update()
        return
      }
      input.expectedAmount = quote.amount
      if (answer) input.answer = answer.value.trim()
      if (answers) input.answers = answers
      if (Number.isSafeInteger(product.version)) input.version = product.version
      const order = await placeOrder(input, previous?.id, quote.market)
      clearAnswers()
      location.assign('/order/' + order.id)
    } catch (error) {
      verified = null
      const noStock = error.code === 'out_of_stock'
      stale =
        (noStock && n === 1) ||
        ['not_found', 'price_changed', 'quantity_limit', 'shop_paused', 'telegram_blocked', ...marketErrors]
          .includes(error.code)
      const reason = fields && error.code === 'invalid_answer'
        ? t('请核对交付需求中的必填项、字数和选项。', 'Check the required fields, lengths and choices for delivery.')
        : checkoutMessage(error, n, product.sale)
      feedback.replaceChildren(warning(reason))
      if (stale || noStock) feedback.append(retry())
      else if (!needsQuote && !['invalid_coupon', 'invalid_answer', 'bad_request'].includes(error.code)) {
        feedback.append(link('/orders', 'back', t('先核对本机订单', 'Check existing orders'), icon('arrow')))
      }
      busy = false
      update()
    }
  }
  update()
  const prior =
    previous &&
    box(
      'prior',
      h(
        'strong',
        {},
        previous.id
          ? t('本机有待处理订单', 'Unfinished order found')
          : t('本机有待确认的下单请求', 'Unconfirmed request found'),
      ),
      note(dateText(previous.createdAt)),
      marketHistory(previous),
      link(
        previous.id ? '/order/' + previous.id : '/orders',
        'back',
        t('先核对原订单', 'Check original order'),
        icon('arrow'),
      ),
      previous.id
        ? h(
            'label',
            { class: 'confirm' },
            confirm,
            t('我已核对，仍需另购一份', 'I checked and want to buy again'),
          )
        : note(
            t(
              '将先找回原单。查无记录才按当前选择下单。',
              'We will look for the original order before submitting these details.',
            ),
          ),
    )
  return h(
    'form',
    { class: 'stack checkout', submit, autocomplete: 'off' },
    prior,
    digital(product.fulfillment)
      ? box(
          'row single-limit',
          h('span', {}, t('数量', 'Quantity')),
          h('strong', {}, t('单独购买 · 每单 1 件', '1 per order')),
        )
      : box(
          'row',
          box('', h('label', { for: 'quantity' }, t('数量', 'Quantity')), limit),
          box('stepper', decrease, quantity, increase),
        ),
    product.fulfillment === 'api' && (fields || answer) && note(t(
      '核款后，店铺会将下方回答提交给开通服务。仅填写开通所需的信息。',
      'After payment is verified, the store sends your answers to the activation service. Provide only what it needs.',
    )),
    fields?.node,
    answer &&
      box(
        'product-answer',
        h('label', { for: 'answer', dir: 'auto' }, product.prompt),
        answer,
        h(
          'p',
          { class: 'note', id: 'answer-hint' },
          t(
            '必填，最多 240 字。仅填写交付需求，请勿提供密码、私钥、助记词、验证码或会员码。',
            'Required, up to 240 characters. Only describe your request. Never share passwords, keys, seed phrases, verification codes or member codes.',
          ),
        ),
      ),
    box('row coupon', h('label', { for: 'coupon' }, icon('ticket'), t('优惠码', 'Coupon')), coupon),
    picker?.node,
    summary,
    note(
      picker
        ? t(
            '先核算总价，再确认下单。下单不会扣款，付款网络和币种将锁定。',
            'Check the total before confirming. Creating an order fixes its network and token without charging you.',
          )
        : t(
            '无需登录，下单不会扣款。使用优惠码时，先核算再确认下单。',
            'No login required. Creating an order does not charge you. With a coupon, review the total before ordering.',
          ),
    ),
    feedback,
    buy,
    add,
    add && addFeedback,
    receiptNotice(product.fulfillment === 'manual' || digital(product.fulfillment)),
  )
}

export function productPage({ shop, products }, id) {
  const product = products.find((item) => item.id === id)
  if (!product)
    return empty(
      'inbox',
      t('商品已下架或不存在', 'Item unavailable'),
      t('已下单可前往本机订单查看。', 'You can still check previous orders.'),
      link('/orders', 'btn', t('本机订单', 'Orders')),
    )
  const blocked = inTelegram()
  const unavailable = !shop.open || !maximum(product) || blocked
  return box(
    'detail',
    back(homePath, t('返回店铺', 'Back to store')),
    box(
      'split',
      box(
        'stack summary',
        productArt(product),
        box(
          'row',
          textBlock('span', 'category', product.category || t('数字商品', 'Digital item')),
          stockBadge(product, maximum(product) ? 'stock' : 'muted'),
        ),
        textBlock('h1', '', product.name),
        variants(product, products),
        product.description && textBlock('p', 'multiline description', product.description),
        notice(shop),
        contact(shop.support),
      ),
      box(
        'sheet stack purchase',
        box(
          'row',
          h('h2', {}, t('购买信息', 'Purchase details')),
          h('span', { class: 'product-delivery' }, deliveryLabel(product)),
        ),
        box('unit', productPrice(product.price), h('span', {}, t(' / 件', ' each'))),
        saleDetails(product.sale),
        tierList(product),
        homePath === '/en/' && note(digital(product.fulfillment)
          ? 'Orders and support requests use the original product name.'
          : 'Your cart, orders and support requests use the original product name.'),
        !shop.markets?.length && box('network', icon('stack'), 'BNB Smart Chain · BEP-20'),
        note(
          digitalNotice(product.fulfillment) ?? (product.fulfillment === 'manual'
            ? t(
                '请在截止前按订单准确付款。链上最终确认后，商家即可人工处理，无需等待归集。请稍后回到订单页查看交付内容。',
                'Pay the exact amount before the deadline. The seller can deliver after on-chain finality without waiting for a sweep. Return to your order for the result.',
              )
            : t(
                '请在截止前按订单准确付款。链上最终确认后即发货或启动采购，无需等待归集。',
                'Pay the exact total before the deadline. Delivery or procurement starts at on-chain finality, without waiting for funds to be swept.',
              )),
        ),
        unavailable
          ? box(
              'stack',
              warning(
                blocked
                  ? message({ code: 'telegram_blocked' })
                  : !shop.open
                    ? t('店铺已暂停接单。', 'Sales are paused.')
                    : product.fulfillment === 'api'
                      ? t('开通服务暂不可用，请稍后再试或联系店主。', 'Activation is unavailable. Try again later or contact the merchant.')
                      : t('该商品已售罄。', 'This item is sold out.'),
              ),
              retry(),
            )
          : checkout(product, shop.markets),
      ),
    ),
  )
}
