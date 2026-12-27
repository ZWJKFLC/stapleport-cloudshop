import { one, requireThat } from '../basic.js'

const counters = `SELECT s.open, t.pending, t.review, t.delivered, t.tickets
  FROM totals t LEFT JOIN shop s ON s.id=t.id WHERE t.id=1`

const withInventory = `SELECT summary.*, inventory.* FROM (${counters}) summary CROSS JOIN (
  SELECT COUNT(*) AS products,
    COUNT(*) FILTER (WHERE active=1) AS listed,
    COUNT(*) FILTER (WHERE active=1 AND blocked) AS issues,
    COUNT(*) FILTER (WHERE active=1 AND NOT blocked AND stock=0) AS empty,
    COUNT(*) FILTER (WHERE active=1 AND NOT blocked AND stock BETWEEN 1 AND 5) AS low
  FROM (SELECT active, stock, origin<>'local' AND stock_issue IS NOT NULL AS blocked FROM products)
) inventory`

const action = (text, callback_data) => ({ text, callback_data })
const shortcuts = () => [action('库存', 'stock'), action('订单', 'orders'), action('工单', 'tickets')]
const back = () => [action('店铺概览', 'openstore'), action('使用帮助', 'help')]

function message(lines, ...rows) {
  return {
    text: [...lines, '', '请用独立浏览器打开本店后台，核对域名后登录。请勿在聊天中发送密钥。'].join('\n'),
    reply_markup: { inline_keyboard: rows },
  }
}

function inventoryLine({ listed, issues, empty }) {
  return `已上架 ${listed} 款 · 有货 ${listed - issues - empty} 款`
}

function nextStep(data, link) {
  if (data.review) return [link('复核订单', 'orders?filter=review')]
  if (data.tickets) return [link('回复工单', 'orders?filter=tickets')]
  if (!data.open) return [link('查看营业设置', 'settings')]
  if (!data.products) return [link('添加自有商品', 'products/new'), link('对接供应商', 'suppliers')]
  if (!data.listed) return [link('选择商品上架', 'products')]
  if (data.issues) return [link('检查上游异常', 'products')]
  if (data.empty || data.low) return [link('检查库存并补货', 'products')]
  if (data.pending) return [link('查看处理中的订单', 'orders?filter=pending')]
  return [link('开店自检', 'settings/checks')]
}

export async function merchantMenu(ctx, origin, command) {
  const link = (text, page) => ({ text, url: origin + '/admin#' + page })
  if (!['start', 'openstore', 'stock', 'orders', 'tickets'].includes(command))
    return message(
      [
        'CloudShop · 店主帮助',
        '/openstore 开店或管理已有店铺',
        '/stock 查看库存提醒',
        '/orders 查看订单进度',
        '/tickets 查看待回复工单',
        '点下方按钮可刷新摘要。具体操作在后台完成。',
      ],
      [action('开店或管理店铺', 'openstore')],
      shortcuts(),
    )

  const data = await one(ctx.db, command === 'orders' || command === 'tickets' ? counters : withInventory)
  requireThat(
    data &&
      Object.entries(data).every(([key, value]) =>
        key === 'open' ? [null, 0, 1].includes(value) : Number.isSafeInteger(value) && value >= 0,
      ),
    503,
    'unavailable',
  )
  if (data.open === null)
    return message(
      [
        'CloudShop · 快捷开店',
        '先选一种货源，以后也可以两种都用。',
        '用自有库存，开店时就能上架首款商品。',
        '对接供应商，先开店再从供货目录选品。',
      ],
      [link('自有库存', 'setup?source=stock'), link('对接供应商', 'setup?source=supplier')],
      [action('已完成开店，刷新', 'openstore'), action('使用帮助', 'help')],
    )

  if (command === 'orders')
    return message(
      ['订单概览', `待复核 ${data.review} 单 · 处理中 ${data.pending} 单`, `累计已交付 ${data.delivered} 单`],
      [link('待复核', 'orders?filter=review'), link('处理中', 'orders?filter=pending')],
      [link('全部订单', 'orders'), action('刷新订单', 'orders')],
      back(),
    )
  if (command === 'tickets')
    return message(
      ['售后工单', `待回复 ${data.tickets} 条`, '在后台打开对应订单即可查看和回复工单。'],
      [link('查看工单', 'orders?filter=tickets'), action('刷新工单', 'tickets')],
      back(),
    )
  if (command === 'stock')
    return message(
      [
        '库存提醒',
        inventoryLine(data),
        `售罄 ${data.empty} 款 · 低库存 ${data.low} 款（剩 1 至 5 件）`,
        `上游异常 ${data.issues} 款`,
      ],
      [
        data.products ? link('管理商品', 'products') : link('添加商品', 'products/new'),
        link('供应商', 'suppliers'),
      ],
      [action('刷新库存', 'stock'), action('店铺概览', 'openstore')],
    )

  return message(
    [
      'CloudShop · ' + (data.open ? '营业中' : '已暂停营业'),
      ...(command === 'openstore' ? ['店铺已开通，无需重复开店。'] : []),
      inventoryLine(data),
      `待复核订单 ${data.review} 单 · 待回复工单 ${data.tickets} 条`,
    ],
    nextStep(data, link),
    shortcuts(),
    [link('经营概览', 'overview'), action('使用帮助', 'help')],
  )
}
