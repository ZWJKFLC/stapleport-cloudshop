import { act, badge, div, fold, heading, hint, label, panel, row } from './ui.js'
import { couponName, vip } from './reports-query.js'
import { money } from './values.js'

function amountCell(name, value) {
  return div('tight', hint(name + ' (USDT)'), label(money(value, '')))
}

export function couponSummary(coupons, current, select) {
  if (!coupons.length) return null
  const records = coupons.map((item) =>
    div(
      'report-coupon',
      div(
        'tight',
        label(couponName(item.code)),
        hint(item.orders + ' 笔下单 · ' + item.verified + ' 笔核收'),
        hint('未付款 ' + item.unpaid + ' · 已过期 ' + item.expired + ' · 其他待核收 ' + item.unconfirmed),
      ),
      amountCell('核收订单实付', item.received),
      amountCell('成交额', item.sales),
      amountCell(item.code === vip ? '会员减免' : '优惠码减免', item.couponDiscount),
      current
        ? row(badge('已筛选', 'mint'))
        : act('查看明细', 'right', () => select(item.code), 'text-link'),
    ),
  )
  return panel(
    heading('优惠码效果', hint('按核收订单实付金额排序')),
    div('records', records.slice(0, 6)),
    records.length > 6 && fold('其余 ' + (records.length - 6) + ' 个优惠码', div('records', records.slice(6))),
    hint('按下单时使用的优惠码归类，会员折扣合并统计。金额只计已核收订单，减免不含阶梯优惠。'),
  )
}
