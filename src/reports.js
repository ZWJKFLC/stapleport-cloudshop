import { schemaVersion as marketVersion } from '../migrations/payment-markets.js'
import { margins } from './costs.js'
import { all, amount, DAY, nowOf, one, requireThat } from './basic.js'
import { isMemberCard } from './loyalty.js'
import { defaultMarket, marketCatalog, marketInfo } from './markets.js'
import { couponCode } from './promotions.js'
import { parseCursor, settlement } from './settlement.js'
import { units } from './supply/values.js'

const zone = 8 * 3600000
const maxRows = 5000
const pageSize = 30
export const csvSize = 500
export const states = new Map([
  ['creating', '创建中'],
  ['pending', '待付款'],
  ['partial', '部分付款'],
  ['confirming', '确认中'],
  ['paid', '已核收'],
  ['procuring', '采购中'],
  ['delivered', '已交付'],
  ['expired', '已过期'],
  ['review', '待复核'],
])
const manual = '(EXISTS (SELECT 1 FROM manual_orders WHERE order_id=o.id) AND d.order_id IS NULL)'
const vip = '@VIP'
const memberCoupon = "o.coupon GLOB '!*'"
const day = (ms) => new Date(ms + zone).toISOString().slice(0, 10)
const cursorOf = (row) => row.created + '.' + row.id

function midnight(value) {
  requireThat(/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value))
  const ms = Date.parse(value + 'T00:00:00+08:00')
  requireThat(Number.isFinite(ms) && day(ms) === value)
  return ms
}

async function options(ctx, params, code) {
  const keys = new Set(['from', 'to', 'product', 'status', 'cursor'])
  const marketSchema = ctx.marketSchema === true
  if (marketSchema) keys.add('market')
  for (const key of params.keys()) requireThat(keys.delete(key))
  const to = params.get('to') ?? day(nowOf(ctx))
  const end = midnight(to)
  const from = params.get('from') ?? day(end - 29 * DAY)
  const start = midnight(from)
  requireThat(start <= end && end - start < 366 * DAY)
  const product = params.get('product')
  const status = params.get('status') ?? 'all'
  const market = params.get('market')
  requireThat(market === null || marketCatalog.some((item) => item.id === market))
  requireThat(product === null || /^p_[a-f0-9]{32}$/.test(product))
  requireThat(states.has(status) || ['all', 'verified', 'manual', 'api'].includes(status))
  const cursor = params.has('cursor') ? parseCursor(params.get('cursor')) : null
  if (cursor) requireThat(/^o_[a-f0-9]{32}$/.test(cursor[1]))
  const coupon = code == null || code === vip ? code : couponCode(code)
  if (isMemberCard(coupon)) {
    const legacy = await one(ctx.db, 'SELECT 1 FROM coupons WHERE code=?', coupon)
    requireThat(legacy, 400, 'invalid_coupon')
  }
  const filters = { from, to, product, status, ...(marketSchema && { market }) }
  return { filters, start, end, cursor, coupon, marketSchema }
}

async function readOrders(db, { filters, start, end, cursor, coupon, marketSchema }, csv) {
  const clauses = ["o.origin<>'deposit'", 'o.created>=?']
  const args = [start]
  if (csv && cursor && cursor[0] < end + DAY) {
    clauses.push('(o.created,o.id)<(?,?)')
    args.push(...cursor)
  } else {
    clauses.push('o.created<?')
    args.push(end + DAY)
  }
  if (filters.product) {
    clauses.push(`(o.product=? OR (o.product IS NULL AND EXISTS(
      SELECT 1 FROM cart_lines c WHERE c.order_id=o.id AND c.product=?)))`)
    args.push(filters.product, filters.product)
  }
  if (filters.market) {
    clauses.push(filters.market === defaultMarket.id ? '(o.market IS NULL OR o.market=?)' : 'o.market=?')
    args.push(filters.market)
  }
  if (coupon === vip) clauses.push(memberCoupon)
  else if (coupon) {
    clauses.push('o.coupon=?')
    args.push(coupon)
  }
  if (filters.status === 'manual')
    clauses.push("o.origin='local'", "o.state='paid'", 'o.verified IS NOT NULL', manual)
  else if (filters.status === 'api')
    clauses.push("o.origin='local'", "o.state='paid'", 'o.verified IS NOT NULL', "d.kind='api'")
  else if (filters.status === 'verified') clauses.push('o.verified IS NOT NULL')
  else if (filters.status !== 'all') {
    clauses.push('o.state=?')
    args.push(filters.status)
  }
  const margin = !csv ? 'o.payment_mode,o.address IS NOT NULL AS issued,r.bps,u.unit,' : ''
  const joins = !csv ? `LEFT JOIN referral_orders r ON r.order_id=o.id
    LEFT JOIN order_costs u ON u.order_id=o.id AND u.product=o.product` : ''
  const lineCost = !csv ? "'unit',(SELECT unit FROM order_costs WHERE order_id=o.id AND product=c.product)," : ''
  const market = marketSchema ? 'o.market' :
    `EXISTS(SELECT 1 FROM app_meta WHERE id=1 AND version>=${marketVersion}) AS market_migrated`
  const statement = `SELECT ${market},${margin}o.id,o.created,o.verified,o.product,o.name,o.state,o.qty,o.origin,
    CAST(o.price AS TEXT) AS price,CAST(o.discount AS TEXT) AS discount,CAST(o.amount AS TEXT) AS amount,
    o.received,o.swept,o.net,o.cost,o.currency,${manual} AS manual,d.kind AS digital_kind,x.group_name,x.variant,
    CASE WHEN ${memberCoupon} THEN '${vip}' ELSE o.coupon END AS coupon,
    CAST(p.tier_discount AS TEXT) AS tier_discount,CAST(p.coupon_discount AS TEXT) AS coupon_discount,
    CASE WHEN o.product IS NULL THEN (
      SELECT json_group_array(json_object(
        ${lineCost}'position',c.position,'product',c.product,'name',c.name,'variant',c.variant,'qty',c.qty,
        'price',CAST(c.price AS TEXT),'amount',CAST(c.amount AS TEXT)
      )) FROM cart_lines c WHERE c.order_id=o.id
    ) END AS cart
    FROM orders o ${joins} LEFT JOIN order_options x ON x.order_id=o.id
    LEFT JOIN digital_orders d ON d.order_id=o.id
    LEFT JOIN order_promotions p ON p.order_id=o.id WHERE ${clauses.join(' AND ')}
    ORDER BY o.created DESC,o.id DESC LIMIT ${(csv ? csvSize : maxRows) + 1}`
  const rows = await all(db, statement, ...args)
  requireThat(!rows[0]?.market_migrated, 409, 'market_changed')
  return rows
}

function pending(row) {
  return !!row.manual && row.state === 'paid' && row.verified != null
}

const couponOff = (row) => row.coupon ? row.coupon_discount ?? row.discount : '0'

function splitCart(row) {
  if (!row.cart) return row
  const lines = JSON.parse(row.cart).sort((a, b) => a.position - b.position)
  const subtotal = lines.reduce((total, line) => total + BigInt(line.amount), 0n)
  const discount = BigInt(couponOff(row))
  const tier = BigInt(row.tier_discount ?? 0)
  requireThat(
    lines.length >= 2 && lines.length <= 10 && subtotal > discount && subtotal - discount === BigInt(row.amount) &&
    subtotal + tier === BigInt(row.price) && tier + discount === BigInt(row.discount),
    409, 'conflict',
  )
  let remainder = discount
  let totalTier = 0n
  let qty = 0
  for (const line of lines) {
    qty += line.qty
    line.subtotal = BigInt(line.amount)
    line.tierDiscount = BigInt(line.price) * BigInt(line.qty) - line.subtotal
    requireThat(line.subtotal > 0n && line.tierDiscount >= 0n, 409, 'conflict')
    totalTier += line.tierDiscount
    line.couponDiscount = discount * line.subtotal / subtotal
    remainder -= line.couponDiscount
  }
  requireThat(qty <= 10 && totalTier === tier, 409, 'conflict')
  for (const line of lines) {
    if (remainder > 0n) {
      line.couponDiscount++
      remainder--
    }
    line.amount = line.subtotal - line.couponDiscount
  }
  return { ...row, qty, lines }
}

function cartLine(line) {
  return {
    productId: line.product,
    name: line.name,
    variant: line.variant,
    quantity: line.qty,
    price: amount(line.price),
    tierDiscount: amount(line.tierDiscount),
    subtotal: amount(line.subtotal),
    couponDiscount: amount(line.couponDiscount),
    amount: amount(line.amount),
  }
}

const orderMarket = (row) => row.market == null ? defaultMarket : marketInfo(row).market
const unswept = (row) => BigInt(row.received) - BigInt(row.swept)

function detail(record) {
  const row = splitCart(record)
  const verified = row.verified != null
  return {
    id: row.id,
    createdAt: row.created,
    verifiedAt: row.verified,
    productId: row.product,
    name: row.name,
    group: row.group_name,
    variant: row.variant,
    source: row.origin,
    ...(row.digital_kind && { fulfillment: row.digital_kind }),
    manual: !!row.manual,
    manualPending: pending(row),
    state: row.state,
    quantity: row.qty,
    price: row.lines ? null : amount(row.price),
    ...(row.lines && { lines: row.lines.map(cartLine) }),
    discount: amount(row.discount),
    coupon: row.coupon,
    couponDiscount: amount(couponOff(row)),
    tierDiscount: amount(row.tier_discount ?? 0),
    amount: amount(row.amount),
    ...(Object.hasOwn(row, 'market') && {
      market: orderMarket(row),
      unswept: verified ? amount(unswept(row), 18) : null,
    }),
    received: amount(row.received, 18),
    sales: verified ? amount(row.amount) : '0',
    settlement: settlement(row),
    swept: verified ? amount(row.swept, 18) : null,
    net: verified && row.net != null ? amount(row.net, 18) : null,
    cost: row.cost,
    currency: row.currency,
  }
}

function counters() {
  return { orders: 0, verified: 0, delivered: 0, quantity: 0, manualPending: 0, review: 0, sales: 0n }
}

function count(values, row, item = row) {
  values.orders++
  if (row.state === 'review') values.review++
  if (row.verified == null) return
  values.verified++
  values.quantity += item.qty
  values.sales += BigInt(item.amount)
  if (row.state === 'delivered') values.delivered++
  if (pending(row)) values.manualPending++
  if (row.digital_kind === 'api' && row.state === 'paid') values.apiPending = (values.apiPending || 0) + 1
}

const format = (values) => ({ ...values, sales: amount(values.sales) })

function attribute(coupons, row, market) {
  if (!row.coupon) return
  if (!coupons.has(row.coupon)) {
    coupons.set(row.coupon, {
      code: row.coupon, orders: 0, verified: 0, unpaid: 0, expired: 0, unconfirmed: 0,
      receipts: new Map(), sales: 0n, couponDiscount: 0n,
    })
  }
  const stats = coupons.get(row.coupon)
  stats.orders++
  if (row.verified != null) {
    stats.verified++
    stats.receipts.set(market.id, (stats.receipts.get(market.id) ?? 0n) + BigInt(row.received))
    stats.sales += BigInt(row.amount)
    stats.couponDiscount += BigInt(couponOff(row))
  } else if (row.state === 'expired') stats.expired++
  else if (row.received === '0' && ['creating', 'pending'].includes(row.state)) stats.unpaid++
  else stats.unconfirmed++
}

function couponTotals(coupons, byMarket) {
  const payment = (receipts) => receipts.get(defaultMarket.id) ?? 0n
  const rank = (item) => byMarket ? item.sales : payment(item.receipts)
  return Array.from(coupons.values())
    .sort((a, b) => rank(a) === rank(b) ? b.orders - a.orders : rank(a) > rank(b) ? -1 : 1)
    .map(({ receipts, ...item }) => ({
      ...format(item),
      received: byMarket ? null : amount(payment(receipts), 18),
      ...(byMarket && { markets: marketCatalog.filter((m) => receipts.has(m.id))
        .map((market) => ({ market, received: amount(receipts.get(market.id), 18) })) }),
      couponDiscount: amount(item.couponDiscount),
    }))
}

function recordMarket(groups, row, market) {
  if (!groups.has(market.id)) {
    groups.set(market.id, {
      market, orders: 0, verified: 0, sales: 0n, received: 0n, swept: 0n, unswept: 0n, net: 0n, netOrders: 0,
    })
  }
  const stats = groups.get(market.id)
  stats.orders++
  stats.received += BigInt(row.received)
  if (row.verified == null) return
  stats.verified++
  stats.sales += BigInt(row.amount)
  stats.swept += BigInt(row.swept)
  stats.unswept += unswept(row)
  if (row.net != null) {
    stats.net += BigInt(row.net)
    stats.netOrders++
  }
}

function marketTotals(groups) {
  return marketCatalog.filter((m) => groups.has(m.id)).map(({ id }) => {
    const item = groups.get(id)
    return {
      ...format(item),
      received: amount(item.received, 18),
      swept: amount(item.swept, 18),
      unswept: amount(item.unswept, 18),
      net: item.netOrders ? amount(item.net, 18) : null,
    }
  })
}

function summarize(rows, { start, end, marketSchema }) {
  const totals = counters()
  const margin = margins()
  const products = new Map()
  const coupons = new Map()
  const costs = new Map()
  const days = Array.from({ length: (end - start) / DAY + 1 }, (_, i) => ({
    date: day(start + i * DAY),
    ...counters(),
  }))
  const groups = new Map()
  let discount = 0n
  let cartOrders = 0
  for (const record of rows) {
    const row = splitCart(record)
    margin.record(row)
    if (row.lines) cartOrders++
    for (const item of row.lines ?? [row]) {
      if (!products.has(item.product)) {
        products.set(item.product, {
          productId: item.product,
          name: item.name,
          group: item.group_name ?? null,
          variant: item.variant,
          ...counters(),
        })
      }
      count(products.get(item.product), row, item)
    }
    count(totals, row)
    count(days[Math.floor((row.created - start) / DAY)], row)
    const market = orderMarket(row)
    recordMarket(groups, row, market)
    attribute(coupons, row, market)
    if (row.verified == null) continue
    discount += BigInt(row.discount)
    if (row.cost != null && row.currency) {
      const value = units(row.cost) * BigInt(row.qty)
      costs.set(row.currency, (costs.get(row.currency) ?? 0n) + value)
    }
  }
  const markets = marketTotals(groups)
  const byMarket = markets.some((item) => item.market.id !== defaultMarket.id)
  const [primary] = markets
  return {
    cartOrders,
    ...margin.result(),
    ...(marketSchema && { markets }),
    totals: {
      ...format(totals),
      discount: amount(discount),
      received: byMarket ? null : primary?.received ?? '0',
      swept: byMarket ? null : primary?.swept ?? '0',
      net: byMarket ? null : primary?.net ?? null,
      netOrders: markets.reduce((count, item) => count + item.netOrders, 0),
      quotedCosts: Array.from(costs, ([currency, value]) => ({ currency, amount: amount(value, 18) })),
    },
    trend: days.map(format),
    coupons: couponTotals(coupons, byMarket),
    products: Array.from(products.values())
      .sort((a, b) => (a.sales === b.sales ? b.orders - a.orders : a.sales > b.sales ? -1 : 1))
      .map(format),
  }
}

export async function salesReport(ctx, params = new URLSearchParams(), coupon = null) {
  const query = await options(ctx, params, coupon)
  const rows = await readOrders(ctx.db, query, false)
  requireThat(rows.length <= maxRows, 422, 'report_limit')
  const { cursor, filters } = query
  const start = cursor
    ? rows.findIndex((r) => r.created < cursor[0] || (r.created === cursor[0] && r.id < cursor[1]))
    : 0
  const offset = start < 0 ? rows.length : start
  const page = rows.slice(offset, offset + pageSize)
  return {
    filters,
    couponFilter: query.coupon,
    ...summarize(rows, query),
    orders: page.map(detail),
    offset,
    previous: offset > pageSize ? cursorOf(rows[offset - pageSize - 1]) : null,
    next: offset + pageSize < rows.length ? cursorOf(page.at(-1)) : null,
  }
}

export function csvCell(value) {
  const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
  const unsafe = /^\s*[=+@\-−]/u.test(text.normalize('NFKC'))
  return '"' + (unsafe ? "'" : '') + text.replaceAll('"', '""') + '"'
}

export const timestamp = (ms) => ms == null ? '' : new Date(ms + zone).toISOString().slice(0, -1).replace('T', ' ')
const digital = { file: '文件下载', content: '付费内容', api: '接口交付' }
const sources = { local: '自有库存', peer: '供货店', dujiao: 'Dujiao-Next' }
const settlements = { unpaid: '尚未核收', unswept: '待归集', partial: '部分归集', swept: '已归集' }
const columns = (multi) => [
  '订单号', '下单时间 (UTC+8)', '核收时间 (UTC+8)', '商品 ID', '商品名称', '规格组', '规格', '交付方式', '订单状态',
  '数量', '单价 (USDT)', '优惠合计 (USDT)', '阶梯减免 (USDT)', '优惠码', '优惠码减免 (USDT)',
  ...(multi ? [
    '应付标价 (USDT)', '收款网络', '链 ID', '收款币种', '代币合约', '代币精度', '实付 (收款币)',
    '成交额 (USDT 标价)', '归集状态', '已归集 (收款币)', '待归集 (收款币)', '钱包到账净额 (收款币)',
  ] : ['应付 (USDT)', '实付 (USDT)', '成交额 (USDT)', '归集状态', '已归集 (USDT)', '钱包到账净额 (USDT)']),
  '上游单价快照', '上游币种', '购物车明细与分摊 (JSON，USDT)',
]

function csvLine(record) {
  const row = detail(record)
  const { market } = row
  return [
    row.id, timestamp(row.createdAt), timestamp(row.verifiedAt), row.productId, row.name, row.group, row.variant,
    row.manual ? '人工交付' : digital[row.fulfillment] ?? sources[row.source],
    row.manualPending ? '待人工交付' : row.fulfillment === 'api' && row.state === 'paid' ? '接口待处理' : states.get(row.state),
    row.quantity, row.price, row.discount, row.tierDiscount, row.coupon === vip ? '会员折扣' : row.coupon, row.couponDiscount,
    row.amount, ...(market ? [market.network, market.chainId, market.symbol, market.token, market.decimals] : []),
    row.received, row.sales, settlements[row.settlement], row.swept, ...(market ? [row.unswept] : []),
    row.net, row.cost, row.currency, row.lines ? JSON.stringify(row.lines) : '',
  ].map(csvCell).join(',')
}

export async function ordersCsv(ctx, params = new URLSearchParams(), coupon = null) {
  const query = await options(ctx, params, coupon)
  const rows = await readOrders(ctx.db, query, true)
  const page = rows.slice(0, csvSize)
  const { from, to } = query.filters
  const headers = csvHeaders('orders-' + from + '-' + to, page.length)
  if (query.coupon) headers.set('x-report-scope', 'coupon')
  if (query.filters.market) headers.set('x-report-market', query.filters.market)
  if (rows.length > csvSize) headers.set('x-report-next', cursorOf(page.at(-1)))
  const header = columns(query.marketSchema).join(',')
  return new Response('\ufeff' + [header, ...page.map(csvLine)].join('\r\n') + '\r\n', { headers })
}

export function csvHeaders(name, count) {
  return new Headers({
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${name}.csv"`,
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex, nofollow',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'x-report-rows': String(count),
  })
}
