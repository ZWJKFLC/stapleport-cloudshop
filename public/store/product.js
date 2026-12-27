import {
  h,
  t,
  box,
  icon,
  link,
  empty,
  note,
  textBlock,
  price,
  message,
  warning,
  back,
  contact,
  retry,
  dateText,
} from './ui.js'
import { maximum, subtotal, inTelegram } from './model.js'
import { placeOrder, unfinished } from './receipts.js'
import { cover } from './art.js'
import { stockLabel, notice } from './catalog.js'

function checkout(product) {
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
    placeholder: t('选填', 'Optional'),
    autocapitalize: 'characters',
  })
  const summary = box('row subtotal')
  const feedback = box('feedback')
  const buy = h('button', { type: 'submit', class: 'btn primary full', 'data-testid': 'web-code-buy' })
  const confirm = h('input', { type: 'checkbox' })
  let busy = false
  let stale = false
  function update() {
    const n = quantity.valueAsNumber
    const valid = Number.isInteger(n) && n >= 1 && n <= max
    const total = valid ? subtotal(product.price, n) : null
    const discount = coupon.value.trim() !== ''
    summary.replaceChildren(
      h('span', {}, discount ? t('优惠前小计', 'Before discount') : t('商品小计', 'Subtotal')),
      total ? price(total) : '—',
    )
    decrease.disabled = busy || n <= 1 || !Number.isFinite(n)
    increase.disabled = busy || n >= max || !Number.isFinite(n)
    quantity.disabled = busy || max === 1
    coupon.disabled = busy
    confirm.disabled = busy
    buy.disabled = busy || stale || !total || (!!previous?.id && !confirm.checked)
    const action = previous?.id
      ? t('另建一笔订单', 'Create another order')
      : previous
        ? t('找回或继续下单', 'Recover or continue')
        : t('创建订单', 'Create order')
    buy.replaceChildren(busy ? t('正在核对订单…', 'Checking order…') : action, icon('arrow'))
  }
  decrease.addEventListener('click', () => {
    quantity.stepDown()
    update()
  })
  increase.addEventListener('click', () => {
    quantity.stepUp()
    update()
  })
  quantity.addEventListener('input', update)
  coupon.addEventListener('input', update)
  confirm.addEventListener('change', update)

  async function submit(event) {
    event.preventDefault()
    if (buy.disabled || busy) return
    const code = coupon.value.trim().toUpperCase()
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
    try {
      const order = await placeOrder(
        {
          productId: product.id,
          quantity: quantity.valueAsNumber,
          price: product.price,
          coupon: code,
        },
        previous?.id,
      )
      location.assign('/order/' + order.id)
    } catch (error) {
      stale = ['not_found', 'price_changed', 'out_of_stock', 'shop_paused', 'telegram_blocked'].includes(
        error.code,
      )
      feedback.replaceChildren(warning(message(error)))
      if (stale) feedback.append(retry())
      else if (!['invalid_coupon', 'bad_request'].includes(error.code)) {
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
    box(
      'row',
      h('label', { for: 'quantity' }, t('数量', 'Quantity')),
      box('stepper', decrease, quantity, increase),
    ),
    box('row coupon', h('label', { for: 'coupon' }, icon('ticket'), t('优惠码', 'Coupon')), coupon),
    summary,
    note(
      t(
        '无需登录，下单不会扣款。请在付款页核对优惠和应付金额。',
        'No login required. Creating an order does not charge you. Check the discount and final total before paying.',
      ),
    ),
    feedback,
    buy,
    box(
      'receipt-note',
      icon('safe'),
      box(
        '',
        h(
          'strong',
          {},
          t('下单后 7 天内可在原浏览器取码', 'Retrieve codes here for 7 days from order creation'),
        ),
        note(
          t(
            '请勿使用无痕模式或清除网站数据。付款前请保存商家售后方式。',
            'Avoid private browsing and clearing site data. Save the support contact before paying.',
          ),
        ),
      ),
    ),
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
    back('/', t('返回店铺', 'Back to store')),
    box(
      'split',
      box(
        'stack summary',
        box('art-frame', cover(product.id)),
        box(
          'row',
          textBlock('span', 'category', product.category || t('数字商品', 'Digital item')),
          h('span', { class: maximum(product) ? 'stock' : 'muted' }, stockLabel(product)),
        ),
        textBlock('h1', '', product.name),
        product.description && textBlock('p', 'multiline description', product.description),
        notice(shop),
        contact(shop.support),
      ),
      box(
        'sheet stack purchase',
        h('h2', {}, t('购买信息', 'Purchase details')),
        box('unit', price(product.price), h('span', {}, t(' / 件', ' each'))),
        box('network', icon('stack'), 'BNB Smart Chain · BEP-20'),
        note(
          t(
            '有效期内精确足额支付 USDT，链上最终确认后即发货或启动采购，无需等待归集。',
            'Pay the exact USDT total within the payment window. Delivery or procurement starts at on-chain finality, without waiting for funds to be swept.',
          ),
        ),
        unavailable
          ? box(
              'stack',
              warning(
                blocked
                  ? message({ code: 'telegram_blocked' })
                  : !shop.open
                    ? t('店铺已暂停接单。', 'Sales are paused.')
                    : t('该商品已售罄。', 'This item is sold out.'),
              ),
              retry(),
            )
          : checkout(product),
      ),
    ),
  )
}
