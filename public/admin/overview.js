import { modeNames, money } from './values.js'
import { apiBlocked } from './digital.js'
import {
  badge,
  banner,
  button,
  code,
  copy,
  div,
  el,
  empty,
  heading,
  hint,
  icon,
  label,
  link,
  panel,
  row,
  stack,
  titleBar,
} from './ui.js'
import { orderRows } from './orders.js'
import { walletLabel } from './payment-markets.js'
import { inventoryTarget, launchChecklist, stockState } from './launch.js'

function stat(iconName, text, count, path, warn = false) {
  return el(
    'a',
    { class: 'stat', href: '#' + path },
    row(icon(iconName), text),
    el('strong', { class: warn && count ? 'warn-text' : '' }, count),
    icon('right'),
  )
}

function inventoryAction(item) {
  if (apiBlocked(item)) return '核对交付接口'
  if (item.fulfillment === 'manual') return '调整接单量'
  return item.source === 'local' ? '补充库存' : '查看货源'
}

export function inventorySummary(products) {
  const blocked = []
  const low = []
  let available = 0
  let total = 0
  for (const item of products) {
    if (!item.active) continue
    total++
    const state = stockState(item)
    if (state === 'available') available++
    if (state === 'blocked') blocked.push(item)
    else if (item.stock !== null && item.stock <= 5) low.push(item)
  }
  low.sort((a, b) => a.stock - b.stock)
  return { available, total, scarce: [...blocked, ...low] }
}

export function overview(ctx) {
  const { shop, stats, products, orders, paymentMarkets } = ctx.data
  const multi = paymentMarkets?.version > 0
  const { available, total, scarce } = inventorySummary(products)
  const launch = launchChecklist(ctx)
  const sales = div(
    'sales',
    row(icon('coins'), '累计销售额', badge(multi ? 'USDT 标价面额合计' : 'USDT', 'mint')),
    el('strong', { class: 'display-number' }, money(stats.sales, '')),
    div(
      'tight',
      hint('按已核收零售订单的优惠后金额统计，未扣成本及费用。'),
      link('查看经营报表', '#reports', 'right', 'text-link'),
    ),
  )
  const counts = div(
    'metrics',
    stat('checkRing', '已交付', stats.delivered, 'orders'),
    stat('time', '处理中', stats.pending, 'orders?filter=pending'),
    stat('alert', '待复核', stats.review, 'orders?filter=review', true),
    stat('support', '待回复', stats.openTickets, 'orders?filter=tickets', true),
  )
  const inventory = panel(
    heading('库存提醒', link('全部商品', '#products', 'right', 'text-link')),
    div('shelf', label(available + ' 款有货'), hint('共上架 ' + total + ' 款')),
    scarce.length
      ? div(
          'records',
          scarce
            .slice(0, 6)
            .map((item) =>
              el(
                'a',
                {
                  class: 'record spread',
                  href: inventoryTarget(item),
                },
                div('tight', label(item.name), hint(inventoryAction(item))),
                badge(
                  apiBlocked(item) ? '接口待确认' : stockState(item) === 'blocked'
                    ? '上游异常'
                    : item.stock
                      ? '剩 ' + item.stock + ' 件'
                      : '售罄',
                  'amber',
                ),
              ),
            ),
        )
      : total
        ? empty('checkRing', '暂无低库存商品', '可售数量不超过 5 件时会提醒。')
        : empty(
            'box',
            '尚未上架商品',
            '添加自有商品，或从供应商目录选品。',
            !launch && link('添加商品', '#products/new', 'plus'),
          ),
  )
  return stack(
    titleBar(
      '经营概览',
      row(shop.name, badge(shop.open ? '营业中' : '已暂停', shop.open ? 'mint' : 'amber')),
      row(
        button('复制店铺链接', 'copy', () => copy(location.origin + '/')),
        link('添加商品', '#products/new', 'plus', 'button primary'),
      ),
    ),
    !shop.open &&
      banner(row('店铺已暂停，当前无法新购。', link('前往设置', '#settings', 'arrow', 'text-link'))),
    launch,
    div('scoreboard', sales, counts),
    stats.manual > 0 &&
      banner(
        row(
          stats.manual + ' 笔订单已核收，待人工交付。',
          link('处理订单', '#orders?filter=manual', 'arrow', 'text-link'),
        ),
      ),
    stats.api > 0 &&
      banner(
        row(
          '接口待处理 ' + stats.api + ' 笔，请核对交付结果。',
          link('查看接口订单', '#orders?filter=api', 'arrow', 'text-link'),
        ),
      ),
    el(
      'a',
      { class: 'settlement-summary spread', href: '#sweep' },
      row(icon('wallet'), '待归集', label(money(stats.unswept, multi ? 'USDT 标价面额合计' : 'USDT'))),
      row(
        hint(modeNames.get(shop.paymentMode ?? 'hosted')),
        multi ? '资金归集 · 按网络与币种查看链上余额' : '资金归集',
        icon('right'),
      ),
    ),
    div(
      'split',
      panel(
        heading('最近订单', link('查看全部', '#orders', 'right', 'text-link')),
        orderRows(orders.slice(0, 6)),
      ),
      stack(
        inventory,
        panel(
          heading('收款钱包', badge(walletLabel(paymentMarkets))),
          code(shop.treasury),
          link('管理店铺', '#settings', 'settings', 'text-link'),
        ),
      ),
    ),
  )
}
