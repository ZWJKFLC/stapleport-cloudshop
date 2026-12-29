import { api } from './api.js'
import { buyerRequirements } from './manual-fields.js'
import { BSC_USDT, knownMarket } from './sweep-markets.js'
import {
  adminKey,
  idPattern,
  marketName,
  marketSymbol,
  modeNames,
  money,
  Problem,
  required,
  timestamp,
  validId,
  validateCodes,
} from './values.js'
import {
  act,
  badge,
  banner,
  code,
  control,
  decision,
  div,
  el,
  empty,
  facts,
  field,
  fold,
  form,
  heading,
  hint,
  icon,
  keyField,
  label,
  link,
  panel,
  read,
  row,
  secretAttrs,
  stack,
  submit,
  summary,
  titleBar,
} from './ui.js'
import { sourceLabel } from './products.js'

const states = new Map(
  Object.entries({
    creating: ['创建中'],
    pending: ['待付款'],
    partial: ['部分付款', 'amber'],
    confirming: ['确认中'],
    paid: ['已核收', 'mint'],
    procuring: ['采购中'],
    delivered: ['已交付', 'mint'],
    expired: ['已过期'],
    review: ['待复核', 'amber'],
  }),
)
const tickets = new Map(Object.entries({ open: '待回复', replied: '已回复', closed: '已关闭' }))
const settlements = new Map(
  Object.entries({ unpaid: '尚未核收', unswept: '待归集', partial: '部分归集', swept: '已归集' }),
)
const roles = new Map(Object.entries({ buyer: '买家', merchant: '商家', system: '系统' }))
const reasons = new Map(
  Object.entries({
    overpaid: '实收超过应付金额，请核对多付部分。',
    underpaid: '付款不足，已过付款期限。',
    late_payment: '付款超时，请核对到账记录。',
    deadline_unverified: '无法确认付款是否在期限内到账，请核对链上记录。',
    not_issued: '未能在付款期限内生成订单地址。',
    payment_review: '付款记录需人工核对。',
    payment_unavailable: '暂时无法核验付款，请稍后复查原单。',
    expiry_conflict: '付款期限与到账记录不一致，请核对。',
    additional_payment: '订单足额后又有款项到账。请核对追加款，不会重复发货。',
    sweep_unavailable: '暂时无法核对归集进度，交付不受影响。请稍后补查。',
    receipt_pending: '订单地址已归集，正在补查托管回执。暂不计入已知钱包净额。',
    receipt_missing: '订单地址已归集，暂时没有可核实的托管回执。可稍后点「补查状态」。',
    invalid_receipt: '收款回执无法验证。',
    invalid_evidence: '链上凭据无法验证。',
    order_mismatch: '回执与原订单信息不一致。',
    inconsistent_amount: '不同收款记录的金额不一致。',
    unverified_payment: '未能在期限内核实付款。',
    receipt_conflict: '确认记录与已有支付凭据不一致，请核实原单。',
    payment_conflict: '收款信息不一致，已停止自动交付。',
    policy_rejected: '超出商家授权条件或名额用尽，请核对限额归集授权。',
    policy_inactive: '授权已暂停或失效，请核对限额归集授权。',
    policy_changed: '授权或费用规则已变更，请重新查询限额归集授权。',
    policy_superseded: '原归集已被替代，请按原链记录人工复核，勿重复发卡或归集。',
    duplicate_code: '上游发来的卡密重复，请联系供应商。',
    supplier_mismatch: '上游采购记录与本单不一致，请先查单。',
    amount_mismatch: '上游实际金额与供货报价不符，请先核对扣款记录。',
    item_mismatch: '上游商品、规格或数量有误，请核对采购单。',
    unexpected_order_status: '上游采购状态异常，请联系供应商核实。',
    payment_failed: '上游扣款失败，请先核对余额与采购记录。',
    sku_unavailable: '上游规格已不可用。',
    product_unavailable: '上游商品已不可用。',
    balance_unknown: '无法核实供应商余额，请向上游确认。',
    supplier_auth_failed: '上游认证失败，请联系供应商核对授权。',
    supplier_timeout: '供应商未及时回应，请稍后复查原单。',
    supplier_unavailable: '暂时无法连接上游，请稍后复查原单。',
    confirmation_timeout: '链上确认超时，需核实实际收款。',
    awaiting_finality: '等待链上确认。',
    purchase_uncertain: '采购结果不明，请向上游查单，避免重复采购或发货。',
    insufficient_balance: '供应商预存余额不足。',
    insufficient_stock: '供应商库存不足。',
    price_changed: '上游报价已变化。',
    currency_mismatch: '上游结算币种已变化。',
    supplier_refund: '上游已退款或发生部分退款，请核对。',
    supplier_canceled: '上游取消了采购单。',
    invalid_delivery: '上游返回的交付内容未通过校验。',
    supplier_precheck_failed: '上游采购前检查未通过。',
    supplier_lookup: '等待上游返回采购结果，请勿重复下单。',
    supplier_review: '采购结果需人工核实，请先向供应商查单。',
    supplier_lookup_failed: '暂时无法向上游查单。',
  }),
)

export function stateBadge(state) {
  return badge(...(states.get(state) || ['待核对', 'amber']))
}

function ticketBadge(status) {
  return status && badge(tickets.get(status) || '工单', status === 'open' ? 'amber' : '')
}

const methods = { manual: '人工交付', file: '文件下载', content: '付费内容', api: '接口交付' }
const apiStates = { pending: '接口待处理', retrying: '接口处理中', attention: '接口待核对', delivered: '接口已交付' }
const apiIssues = {
  configuration: '接口地址或密钥已变更。请恢复原订单使用的配置，再核对商家系统。',
  invalid_order: '订单信息不完整。请先核对商品编码和买家需求。',
  expired: '订单已超过买家查单期限，已停止调用接口。',
  unavailable: '接口暂未返回可确认的结果。对方可能已完成发放。',
  rejected: '商家接口拒绝了这笔请求。请核对商品编码、商家日志和验签配置。',
  invalid_response: '商家接口的回执格式或订单号不符。请先核对实际发放记录。',
  retry_limit: '已达到自动尝试次数上限。请在商家系统核对发放记录。',
}

function orderBadge(order) {
  if (order.deliveryExpired) return badge('查单已到期', 'amber')
  if (order.fulfillment === 'api' && order.state === 'paid')
    return badge(apiStates[order.apiStatus] ?? '接口待处理', 'amber')
  return order.fulfillment === 'manual' && order.state === 'paid'
    ? badge('待人工交付', 'amber')
    : stateBadge(order.state)
}

export function orderRows(orders, suffix = '') {
  if (!orders.length) return empty('receipt', '暂无订单', '有符合条件的订单后会显示在这里。')
  return div(
    'records',
    orders.map((order) =>
      el(
        'a',
        { class: 'order-item', href: '#orders/' + validId(order.id) + suffix },
        div(
          'tight',
          label(order.name + (order.variant ? ' · ' + order.variant : '') +
            (order.source === 'deposit' ? '' : ' × ' + order.quantity)),
          hint(code(order.id)),
          order.market && hint(el('bdi', { class: 'mono', title: order.market.token }, '合约 ' + order.market.token)),
        ),
        div(
          'tight',
          label(money(order.amount, marketSymbol(order.market))),
          order.market && hint(order.market.network + ' · ' + order.market.chainId),
          hint(timestamp(order.createdAt)),
          order.settlement && hint(settlements.get(order.settlement) ?? '归集待核实'),
        ),
        row(orderBadge(order), ticketBadge(order.ticketStatus)),
        icon('right'),
      ),
    ),
  )
}

const filters = new Map([
  ['all', '全部订单'],
  ['pending', '处理中'],
  ['manual', '待人工交付'],
  ['api', '接口待处理'],
  ['review', '待复核'],
  ['tickets', '工单'],
])
const searchable = (value) =>
  idPattern.test(value) && !/^(?:admin_|shop_|wc_|dealer_|(?:0x)?[a-f0-9]{64}$)/.test(value)

export async function ordersPage(ctx, id) {
  const selected = ctx.params.get('filter')
  const filter = filters.has(selected) ? selected : 'all'
  const params = new URLSearchParams({ filter })
  const query = ctx.params.get('q')
  if (query && searchable(query)) params.set('q', query)
  const cursor = ctx.params.get('cursor')
  if (cursor && cursor.length <= 512) params.set('cursor', cursor)
  if (id) {
    const { order } = await api('/orders/' + validId(id))
    return orderDetail(ctx, order, '#orders?' + params)
  }
  const { orders, next } = await api('/orders?' + params)
  const search = form(
    'order-search',
    (target) => {
      const value = read(target, 'q')
      if (value && !searchable(value)) throw new Problem('not_found')
      const p = new URLSearchParams({ filter })
      if (value) p.set('q', value)
      ctx.go('orders?' + p)
    },
    div(
      'search-form',
      el('input', {
        type: 'search',
        name: 'q',
        value: params.get('q') ?? '',
        maxlength: 128,
        'aria-label': '订单号',
        placeholder: '按完整订单号查找',
      }),
      submit('查找', 'search', ''),
      query && link('清除', '#orders?filter=' + filter, null, 'button quiet'),
    ),
  )
  const menu = el(
    'nav',
    { class: 'filters-nav', 'aria-label': '订单筛选' },
    Array.from(filters, ([key, text]) =>
      el('a', { href: '#orders?filter=' + key, 'aria-current': filter === key ? 'page' : null }, text),
    ),
  )
  const first = new URLSearchParams(params)
  first.delete('cursor')
  const following = new URLSearchParams(first)
  if (next) following.set('cursor', next)
  return stack(
    titleBar('订单与工单', '按本地时间显示，打开订单可核对支付、采购和售后记录。'),
    panel(
      div('spread', menu, search),
      orderRows(orders, '?' + params),
      (cursor || next) &&
        div(
          'row end',
          cursor && link('回到首页', '#orders?' + first, 'back'),
          next && link('下一页', '#orders?' + following, 'right'),
        ),
    ),
  )
}

function heldPayment(order) {
  const hold = order.collectionHold
  const market = Object.hasOwn(order, 'market') ? knownMarket(order.market) : BSC_USDT
  if (!market || typeof hold.expired !== 'boolean' || hold.treasury !== order.treasury ||
      (hold.verified !== undefined && typeof hold.verified !== 'boolean') ||
      !/^0x[\da-f]{40}$/i.test(order.treasury) || !/^0x[\da-f]{40}$/i.test(order.address) ||
      !/^[\da-f]{32}$/.test(hold.channel) || !/^0x[\da-f]{64}$/.test(hold.path))
    return banner('归集核账信息不完整，请先核对原订单和链上记录，勿重复发卡或归集。')
  return stack(
    banner(hold.verified === false
      ? '尚未核收，请按原链记录核对迟付、少付或多付并联系买家处理，勿重复采购或归集。'
      : hold.expired
        ? '已核收但未交付，已超过 7 天交付期，不会自动归集。请在原链核对订单地址款项，联系买家人工处理退款，勿重复发卡或归集。'
        : '本单已核收，交付前不会自动归集。请先核对交付和采购记录，勿重复发卡或归集。'),
    heading('原链核账', badge('只读')),
    facts(
      summary('付款网络', marketName(market) + ' · 链 ID ' + market.chainId),
      summary('代币合约', code(market.token)),
      summary('订单地址', code(order.address)),
      summary('原收款钱包', code(hold.treasury)),
      summary('通道编号', code(hold.channel)),
      summary('通道路径', code(hold.path)),
    ),
  )
}

function orderDetail(ctx, order, back) {
  const path = '/orders/' + validId(order.id)
  const deposit = order.source === 'deposit'
  const manual = order.fulfillment === 'manual'
  const external = order.fulfillment === 'api'
  const upstream = order.source === 'peer' || order.source === 'dujiao'
  const { market } = order
  const payment = (value) => money(value, marketSymbol(market))
  const refresh = act('补查状态', 'refresh', async () => {
    await api(path + '/refresh', {})
    await ctx.sync(undefined, '已补查原订单')
  })
  return stack(
    row(link('返回订单', back, 'back', 'button compact quiet')),
    titleBar(order.name, code(order.id), row(orderBadge(order), refresh)),
    order.reason &&
      banner(
        reasons.get(order.reason) || '请核对原订单的付款与交付记录。',
        order.state === 'confirming' ? 'neutral' : 'warn',
      ),
    div(
      'duo align-top',
      stack(
        panel(
          heading('收款记录', badge(marketName(market))),
          facts(
            market && summary('付款网络', market.network + ' · 链 ID ' + market.chainId),
            market && summary('代币合约', code(market.token)),
            !deposit && summary(order.items ? '原价合计' : '商品单价', money(order.price)),
            order.tierDiscount && order.tierDiscount !== '0' && summary('阶梯优惠', money(order.tierDiscount)),
            order.couponDiscount && order.couponDiscount !== '0' && summary('优惠码减免', money(order.couponDiscount)),
            summary('应付', payment(order.amount)),
            summary(market ? '累计到账' : '已核实', payment(order.received)),
            market && order.accepted != null && summary('已核收', payment(order.accepted)),
            summary('收款方案', modeNames.get(order.paymentMode) || '—'),
            summary('下单时间', timestamp(order.createdAt)),
            summary('付款截止', timestamp(order.expiresAt)),
            summary('订单地址', code(order.address)),
            summary('确认区块', code(order.block)),
            summary('区块哈希', code(order.blockHash)),
          ),
          market && marketSymbol(market) !== 'USDT' &&
            hint('商品与优惠按 USDT 标价，买家按相同面额支付 ' + marketSymbol(market) + '，不自动兑换。'),
          hint('补查仅核对原支付或已知采购单，不会再次下单。'),
        ),
        panel(
          heading(
            '资金归集',
            badge(settlements.get(order.settlement) ?? '待核实', order.settlement === 'swept' ? 'mint' : ''),
          ),
          facts(
            summary('已归集', payment(order.swept)),
            summary('归集净额', payment(order.net)),
            Object.hasOwn(order, 'fee') && summary('已核实归集费', payment(order.fee)),
            summary('收款钱包', code(order.treasury)),
            summary('归集交易', code(order.tx)),
          ),
          order.collectionHold ? heldPayment(order) : [
            hint('交付无需等待归集。未能单独核实的净额、费用和归集交易显示为横线。'),
            link('前往资金归集', '#sweep', 'right', 'text-link'),
          ],
        ),
      ),
      stack(
        panel(
          heading(deposit ? '预存记录' : '交付记录', badge(methods[order.fulfillment] ?? sourceLabel(order.source))),
          facts(
            order.variant && summary('规格', order.variant),
            !deposit && summary('数量', order.quantity),
            methods[order.fulfillment] && summary('买家查单截止', timestamp(order.createdAt + 7 * 86400000)),
            external && summary('接口商品编码', code(order.apiSku)),
            external && order.apiStatus && summary('接口请求次数', String(order.apiAttempts)),
            external && !!order.apiNext && summary('下一次检查', timestamp(order.apiNext)),
            deposit && summary('分销商 ID', code(order.dealerId)),
            deposit && summary('计入余额', order.state === 'delivered' ? money(order.amount) : '待确认'),
            upstream && summary('供应商 ID', code(order.supplierId)),
            upstream && summary('上游成本', money(order.cost, order.currency)),
            upstream && summary('上游单号', code(order.remoteId || '—')),
          ),
          order.items && stack(
            heading('合单商品', badge(order.items.length + ' 款')),
            facts(...order.items.map((item) => summary(
              item.name + (item.variant ? ' · ' + item.variant : '') + ' × ' + item.quantity,
              money(item.amount),
            ))),
            hint('各项为阶梯优惠后的小计，整单优惠码减免另计。'),
          ),
          (manual || external) && buyerRequirements(order),
          external && order.apiIssue && banner(apiIssues[order.apiIssue] ?? '请在商家系统核对原订单。', 'warn'),
          external && order.state === 'paid' && order.apiStatus === 'attention' && !order.deliveryExpired &&
            retryApi(ctx, order, path),
          order.deliveryExpired && !order.collectionHold &&
            banner('买家查单权限已到期，无法再从订单页取回交付内容。请核对原订单并另行处理售后。', 'warn'),
          order.canDeliver === true && order.collectionHold?.verified !== false &&
            (!order.collectionHold || order.collectionHold.expired === false) &&
            (manual ? sendService(ctx, order, path) : manualDelivery(ctx, order, path)),
        ),
        !deposit && ticketPanel(ctx, order.ticket, path, order.ticketExpired),
      ),
    ),
  )
}

function retryApi(ctx, order, path) {
  return form(
    'retry-api',
    async (target) => {
      const key = adminKey(read(target, 'key'))
      control(target, 'key').value = ''
      if (!(await decision(
        '已核对商家系统的原订单？',
        stack(order.name, code(order.id), hint('请确认接口按此订单号去重。重复请求可能导致重复充值或延长会员时间。')),
        '用原订单号重试',
      ))) return
      const result = await api(path + '/retry-api', { key })
      await ctx.sync(undefined, result.apiStatus === 'delivered' ? '已收到交付回执' : '请查看最新接口状态')
    },
    hint('核对发放记录后，可向原接口重新请求一次。商家系统应对同一订单返回首次结果。'),
    keyField(),
    submit('重试接口交付', 'refresh'),
  )
}

function sendService(ctx, order, path) {
  return form(
    'service-delivery',
    async (target) => {
      const content = required(read(target, 'content'))
      const key = adminKey(read(target, 'key'))
      control(target, 'key').value = ''
      if (!(await decision(
        '确认交付这笔订单？',
        stack(order.name, code(order.id), hint('请核对买家需求和交付内容。发送后买家可在查单页查看，无法撤回。')),
        '确认交付',
      ))) return
      await api(path + '/deliver', { content, key })
      control(target, 'content').value = ''
      await ctx.sync(undefined, '已向买家交付')
    },
    field('交付内容', 'content', {
      rows: 6,
      required: true,
      maxlength: 2000,
      autocomplete: 'off',
      spellcheck: false,
      placeholder: '填写服务结果或使用方法。请勿索取密码、私钥或验证码。',
    }),
    keyField(),
    submit('交付给买家', 'send'),
  )
}

function manualDelivery(ctx, order, path) {
  return fold(
    '人工补发一条卡密',
    banner('请先核实已收款、上游未交付，且没有在途采购。补发后买家即可取码。'),
    form(
      'deliver',
      async (target) => {
        const [value] = validateCodes(read(target, 'code'), true).codes
        const key = adminKey(read(target, 'key'))
        control(target, 'key').value = ''
        if (
          !(await decision(
            '确认人工补发？',
            stack(order.name, code(order.id), hint('买家将能查看这条卡密，操作无法撤销。')),
            '确认补发',
          ))
        )
          return
        control(target, 'code').value = ''
        await api(path + '/deliver', { code: value, key })
        await ctx.sync(undefined, '已补发卡密')
      },
      field('待补发卡密', 'code', { ...secretAttrs, maxlength: 500 }),
      keyField(),
      submit('人工补发', 'send', 'danger'),
    ),
  )
}

function ticketPanel(ctx, ticket, path, expired) {
  if (!ticket) return panel(heading('售后工单'), empty('support', '暂无工单', '买家可从原订单联系你。'))
  const close = act(
    '关闭工单',
    'check',
    async () => {
      const consequence = expired ? '买家查单已到期，关单前请核实处理结果。' : '买家可在原订单内再次追问。'
      if (!(await decision('关闭工单？', consequence, '确认关闭'))) return
      await api(path + '/ticket', { close: true })
      await ctx.sync(undefined, '工单已关闭')
    },
    'quiet',
  )
  const thread = div(
    'thread',
    ticket.messages.map((item) =>
      div(
        item.role === 'merchant' ? 'msg outgoing' : 'msg',
        hint((roles.get(item.role) ?? '消息') + ' · ' + timestamp(item.createdAt)),
        el('p', {}, item.body),
      ),
    ),
  )
  const reply = form(
    'reply',
    async (target) => {
      await api(path + '/ticket', { body: required(read(target, 'body')) })
      await ctx.sync(undefined, '已回复买家')
    },
    field('回复买家', 'body', {
      required: true,
      maxlength: 800,
      rows: 4,
      placeholder: '请输入处理建议，请勿发送钥匙或卡密',
    }),
    row(submit('发送回复', 'send'), close),
  )
  return panel(
    heading('售后工单', ticketBadge(ticket.status)),
    thread,
    expired ? stack(
      hint('买家查单权限已到期，无法从本页回复。请另行跟进售后。'),
      ticket.status !== 'closed' && close,
    ) : ticket.status !== 'closed' ? reply : hint('买家再次追问后可继续处理。'),
  )
}
