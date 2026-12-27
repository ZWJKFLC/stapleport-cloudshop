import { all, amount, integer, micro, requireThat, safeId } from './basic.js'
import { units } from './supply/values.js'

export async function costs(ctx, data) {
  requireThat(ctx.session, 401, 'unauthorized')
  if (!data) {
    const rows = await all(ctx.db, `SELECT p.id,p.name,p.category,p.price,p.updated AS productVersion,
      x.group_name AS "group",x.variant,c.unit,coalesce(c.revision,0) AS version
      FROM products p LEFT JOIN product_options x ON x.product=p.id
      LEFT JOIN product_costs c ON c.product=p.id WHERE p.origin='local'
      ORDER BY p.created DESC,p.id DESC LIMIT 200`)
    return { items: rows.map(({ unit, price, ...row }) => ({
      ...row, price: amount(price), unitCost: unit === null ? null : amount(unit),
    })) }
  }
  const { items } = data
  requireThat(Object.keys(data).length === 1 && Array.isArray(items) && items.length > 0 && items.length <= 50)
  const plan = items.map((i) => {
    const id = safeId(i?.id)
    requireThat(/^p_[0-9a-f]{32}$/.test(id) && Object.keys(i).length === 4)
    return [id, integer(i.version, 0, Number.MAX_SAFE_INTEGER - 1),
      integer(i.productVersion, 0, Number.MAX_SAFE_INTEGER - 1), i.unitCost === null ? null : micro(i.unitCost, 0)]
  })
  requireThat(new Set(plan.map(([id]) => id)).size === plan.length)
  const saved = await all(ctx.db, `WITH edits AS MATERIALIZED (
    SELECT p.id,coalesce(c.revision,0)+1 AS rev,json_extract(j.value,'$[3]') AS cost
    FROM json_each(?) j CROSS JOIN products p LEFT JOIN product_costs c ON c.product=p.id
    WHERE p.id=json_extract(j.value,'$[0]') AND p.origin='local'
      AND coalesce(c.revision,0)=json_extract(j.value,'$[1]') AND p.updated=json_extract(j.value,'$[2]')
    )
    INSERT INTO product_costs(product,revision,unit)
    SELECT id,rev,cost FROM edits WHERE (SELECT count(*) FROM edits)=?
    ON CONFLICT(product) DO UPDATE SET revision=excluded.revision,unit=excluded.unit
    RETURNING product`, JSON.stringify(plan), plan.length)
  requireThat(saved.length === plan.length, 409, 'conflict')
  return { ok: true, updated: saved.length }
}

const scale = 10n ** 12n
const signed = (value) => value < 0n ? '-' + amount(-value, 18) : amount(value, 18)
const money = ({ sales, cost, ...counts }) => ({
  ...counts, sales: amount(sales, 18), cost: amount(cost, 18), gross: signed(sales - cost),
})

export function margins() {
  const channels = new Map()
  const products = new Map()
  const totals = { delivered: 0, covered: 0, missing: 0, foreign: 0, sales: 0n, cost: 0n }
  let commission = 0n

  function record(row) {
    const mode = row.payment_mode
    if (!channels.has(mode)) channels.set(mode, { mode, orders: 0, issued: 0, verified: 0, delivered: 0, sales: 0n })
    const channel = channels.get(mode)
    channel.orders++
    if (row.issued) channel.issued++
    if (row.verified == null) return
    channel.verified++
    const sales = BigInt(row.amount)
    channel.sales += sales
    if (row.state !== 'delivered') return
    channel.delivered++
    totals.delivered++
    const lines = row.lines ?? [row]
    const local = row.origin === 'local'
    if (!local && row.currency && row.currency !== 'USDT') {
      totals.foreign++
      return
    }
    if (local ? lines.some((line) => line.unit == null) : row.cost == null || !row.currency) {
      totals.missing++
      return
    }
    totals.covered++
    totals.sales += sales * scale
    commission += sales * BigInt(row.bps ?? 0) / 10000n * scale
    for (const line of lines) {
      const pid = line.product
      if (!products.has(pid)) products.set(pid, {
        productId: pid, name: line.name, variant: line.variant || null, quantity: 0, sales: 0n, cost: 0n,
      })
      const product = products.get(pid)
      const cost = (local ? BigInt(line.unit) * scale : units(row.cost)) * BigInt(line.qty)
      product.quantity += line.qty
      product.cost += cost
      product.sales += BigInt(line.amount) * scale
      totals.cost += cost
    }
  }

  function result() {
    return {
      channels: Array.from(channels.values(), (c) => ({ ...c, sales: amount(c.sales) })),
      profit: {
        ...money(totals),
        commission: amount(commission, 18),
        afterCommission: signed(totals.sales - totals.cost - commission),
        products: Array.from(products.values())
          .sort((a, b) => a.sales === b.sales ? a.productId.localeCompare(b.productId) : a.sales > b.sales ? -1 : 1)
          .map(money),
      },
    }
  }
  return { record, result }
}
