import { amount, flag, integer, MAX_PRICE, micro, nowOf, one, requireThat, run, tag, text, UNIT, WEEK } from './basic.js'

export const isMemberCard = (code) => /^VIP-[A-F0-9]{20}$/.test(code)
const internalCode = async (ctx, code) => '!' + await tag(ctx, 'loyalty-key', code)
const memberCard = async (ctx, order) => 'VIP-' + (await tag(ctx, 'loyalty:card', order)).slice(0, 20).toUpperCase()

export function basisPoints(percent) {
  requireThat(typeof percent === 'string' && /^(0|[1-9]\d?)(?:\.\d{1,2})?$/.test(percent))
  const [whole, fraction = ''] = percent.split('.')
  return integer(Number(whole + fraction.padEnd(2, '0')), 1, 9999)
}

export async function checkoutCode(ctx, code) {
  if (!isMemberCard(code)) return code
  if (await one(ctx.db, 'SELECT 1 FROM coupons WHERE code=?', code)) return code
  return internalCode(ctx, code)
}

export async function loyaltySettings(ctx, data) {
  if (!data) {
    const row = await one(ctx.db, 'SELECT * FROM loyalty_settings WHERE id=1')
    return {
      active: !!row.active,
      version: row.version,
      levels: JSON.parse(row.levels).map(({ name, minimum, bps }) => ({
        name,
        minimum: amount(minimum),
        percent: amount(bps, 2),
      })),
      issued: row.issued,
      repeatOrders: row.repeat_orders,
    }
  }
  const active = flag(data.active)
  const version = integer(data.version, 0, Number.MAX_SAFE_INTEGER - 1)
  requireThat(Array.isArray(data.levels) && data.levels.length >= 1 && data.levels.length <= 5)
  const levels = []
  for (const level of data.levels) {
    const name = text(level?.name, 32, 1)
    requireThat(!/[\r\n\t\u2028\u2029]/.test(name) && !levels.some((item) => item.name === name))
    const minimum = micro(level.minimum, UNIT, MAX_PRICE * 10)
    const bps = basisPoints(level.percent)
    const last = levels.at(-1)
    requireThat(last ? minimum > last.minimum && bps > last.bps : minimum === UNIT)
    levels.push({ name, minimum, bps })
  }
  const result = await run(ctx.db,
    'UPDATE loyalty_settings SET active=?,levels=?,version=version+1 WHERE id=1 AND version=?',
    active, JSON.stringify(levels), version)
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true, version: version + 1 }
}

const eligible = (row) => row.origin === 'local' && row.state === 'delivered' && row.verified != null &&
  (row.amount >= UNIT || row.coupon?.startsWith('!') === true)

export async function canClaim(ctx, row) {
  return eligible(row) && !!await one(ctx.db, 'SELECT 1 FROM loyalty_settings WHERE id=1 AND active=1')
}

export async function claimLoyalty(ctx, row) {
  requireThat(eligible(row), 409, 'loyalty_unavailable')
  let key = row.coupon
  if (!key?.startsWith('!')) {
    key = await internalCode(ctx, await memberCard(ctx, row.id))
    await run(
      ctx.db,
      `INSERT INTO loyalty_members(code,first_order,credit)
       SELECT ?,id,amount FROM orders
       WHERE id=? AND origin='local' AND state='delivered' AND verified IS NOT NULL AND amount>=? AND created>?
         AND (coupon IS NULL OR coupon>='-') AND EXISTS(SELECT 1 FROM loyalty_settings WHERE id=1 AND active=1)
       ON CONFLICT(first_order) DO NOTHING`,
      key, row.id, UNIT, nowOf(ctx) - WEEK,
    )
  }
  const member = await one(ctx.db,
    `SELECT m.first_order,m.credit,s.levels FROM loyalty_members m
      JOIN loyalty_settings s ON s.id=1 AND s.active=1 WHERE m.code=?`, key)
  requireThat(member, 409, 'loyalty_unavailable')
  const level = JSON.parse(member.levels).reverse().find((item) => item.minimum <= member.credit)
  requireThat(level, 409, 'loyalty_unavailable')
  return { code: await memberCard(ctx, member.first_order), name: level.name, percent: amount(level.bps, 2) }
}
