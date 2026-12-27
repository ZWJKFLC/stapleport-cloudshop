import { modeNames, money, Problem } from './values.js'
import { act, badge, div, el, fold, heading, hint, label, panel, row, toast } from './ui.js'

export function productName(item) {
  const parts = item.name.split(' · ')
  const options = [item.group, item.variant].filter((part) => part && !parts.includes(part))
  return [item.name, ...options].join(' · ')
}

function stage(title, count, total) {
  const percent = Math.round(count * 10000 / total) / 100 + '%'
  return div(
    'tight margin-stage',
    hint(title),
    label(count),
    el('progress', { max: total, value: count, 'aria-hidden': 'true' }),
    hint(percent),
  )
}

export function paymentChannels(channels, filters) {
  if (!channels?.length) return null
  const status = filters.get('status')
  return panel(
    heading('付款转化', hint('占比按各收款方式的下单笔数计算')),
    div('records', channels.map((c) =>
      el('div', { class: 'margin-channel record', 'data-mode': c.mode },
        div('tight', label(modeNames.get(c.mode)), hint('成交额 ' + money(c.sales))),
        stage('下单', c.orders, c.orders),
        stage('发地址', c.issued, c.orders),
        stage('核收', c.verified, c.orders),
        stage('交付', c.delivered, c.orders),
      ),
    )),
    hint('只统计当前筛选内的订单。发地址表示已分配收款地址，成交额只计已核收的订单。'),
    status && status !== 'all' && row(badge('已筛选订单状态', 'amber'), hint('查看整体转化请选「全部状态」。')),
  )
}

function csvText(value) {
  const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
  const prefix = /^\s*[=+@\-−]/u.test(text.normalize('NFKC')) ? "'" : ''
  return '"' + prefix + text.replaceAll('"', '""') + '"'
}

function csvNumber(value) {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d{1,18})?$/.test(value)) throw new Problem('unavailable')
  return '"' + value + '"'
}

export function profitCSV(products) {
  const header = '商品 ID,商品名称,规格,数量,折后销售额 (USDT),成本 (USDT),毛利 (USDT)'
  const rows = products.map((p) => {
    if (!Number.isSafeInteger(p.quantity) || p.quantity < 1) throw new Problem('unavailable')
    return [
      csvText(p.productId), csvText(p.name), csvText(p.variant), csvNumber(String(p.quantity)),
      csvNumber(p.sales), csvNumber(p.cost), csvNumber(p.gross),
    ].join(',')
  })
  return '\ufeff' + [header, ...rows].join('\r\n') + '\r\n'
}

function download(products, filters) {
  const file = new Blob([profitCSV(products)], { type: 'text/csv;charset=utf-8' })
  const href = URL.createObjectURL(file)
  const download = 'cloudshop-profit-' + filters.get('from') + '-' + filters.get('to') + '.csv'
  const anchor = el('a', { download, href, hidden: true })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
  toast('已导出 ' + products.length + ' 款商品的毛利明细')
}

function figure(value) {
  const text = money(value, '')
  return el('strong', { class: (value.startsWith('-') ? 'bad-text ' : '') + (text.length > 9 ? 'margin-long' : '') }, text)
}

function metric(title, value) {
  return div('report-metric tight', hint(title), figure(value))
}

function productAmount(title, value) {
  return div('tight margin-amount', hint(title), figure(value))
}

function breakdown(products, filters, productRoute) {
  const rows = products.map((product) =>
    el(
      'a',
      { class: 'margin-product record', 'data-product-id': product.productId, href: productRoute(product) },
      div('tight', label(productName(product)), hint(product.productId.slice(-8))),
      el('span', {}, product.quantity + ' 件'),
      div('margin-values',
        productAmount('折后销售额', product.sales),
        productAmount('成本', product.cost),
        productAmount('毛利', product.gross),
      ),
    ),
  )
  return [
    div(
      'spread',
      div('tight', label('按商品核对'), hint('点击商品筛选整单 · 金额均为 USDT')),
      act('导出毛利 CSV', 'receipt', () => download(products, filters), 'compact'),
    ),
    div('records', rows.slice(0, 6)),
    rows.length > 6 && fold('其余 ' + (rows.length - 6) + ' 款商品毛利', div('records', rows.slice(6))),
  ]
}

export function profitSummary(profit, filters, productRoute) {
  if (!profit) return null
  const { delivered, covered, missing, foreign, products } = profit
  return panel(
    heading('已交付毛利', badge('USDT · 已交付 ' + delivered + ' 笔')),
    row(
      badge('计入毛利 ' + covered + ' 笔', covered ? 'mint' : ''),
      badge('缺少成本 ' + missing + ' 笔', missing ? 'amber' : ''),
      badge('非 USDT 上游 ' + foreign + ' 笔', foreign ? 'amber' : ''),
    ),
    covered ? [
      div(
        'report-metrics margin-metrics',
        metric('毛利', profit.gross),
        metric('折后销售额', profit.sales),
        metric('成本', profit.cost),
        metric('扣佣后毛利', profit.afterCommission),
      ),
      div(
        'spread',
        hint('预计推广佣金 ' + money(profit.commission)),
        hint('均未扣链费，与钱包到账净额分开核对。'),
      ),
    ] : hint('暂无可计算毛利的订单。设置本店成本后，仅对新订单生效。'),
    fold(
      '毛利怎么算？',
      hint('只计筛选内已交付、整单每件都有 USDT 成本的订单。缺少成本或上游用其他币种报价时，整单剔除。'),
      hint('毛利为折后销售额减去下单时记录的本店成本或上游报价。合单按商品分摊优惠，成本按件累加。'),
      hint('扣佣后毛利再减去这些订单的预计推广佣金。佣金按订单计算，未分摊到商品。'),
    ),
    covered > 0 && breakdown(products, filters, productRoute),
  )
}
