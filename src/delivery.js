import { structuredAnswers } from './manual-fields.js'
import { nowOf, one, requireThat, seal, sql, text, unseal, WEEK } from './basic.js'

export async function orderOptions(ctx, row, buyer = false) {
  if (row.origin === 'deposit') return {}
  const item = await one(
    ctx.db,
    `SELECT x.group_name,x.variant,x.instructions,m.prompt,m.fields,m.answer,m.content
     FROM order_options x LEFT JOIN manual_orders m ON m.order_id=x.order_id WHERE x.order_id=?`,
    row.id,
  )
  if (!item) return {}
  const output = {}
  if (item.variant) {
    output.group = item.group_name
    output.variant = item.variant
  }
  if (buyer && row.state === 'delivered' && item.instructions)
    output.instructions = await unseal(ctx, 'instructions:' + row.product, item.instructions)
  if (item.prompt != null) {
    output.fulfillment = 'manual'
    if (item.prompt) output.prompt = item.prompt
    if ((buyer || row.verified != null) && item.answer) {
      const answer = await unseal(ctx, 'answer:' + row.id, item.answer)
      if (item.fields) output.answers = structuredAnswers(item.fields, answer)
      else output.answer = answer
    }
    if (buyer && row.state === 'delivered') {
      requireThat(item.content && row.verified != null, 503, 'unavailable')
      output.delivery = await unseal(ctx, 'delivery:' + row.id, item.content)
    }
  }
  return output
}

export async function deliverService(ctx, row, content) {
  const encrypted = await seal(ctx, 'delivery:' + row.id, text(content, 2000, 1))
  const now = nowOf(ctx)
  requireThat(row.created + WEEK > now, 409, 'delivery_expired')
  const changes = await ctx.db.batch([
    sql(ctx.db, `UPDATE manual_orders SET content=? WHERE order_id=? AND content IS NULL
       AND EXISTS (SELECT 1 FROM orders WHERE id=? AND origin='local' AND state='paid'
         AND verified IS NOT NULL AND updated=? AND lock_until<=?)`,
      encrypted, row.id, row.id, row.updated, now),
    sql(ctx.db, `UPDATE orders SET state='delivered',updated=?,due=NULL,reason=NULL,lock_id=NULL,lock_until=0
       WHERE id=? AND state='paid' AND verified IS NOT NULL
       AND EXISTS (SELECT 1 FROM manual_orders WHERE order_id=? AND content=?)`,
      now, row.id, row.id, encrypted),
  ])
  requireThat(changes.every((r) => r.meta.changes > 0), 409, 'conflict')
}
