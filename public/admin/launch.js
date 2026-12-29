import { idPattern, validId } from './values.js'
import { badge, button, copy, div, el, heading, hint, label, link, row, storefront } from './ui.js'
import { hasInventory, isManual } from './product-editor.js'
import { apiBlocked, digitalLabels, isDigital } from './digital.js'
import { upstreamStatus } from './products.js'

export function stockState(item) {
  if (apiBlocked(item)) return 'blocked'
  if (item.source !== 'local' && item.stockIssue) return 'blocked'
  return item.stock === null || item.stock > 0 ? 'available' : 'empty'
}

export function inventoryTarget(item) {
  return '#products/' + validId(item.id) + (hasInventory(item) ? '/stock' : '')
}

function step(title, note, ...actions) {
  return el(
    'li',
    { class: 'launch-step' },
    div('tight', label(title), hint(note)),
    actions.length > 0 && row(...actions),
  )
}

function supplyMode(item) {
  if (isDigital(item)) return digitalLabels.get(item.fulfillment) + ' · 每单 1 份'
  if (isManual(item))
    return '人工交付 · ' + (item.stock === null ? '不限接单量' : '可接 ' + item.stock + ' 单')
  if (hasInventory(item)) return '自有库存 · 自动发卡'
  return '上游供货 · 下单时复核库存和报价'
}

function stockInstruction(item) {
  if (isDigital(item)) return '请核对交付设置并保存商品。'
  if (isManual(item)) return '可接单量为零，请调整剩余名额。'
  if (hasInventory(item)) return '库存已售罄，请补充未售卡密。'
  const { issue, detail } = upstreamStatus(item)
  return issue ? '上游异常 · ' + issue + '。' + detail : '上游库存已售罄，请核对货源并刷新库存。'
}

function listing(products, first) {
  if (!products.length)
    return step(
      '上架首款商品',
      '可选择自动发卡、文件下载、付费内容、API 或人工交付，也可以迁入库存或从上游选品。',
      link('添加自有商品', '#products/new', 'plus', 'button compact'),
      link('表格迁店', '#products/migration', 'upload', 'button compact'),
      link('接入上游', '#suppliers', 'supplier', 'button compact'),
    )
  if (first) {
    const name = [first.name, first.variant].filter(Boolean).join(' · ')
    return step(
      '已上架 · ' + name,
      supplyMode(first),
      link('核对商品资料', '#products/' + first.id, 'edit', 'button compact'),
    )
  }
  if (products.some((item) => !item.active && stockState(item) === 'available'))
    return step(
      '有商品待上架',
      '核对售价和库存后再上架。表格迁入的新商品默认下架。',
      link('复核下架商品', '#products/bulk?status=inactive', 'box', 'button compact'),
    )
  const item = products.find((p) => p.active) ?? products[0]
  return step(
    '暂无可购商品',
    stockInstruction(item) + (item.active ? '' : '核对后还需上架。'),
    link(
      isDigital(item) ? '核对交付' : isManual(item) ? '调整接单量' : hasInventory(item) ? '导入卡密' : '核对上游',
      inventoryTarget(item),
      hasInventory(item) ? 'upload' : 'edit',
      'button compact',
    ),
  )
}

function trial(shop, first, orders) {
  const pending = orders.some((o) => o.source !== 'deposit' && !['expired', 'delivered'].includes(o.state))
  const title = pending ? '跟进首单' : '预览并试单'
  const note = pending
    ? '已有订单待处理，请先核对付款与交付，避免重复下单。'
    : !shop.open
      ? '恢复营业后才能试单。'
      : !first
        ? '商品上架且有余量后，可在这里预览商品页并复制链接。'
        : '预览不会下单。试单需真实付款，付款后请到「订单工单」核对交付。'
  const actions = []
  if (pending) actions.push(link('核对首单', '#orders', 'receipt', 'button compact'))
  if (shop.open && first) {
    const path = '/p/' + validId(first.id)
    actions.push(
      storefront('预览商品页', path, 'button compact'),
      button('复制商品链接', 'copy', () => copy(location.origin + path), 'compact'),
    )
  }
  return step(title, note, ...actions)
}

export function launchChecklist({ demo, data: { shop, products, stats, orders } }) {
  if (demo || !shop || (stats.delivered > 0 && orders.length > 0)) return null
  const items = products.filter((p) => typeof p.id === 'string' && idPattern.test(p.id))
  const first = items.find((p) => p.active && stockState(p) === 'available')
  return el(
    'section',
    { class: 'launch panel stack', 'aria-label': '开店清单' },
    heading('开店清单', !shop.open ? badge('暂停接单', 'amber') : first ? badge('有商品可购', 'mint') : badge('待上架或补货')),
    el(
      'ol',
      { class: 'launch-steps' },
      step(
        '核对店铺与收款',
        shop.markets?.length > 1
          ? '确认店名和售后方式，逐一核对已启用的收款网络、币种和收款地址，再自检收款通道与定时任务。'
          : '确认店名、售后方式和 BSC 收款地址，再自检收款通道与定时任务。',
        link(shop.open ? '核对店铺设置' : '设置营业状态', '#settings', 'settings', 'button compact'),
        link('前往开店自检', '#settings/checks', 'arrow', 'button compact'),
      ),
      listing(items, first),
      trial(shop, first, orders),
    ),
  )
}
