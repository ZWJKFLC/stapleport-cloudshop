import { modeNames, money, validId } from './values.js'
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

function stat(iconName, text, count, path, warn = false) {
  return el(
    'a',
    { class: 'stat', href: '#' + path },
    row(icon(iconName), text),
    el('strong', { class: warn && count ? 'warn-text' : '' }, count),
    icon('right'),
  )
}

export function inventorySummary(products) {
  const active = products.filter((p) => p.active)
  const blocked = active.filter((p) => p.source !== 'local' && p.stockIssue)
  const usable = active.filter((p) => p.source === 'local' || !p.stockIssue)
  const low = usable.filter((p) => p.stock !== null && p.stock <= 5).sort((a, b) => a.stock - b.stock)
  const available = usable.filter((item) => item.stock !== 0).length
  return { available, total: active.length, scarce: [...blocked, ...low] }
}

export function overview(ctx) {
  const { shop, stats, products, orders } = ctx.data
  const { available, total, scarce } = inventorySummary(products)
  const sales = div(
    'sales',
    row(icon('coins'), '累计销售额', badge('USDT', 'mint')),
    el('strong', { class: 'display-number' }, money(stats.sales, '')),
    hint('按已核收订单的优惠后金额统计，未扣成本及费用。'),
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
                  href: '#products/' + validId(item.id) + (item.source === 'local' ? '/stock' : ''),
                },
                div('tight', label(item.name), hint(item.source === 'local' ? '补充库存' : '查看货源')),
                badge(
                  item.source !== 'local' && item.stockIssue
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
            '从自有库存或供应商目录开始。',
            link('添加商品', '#products/new', 'plus'),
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
    div('scoreboard', sales, counts),
    el(
      'a',
      { class: 'settlement-summary spread', href: '#sweep' },
      row(icon('wallet'), '待归集', label(money(stats.unswept))),
      row(hint(modeNames.get(shop.paymentMode ?? 'hosted')), '资金归集', icon('right')),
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
          heading('收款钱包', badge('BSC · USDT')),
          code(shop.treasury),
          link('管理店铺', '#settings', 'settings', 'text-link'),
        ),
      ),
    ),
  )
}
