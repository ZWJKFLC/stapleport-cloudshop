import { margins } from './costs.js'
import { all, amount, DAY, nowOf, one, requireThat } from './basic.js'
import { isMemberCard } from './loyalty.js'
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
const manual = 'EXISTS (SELECT 1 FROM manual_orders WHERE order_id=o.id)'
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
  for (const key of params.keys()) requireThat(keys.delete(key))
  const to = params.get('to') ?? day(nowOf(ctx))
  const end = midnight(to)
  const from = params.get('from') ?? day(end - 29 * DAY)
  const start = midnight(from)
  requireThat(start <= end && end - start < 366 * DAY)
  const product = params.get('product')
  const status = params.get('status') ?? 'all'
  requireThat(product === null || /^p_[a-f0-9]{32}$/.test(product))
  requireThat(states.has(status) || ['all', 'verified', 'manual'].includes(status))
  const cursor = params.has('cursor') ? parseCursor(params.get('cursor')) : null
  if (cursor) requireThat(/^o_[a-f0-9]{32}$/.test(cursor[1]))
  const coupon = code == null || code === vip ? code : couponCode(code)
  if (isMemberCard(coupon)) {
    const legacy = await one(ctx.db, 'SELECT 1 FROM coupons WHERE code=?', coupon)
    requireThat(legacy, 400, 'invalid_coupon')
  }
  return { filters: { from, to, product, status }, start, end, cursor, coupon }
}

function readOrders(db, { filters, start, end, cursor, coupon }, csv) {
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
  if (coupon === vip) clauses.push(memberCoupon)
  else if (coupon) {
    clauses.push('o.coupon=?')
    args.push(coupon)
  }
  if (filters.status === 'manual')
    clauses.push("o.origin='local'", "o.state='paid'", 'o.verified IS NOT NULL', manual)
  else if (filters.status === 'verified') clauses.push('o.verified IS NOT NULL')
  else if (filters.status !== 'all') {
    clauses.push('o.state=?')
    args.push(filters.status)
  }
  const margin = !csv ? 'o.payment_mode,o.address IS NOT NULL AS issued,r.bps,u.unit,' : ''
  const joins = !csv ? `LEFT JOIN referral_orders r ON r.order_id=o.id
    LEFT JOIN order_costs u ON u.order_id=o.id AND u.product=o.product` : ''
  const lineCost = !csv ? "'unit',(SELECT unit FROM order_costs WHERE order_id=o.id AND product=c.product)," : ''
  const statement = `SELECT ${margin}o.id,o.created,o.verified,o.product,o.name,o.state,o.qty,o.origin,
    CAST(o.price AS TEXT) AS price,CAST(o.discount AS TEXT) AS discount,CAST(o.amount AS TEXT) AS amount,
    o.received,o.swept,o.net,o.cost,o.currency,${manual} AS manual,x.group_name,x.variant,
    CASE WHEN ${memberCoupon} THEN '${vip}' ELSE o.coupon END AS coupon,
    CAST(p.tier_discount AS TEXT) AS tier_discount,CAST(p.coupon_discount AS TEXT) AS coupon_discount,
    CASE WHEN o.product IS NULL THEN (
      SELECT json_group_array(json_object(
        ${lineCost}'position',c.position,'product',c.product,'name',c.name,'variant',c.variant,'qty',c.qty,
        'price',CAST(c.price AS TEXT),'amount',CAST(c.amount AS TEXT)
      )) FROM cart_lines c WHERE c.order_id=o.id
    ) END AS cart
    FROM orders o ${joins} LEFT JOIN order_options x ON x.order_id=o.id
    LEFT JOIN order_promotions p ON p.order_id=o.id WHERE ${clauses.join(' AND ')}
    ORDER BY o.created DESC,o.id DESC LIMIT ${(csv ? csvSize : maxRows) + 1}`
  return all(db, statement, ...args)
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
}

const format = (values) => ({ ...values, sales: amount(values.sales) })

function attribute(coupons, row) {
  if (!row.coupon) return
  if (!coupons.has(row.coupon)) {
    coupons.set(row.coupon, {
      code: row.coupon, orders: 0, verified: 0, unpaid: 0, expired: 0, unconfirmed: 0,
      received: 0n, sales: 0n, couponDiscount: 0n,
    })
  }
  const stats = coupons.get(row.coupon)
  stats.orders++
  if (row.verified != null) {
    stats.verified++
    stats.received += BigInt(row.received)
    stats.sales += BigInt(row.amount)
    stats.couponDiscount += BigInt(couponOff(row))
  } else if (row.state === 'expired') stats.expired++
  else if (row.received === '0' && ['creating', 'pending'].includes(row.state)) stats.unpaid++
  else stats.unconfirmed++
}

function summarize(rows, { start, end }) {
  const totals = counters()
  const margin = margins()
  const products = new Map()
  const coupons = new Map()
  const costs = new Map()
  const days = Array.from({ length: (end - start) / DAY + 1 }, (_, i) => ({
    date: day(start + i * DAY),
    ...counters(),
  }))
  let received = 0n
  let discount = 0n
  let swept = 0n
  let net = 0n
  let netOrders = 0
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
    attribute(coupons, row)
    received += BigInt(row.received)
    if (row.verified == null) continue
    discount += BigInt(row.discount)
    swept += BigInt(row.swept)
    if (row.net != null) {
      net += BigInt(row.net)
      netOrders++
    }
    if (row.cost != null && row.currency) {
      const value = units(row.cost) * BigInt(row.qty)
      costs.set(row.currency, (costs.get(row.currency) ?? 0n) + value)
    }
  }
  return {
    cartOrders,
    ...margin.result(),
    totals: {
      ...format(totals),
      discount: amount(discount),
      received: amount(received, 18),
      swept: amount(swept, 18),
      net: netOrders ? amount(net, 18) : null,
      netOrders,
      quotedCosts: Array.from(costs, ([currency, value]) => ({ currency, amount: amount(value, 18) })),
    },
    trend: days.map(format),
    coupons: Array.from(coupons.values())
      .sort((a, b) => a.received === b.received ? b.orders - a.orders : a.received > b.received ? -1 : 1)
      .map((item) => ({
        ...format(item),
        received: amount(item.received, 18),
        couponDiscount: amount(item.couponDiscount),
      })),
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
const sources = { local: '自有库存', peer: '供货店', dujiao: 'Dujiao-Next' }
const settlements = { unpaid: '尚未核收', unswept: '待归集', partial: '部分归集', swept: '已归集' }
const columns = [
  '订单号', '下单时间 (UTC+8)', '核收时间 (UTC+8)', '商品 ID', '商品名称', '规格组', '规格', '交付方式', '订单状态',
  '数量', '单价 (USDT)', '优惠合计 (USDT)', '阶梯减免 (USDT)', '优惠码', '优惠码减免 (USDT)',
  '应付 (USDT)', '实付 (USDT)', '成交额 (USDT)', '归集状态',
  '已归集 (USDT)', '钱包到账净额 (USDT)', '上游单价快照', '上游币种', '购物车明细与分摊 (JSON，USDT)',
]

function csvLine(record) {
  const row = detail(record)
  return [
    row.id, timestamp(row.createdAt), timestamp(row.verifiedAt), row.productId, row.name, row.group, row.variant,
    row.manual ? '人工交付' : sources[row.source], row.manualPending ? '待人工交付' : states.get(row.state),
    row.quantity, row.price, row.discount, row.tierDiscount, row.coupon === vip ? '会员折扣' : row.coupon, row.couponDiscount,
    row.amount, row.received, row.sales, settlements[row.settlement],
    row.swept, row.net, row.cost, row.currency, row.lines ? JSON.stringify(row.lines) : '',
  ].map(csvCell).join(',')
}

export async function ordersCsv(ctx, params = new URLSearchParams(), coupon = null) {
  const query = await options(ctx, params, coupon)
  const rows = await readOrders(ctx.db, query, true)
  const page = rows.slice(0, csvSize)
  const { from, to } = query.filters
  const headers = csvHeaders('orders-' + from + '-' + to, page.length)
  if (query.coupon) headers.set('x-report-scope', 'coupon')
  if (rows.length > csvSize) headers.set('x-report-next', cursorOf(page.at(-1)))
  return new Response('\ufeff' + [columns.join(','), ...page.map(csvLine)].join('\r\n') + '\r\n', { headers })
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
