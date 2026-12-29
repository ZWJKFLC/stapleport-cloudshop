import { couponName, reportParams, requestReport, statuses, vip } from './reports-query.js'
import { couponSummary } from './reports-coupons.js'
import { marketName, marketSymbol, message, money, Problem, validId } from './values.js'
import {
  act, badge, banner, div, el, empty, field, fieldError, fold, form, heading,
  hint, label, link, panel, perform, read, row, stack, submit, titleBar, toast,
} from './ui.js'
import { stateBadge } from './orders.js'
import { ordersFile, saveOrders } from './reports-csv.js'
import { trend } from './reports-trend.js'
import { paymentChannels, productName, profitSummary } from './margin.js'
import { costSettings } from './costs.js'

export { reportParams }

const day = 86400000
const zone = 8 * 3600000
const localTime = (ms) => new Date(ms + zone).toISOString().slice(0, 16).replace('T', ' ')

function route(filters, changes = {}) {
  const params = firstPage(filters)
  for (const [name, value] of Object.entries(changes)) {
    if (value) params.set(name, value)
    else params.delete(name)
  }
  return '#reports?' + params
}

function search(ctx, filters, coupon, select) {
  const choices = [['', '全部商品'], ...ctx.data.products.map((p) => [p.id, productName(p)])]
  const codes = new Set((ctx.data.coupons ?? []).map((c) => c.code).filter((code) => !code.startsWith('!')))
  codes.add(vip)
  if (coupon) codes.add(coupon)
  const coupons = [['', '不限优惠码'], ...Array.from(codes, (code) => [code, couponName(code)])]
  const product = filters.get('product') || ''
  if (product && !choices.some(([id]) => id === product)) choices.push([product, product])
  const markets = ctx.data.paymentMarkets
  const active = filters.get('market') || ''
  const marketFilter = markets?.version > 0 && field('收款网络与币种', 'market', {
    choices: [['', '全部网络与币种'], ...markets.choices.map((market) => [market.id, marketName(market)])],
    value: active,
  })
  const today = localTime(Date.now()).slice(0, 10)
  const to = filters.get('to') || today
  const from = filters.get('from') || new Date(Date.parse(to) - day * 29).toISOString().slice(0, 10)
  const presets = [7, 30, 90].map((days) => {
    const from = new Date(Date.parse(today) - day * (days - 1)).toISOString().slice(0, 10)
    return link('近 ' + days + ' 天', route(filters, { from, to: today }), null, 'text-link')
  })
  return panel(
    form(
      'report-search',
      (target) => {
        const params = new URLSearchParams()
        for (const field of ['from', 'to', 'product', 'status']) {
          const value = read(target, field)
          if (value) params.set(field, value)
        }
        const market = marketFilter ? read(target, 'market') : active
        if (market) params.set('market', market)
        try {
          reportParams(params)
        } catch {
          return fieldError(target, '请核对起止日期，结束日期不能早于开始日期，最多查 366 天。')
        }
        return select(params, read(target, 'coupon'))
      },
      div(
        'report-search',
        field('开始日期', 'from', { type: 'date', required: true, value: from }),
        field('结束日期', 'to', { type: 'date', required: true, value: to }),
        field('商品', 'product', { choices, value: product }),
        field('订单状态', 'status', { choices: [...statuses], value: filters.get('status') || 'all' }),
        field('优惠码', 'coupon', { choices: coupons, value: coupon }),
        marketFilter || submit('查询', 'search'),
      ),
      div('spread', row(presets), row(
        link('重置筛选', '#reports', 'refresh', 'text-link'),
        marketFilter && submit('查询', 'search'),
      )),
    ),
    coupon && div(
      'spread',
      row(badge(couponName(coupon, '当前优惠码 · '), 'mint'), hint('仅本页有效，刷新后清除。')),
      act(coupon === vip ? '清除会员筛选' : '清除优惠码', 'close', () => select(firstPage(filters), ''), 'text-link'),
    ),
  )
}

function firstPage(filters) {
  const params = new URLSearchParams(filters)
  params.delete('cursor')
  return params
}

function metric(title, value, note) {
  return div('report-metric tight', hint(title), label(money(value, '')), hint(note))
}

function marketSummary(markets, totals, filters) {
  return [
    div('spread report-readout', label('成交额 ' + money(totals.sales)), hint(totals.verified + ' 笔成交 · ' + totals.quantity + ' 件')),
    hint('成交额、优惠和毛利按 USDT 标价计算。买家按相同面额付款，实际收款按网络与币种分列，不换汇。'),
    div('records', markets.map((item) => {
      const { market, orders, verified, netOrders } = item
      const value = (title, amount, note) => {
        const text = money(amount, marketSymbol(market))
        const figure = el('strong', { class: text.length > 11 && 'margin-long' }, text)
        return div('report-metric tight', hint(title), figure, note && hint(note))
      }
      return el(
        'div',
        { class: 'record tight', 'data-market': market.id },
        div(
          'spread',
          link(marketName(market), route(filters, { market: market.id }), null, 'text-link'),
          hint('链 ID ' + market.chainId + ' · 核收 ' + verified + ' / ' + orders + ' 笔'),
          hint('成交额 ' + money(item.sales)),
        ),
        div(
          'report-metrics margin-metrics',
          value('买家实付', item.received),
          value('已归集', item.swept),
          value('待归集', item.unswept),
          value('钱包到账净额', item.net, netOrders ? '可核实 ' + netOrders + ' 笔' : '暂无单笔净额'),
        ),
      )
    })),
    filters.has('market') && link('查看全部网络与币种', route(filters, { market: null }), 'back', 'text-link'),
  ]
}

function recap(totals, filters, markets) {
  const { orders, verified, sales, quantity, netOrders, delivered, manualPending, review } = totals
  const quotes = totals.quotedCosts.map((q) => money(q.amount, q.currency))
  return panel(
    heading('收款与交付', badge((markets ? '' : 'USDT · ') + orders + ' 笔零售订单', 'mint')),
    markets ? marketSummary(markets, totals, filters) : div(
      'report-metrics',
      metric('成交额', sales, verified + ' 笔成交 · ' + quantity + ' 件'),
      metric('买家实付', totals.received, '含少付及追加付款'),
      metric('已归集', totals.swept, '核收订单的转出总额'),
      metric('钱包到账净额', totals.net, netOrders ? '仅含可核实的 ' + netOrders + ' 笔' : '暂无可核实的单笔净额'),
    ),
    div(
      'spread',
      row(
        link('已交付 ' + delivered, route(filters, { status: 'delivered' }), null, 'text-link'),
        link('待人工交付 ' + manualPending, route(filters, { status: 'manual' }), null, 'text-link'),
        !!totals.apiPending && link('接口待处理 ' + totals.apiPending, route(filters, { status: 'api' }), null, 'text-link'),
        link('待复核 ' + review, route(filters, { status: 'review' }), null, 'text-link'),
      ),
      hint('成交订单优惠合计 ' + money(totals.discount)),
    ),
    quotes.length > 0 && hint('已成交订单的上游报价合计（按原币种） · ' + quotes.join(' / ')),
    fold(
      '这些数字怎么算？',
      hint('按下单日统计当前状态。成交额只计已核收订单的优惠后金额，未扣成本及费用。'),
      hint('实付按订单地址累计收到的款项计算。钱包到账净额只合计能够逐单核实的金额，无法分摊时留空。'),
      markets && hint('实付含少付和追加付款。已归集和待归集只计已核收订单，分别显示转出总额和订单地址剩余余额。'),
      hint('上游报价取自下单时的商品资料。实际扣款请核对供应商账单，不同币种分别统计。'),
    ),
  )
}

function productSummary(products, filters, carts) {
  const records = products.map((p) =>
    el(
      'a',
      { class: 'report-product', href: route(filters, { product: validId(p.productId) }) },
      div('tight', label(productName(p)), hint(p.productId.slice(-8))),
      el('span', {}, p.verified + ' / ' + p.orders),
      el('span', {}, p.quantity),
      label(money(p.sales, '')),
    ),
  )
  return panel(
    heading('按商品汇总', hint('按成交额排序 · 点击商品筛选')),
    carts > 0 && hint('购物车按商品拆分。优惠码或会员减免按阶梯优惠后的小计占比分摊，尾差按下单顺序逐行补齐。'),
    div(
      'records',
      div(
        'report-product muted',
        ['商品', '成交 / 订单', '成交件数', '成交额 (USDT)'].map((name) => el('span', {}, name)),
      ),
      records.slice(0, 8),
    ),
    records.length > 8 && fold('其余 ' + (records.length - 8) + ' 款商品', div('records', records.slice(8))),
  )
}

function cartLines(lines, coupon) {
  const share = coupon === vip ? '分摊会员减免 ' : '分摊券额 '
  return div(
    'report-cart tight',
    lines.map((line) => div(
      'spread',
      label(productName(line) + ' × ' + line.quantity),
      row(
        line.tierDiscount !== '0' && hint('阶梯减免 ' + money(line.tierDiscount)),
        line.couponDiscount !== '0' && hint(share + money(line.couponDiscount)),
        label('应付 ' + money(line.amount)),
      ),
    )),
  )
}

function rows(report, filters) {
  const { orders, offset, next, previous } = report
  const first = route(filters)
  return panel(
    heading(
      '订单明细',
      hint(orders.length ? (offset + 1) + '–' + (offset + orders.length) + ' / ' + report.totals.orders + ' 笔' : ''),
    ),
    orders.length
      ? div(
          'records',
          orders.map((o) =>
            el(
              'a',
              { class: 'report-order', href: '#orders/' + validId(o.id) },
              div(
                'tight',
                label(o.lines ? o.name + ' · 共 ' + o.quantity + ' 件' : productName(o) + ' × ' + o.quantity),
                o.market && hint(marketName(o.market) + ' · 链 ID ' + o.market.chainId),
                o.coupon && hint(couponName(o.coupon, '优惠码 ') + ' · 减免 ' + money(o.couponDiscount)),
                hint(localTime(o.createdAt)),
                hint(o.id),
              ),
              row(o.manualPending ? badge('待人工交付', 'amber') :
                o.fulfillment === 'api' && o.state === 'paid' ? badge('接口待处理', 'amber') : stateBadge(o.state)),
              div('tight', hint('实付 (' + marketSymbol(o.market) + ')'), label(money(o.received, ''))),
              div('tight', hint('成交额 (USDT)'), label(money(o.sales, ''))),
              div('tight', hint('钱包净额 (' + marketSymbol(o.market) + ')'), label(money(o.net, ''))),
              o.lines && cartLines(o.lines, o.coupon),
            ),
          ),
        )
      : empty('receipt', '本页已无订单', '请回到首页查看最新记录。'),
    (next || filters.has('cursor')) &&
      div(
        'row end',
        previous && link('回到首页', first, null, 'button quiet'),
        filters.has('cursor') && link('上一页', previous ? route(filters, { cursor: previous }) : first, 'back'),
        next && link('下一页', route(filters, { cursor: next }), 'right'),
      ),
  )
}

function download(ctx, filters, count, coupon, costs) {
  const progress = el('small', { class: 'muted', role: 'status' })
  const button = act('导出订单 CSV', 'receipt', async () => {
    try {
      const file = await ordersFile(filters, count, (done) => {
        if (!button.isConnected) throw new Problem('conflict')
        progress.textContent = '已读取 ' + done + ' / ' + count + ' 笔'
      }, coupon)
      saveOrders(file, filters)
      toast('已生成 ' + count + ' 笔订单明细')
    } catch (error) {
      if (!button.isConnected) return
      if (error.status === 401) return ctx.sync()
      const changed = '导出期间订单列表有变化或明细不完整，请刷新报表后重新导出。'
      toast(error.code === 'conflict' ? changed : message(error), 'bad')
    } finally {
      progress.textContent = ''
    }
  })
  return div('tight report-download', row(costs, progress, button), hint('按导出时的状态分批读取，期间数据可能变化。'))
}

async function reportView(context, input, coupon, select) {
  const costs = costSettings(context)
  const title = (action) => titleBar('经营报表', '按下单时间统计，使用北京时间（UTC+8）。不含预存充值和批发单。', action)
  let filters = new URLSearchParams()
  let result
  try {
    filters = reportParams(input)
    result = await requestReport(filters, coupon)
  } catch (error) {
    if (error.code !== 'report_limit' && error.code !== 'bad_request') throw error
    const notice = error.code === 'report_limit'
      ? '超过 5,000 笔订单，请缩短日期范围或增加筛选条件。'
      : '筛选条件无效，请核对日期、商品和收款选项后重新查询。一次最多查 366 天。'
    return stack(title(costs.open), costs.content, search(context, filters, coupon, select), banner(notice))
  }
  filters.set('from', result.filters.from)
  filters.set('to', result.filters.to)
  const count = result.totals.orders
  const details = count > 0 && rows(result, filters)
  if (details && filters.has('cursor')) {
    requestAnimationFrame(() => {
      if (details.isConnected) details.scrollIntoView({ block: 'start' })
    })
  }
  return stack(
    title(count > 0 ? download(context, filters, count, coupon, costs.open) : costs.open),
    costs.content,
    search(context, filters, coupon, select),
    count
      ? [
          result.cartOrders > 0 && banner(
            '含 ' + result.cartOrders + ' 笔购物车订单。按商品筛选时，报表和导出保留包含该商品的整单。',
            'neutral',
          ),
          recap(result.totals, filters, result.markets),
          paymentChannels(result.channels, filters),
          profitSummary(result.profit, filters, (p) => route(filters, { product: validId(p.productId) })),
          result.totals.verified > 0
            ? trend(result.trend)
            : panel(heading('销售趋势'), hint('所选订单均未核收，成交额为 0 USDT。')),
          couponSummary(result.coupons, coupon, (code) => select(firstPage(filters), code, true)),
          productSummary(result.products, filters, result.cartOrders),
          details,
        ]
      : panel(empty('receipt', '暂无符合条件的零售订单', '可调整日期范围、商品、订单状态或优惠码。')),
  )
}

export async function reports(context, id, action) {
  if (id || action) throw new Problem('not_found')
  const view = stack()
  async function select(params, coupon, details = false) {
    if (!coupon) return context.go(params.size ? 'reports?' + params : 'reports')
    let next
    try {
      next = await reportView(context, params, coupon, select)
    } catch (error) {
      if (error.status === 401) return context.sync()
      throw error
    }
    if (!view.isConnected) return
    next.addEventListener('click', (event) => {
      const target = event.target.closest('a[href^="#reports"]')
      if (!target) return
      event.preventDefault()
      const query = target.hash.split('?')[1]
      perform(target, () => select(new URLSearchParams(query), query ? coupon : ''))
    })
    view.replaceChildren(next)
    const target = details && next.querySelector('.report-order')?.closest('.panel')
    if (!params.has('cursor')) (target || next).scrollIntoView({ block: 'start' })
  }
  view.replaceChildren(await reportView(context, context.params, '', select))
  return view
}
