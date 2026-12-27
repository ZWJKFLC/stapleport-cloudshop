import { all, requireThat } from './basic.js'

export async function shopChanges(ctx, params) {
  requireThat(ctx.session, 401, 'unauthorized')
  requireThat(!ctx.demo, 403, 'demo_only')
  const area = params.get('area')
  const cursor = params.get('cursor')
  requireThat(params.size === Number(area !== null) + Number(cursor !== null))
  const where = []
  const args = []
  if (area !== null) {
    requireThat(['shop', 'catalog', 'partners', 'promotion'].includes(area))
    where.push('area=?')
    args.push(area)
  }
  if (cursor !== null) {
    requireThat(/^[1-9][0-9]{0,15}$/.test(cursor) && Number.isSafeInteger(Number(cursor)))
    where.push('id<?')
    args.push(Number(cursor))
  }
  const rows = await all(ctx.db, `SELECT id,created AS at,area,event,target FROM shop_changes
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 31`, ...args)
  const entries = rows.slice(0, 30)
  return { entries, next: rows.length > 30 ? String(entries.at(-1).id) : null }
}
