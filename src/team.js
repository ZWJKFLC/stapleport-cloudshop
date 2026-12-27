import { confirm } from './auth.js'
import {
  all, bodyOf, id, integer, json, nowOf, one, Problem, requireThat, seal, sql, tag, text, unseal, WEEK,
} from './basic.js'
import { parseCursor } from './settlement.js'

const limit = 12
const pageSize = 40
const duration = 2 * 3600
const cookieName = '__Host-shop-team'
const cookie = (token, age) =>
  `${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`
const memberFields = 'id,name,role,created AS createdAt'
const activeSession = 'id=? AND session_hash=? AND role=? AND expires>? AND revoked IS NULL'
const ticketScope = "o.ticket IS NOT NULL AND o.origin<>'deposit' AND o.ticket IN ('open','replied','closed')"
const visibleMessage = "m.role IN ('buyer','merchant')"

function fields(data, allowed) {
  requireThat(Object.keys(data).every((key) => allowed.includes(key)))
}

function parameters(params, allowed) {
  for (const name of params.keys())
    requireThat(allowed.includes(name) && params.getAll(name).length === 1)
}

async function audited(ctx, statement, memberId, action, now, orderId = null) {
  const record = sql(
    ctx.db,
    'INSERT INTO team_log(member_id,action,order_id,created) SELECT ?,?,?,? WHERE changes()=1',
    memberId, action, orderId, now,
  )
  const [, log] = await ctx.db.batch([statement, record])
  return log.meta.changes > 0
}

async function history(ctx, params) {
  parameters(params, ['cursor'])
  const cursor = params.get('cursor')
  const args = []
  if (cursor !== null) {
    requireThat(/^[1-9][0-9]{0,15}$/.test(cursor))
    args.push(integer(Number(cursor), 1, Number.MAX_SAFE_INTEGER))
  }
  const rows = await all(
    ctx.db,
    `SELECT l.id,l.action,l.member_id AS memberId,m.name,m.role,l.order_id AS orderId,l.created AS createdAt
     FROM team_log l JOIN team_members m ON m.id=l.member_id
     ${args.length ? 'WHERE l.id<?' : ''} ORDER BY l.id DESC LIMIT ${pageSize + 1}`,
    ...args,
  )
  const entries = rows.slice(0, pageSize)
  return { entries, next: rows.length > pageSize ? String(entries.at(-1).id) : null }
}

export async function adminTeam(ctx, suffix, params, data) {
  requireThat(!ctx.demo, 403, 'demo_only')
  requireThat(ctx.session, 401, 'unauthorized')
  if (suffix === '/team/log' && data === undefined) return history(ctx, params)
  requireThat(suffix === '/team', 404, 'not_found')
  parameters(params, [])
  if (data === undefined) {
    const members = await all(ctx.db,
      `SELECT ${memberFields} FROM team_members WHERE revoked IS NULL ORDER BY created DESC,id DESC LIMIT ${limit}`)
    return { members, limit }
  }
  await confirm(ctx, data.key)
  const now = nowOf(ctx)
  if (data.action === 'revoke') {
    fields(data, ['action', 'key', 'id'])
    requireThat(typeof data.id === 'string' && /^m_[a-f0-9]{32}$/.test(data.id))
    const revoke = sql(ctx.db,
      `UPDATE team_members SET revoked=?,key_hash=NULL,session_hash=NULL,expires=NULL
       WHERE id=? AND revoked IS NULL`, now, data.id)
    requireThat(await audited(ctx, revoke, data.id, 'revoke', now), 409, 'conflict')
    return { ok: true }
  }
  fields(data, ['action', 'key', 'name', 'role'])
  requireThat(data.action === 'create' && ['support', 'inventory'].includes(data.role))
  const name = text(data.name, 32, 1)
  requireThat(!/[\r\n\t\u2028\u2029]/.test(name))
  requireThat(await one(ctx.db, 'SELECT id FROM shop WHERE id=1'), 409, 'shop_required')
  const member = { id: id('m_'), name, role: data.role, createdAt: now }
  const key = id('staff_') + id()
  const create = sql(ctx.db,
    `INSERT INTO team_members(id,name,role,created,key_hash)
     SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM team_members WHERE revoked IS NULL)<?`,
    member.id, name, member.role, now, await tag(ctx, 'staff-key', key), limit)
  requireThat(await audited(ctx, create, member.id, 'create', now), 409, 'team_limit')
  return { ok: true, member, key }
}

async function login(ctx, data) {
  fields(data, ['key'])
  requireThat(typeof data.key === 'string' && /^staff_[a-f0-9]{64}$/.test(data.key), 401, 'unauthorized')
  const hash = await tag(ctx, 'staff-key', data.key)
  const member = await one(ctx.db,
    `SELECT ${memberFields} FROM team_members WHERE key_hash=? AND revoked IS NULL`, hash)
  requireThat(member, 401, 'unauthorized')
  const token = id() + id()
  const session = await tag(ctx, 'staff-session', token)
  const now = nowOf(ctx)
  const expiresAt = now + duration * 1000
  const save = sql(ctx.db,
    `UPDATE team_members SET session_hash=?,expires=? WHERE id=? AND key_hash=? AND revoked IS NULL`,
    session, expiresAt, member.id, hash)
  requireThat(await audited(ctx, save, member.id, 'login', now), 401, 'unauthorized')
  return json({ ok: true, member, expiresAt }, 200, { 'set-cookie': cookie(token, duration) })
}

async function authorize(ctx, request) {
  const tokens = (request.headers.get('cookie') || '').split(';')
    .map((part) => part.trim()).filter((part) => part.startsWith(cookieName + '='))
  const token = tokens[0]?.slice(cookieName.length + 1)
  requireThat(tokens.length === 1 && /^[a-f0-9]{64}$/.test(token), 401, 'unauthorized')
  const hash = await tag(ctx, 'staff-session', token)
  const row = await one(ctx.db,
    `SELECT ${memberFields},expires FROM team_members WHERE session_hash=? AND expires>? AND revoked IS NULL`,
    hash, nowOf(ctx))
  requireThat(row, 401, 'unauthorized')
  const { expires, ...member } = row
  return { member, expiresAt: expires, auth: [member.id, hash, member.role] }
}

async function logout(ctx, session, data) {
  fields(data, [])
  const now = nowOf(ctx)
  const expire = sql(ctx.db,
    `UPDATE team_members SET session_hash=NULL,expires=NULL WHERE ${activeSession}`, ...session.auth, now)
  requireThat(await audited(ctx, expire, session.member.id, 'logout', now), 401, 'unauthorized')
  return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) })
}

const authorized = `EXISTS (SELECT 1 FROM team_members WHERE ${activeSession})`
const ticketFields = `SELECT o.id,o.name,o.state,o.created AS createdAt,o.ticket AS ticketStatus,
  (SELECT variant FROM order_options WHERE order_id=o.id) AS variant,
  COALESCE((SELECT SUM(qty) FROM cart_lines WHERE order_id=o.id),o.qty) AS quantity
  FROM orders o WHERE ${ticketScope}`

function summary(row, now) {
  const accessUntil = row.createdAt + WEEK
  return { ...row, accessUntil, expired: accessUntil <= now }
}

async function stock(ctx, session) {
  const products = await all(ctx.db,
    `SELECT p.name,x.group_name AS "group",x.variant,
     CASE WHEN p.stock_issue IS NULL THEN p.stock ELSE 0 END AS stock,p.held,p.sold
     FROM products p LEFT JOIN product_options x ON x.product=p.id
     WHERE ${authorized} ORDER BY p.created DESC,p.id DESC LIMIT 200`,
    ...session.auth, nowOf(ctx))
  return { products }
}

async function tickets(ctx, session, params) {
  parameters(params, ['cursor', 'filter'])
  const filter = params.get('filter') ?? 'all'
  requireThat(['all', 'open', 'replied', 'closed'].includes(filter))
  const cursor = params.get('cursor')
  const where = []
  const args = []
  if (filter !== 'all') {
    where.push('o.ticket=?')
    args.push(filter)
  }
  if (cursor !== null) {
    requireThat(/^[0-9]{1,15}\.o_[a-f0-9]{32}$/.test(cursor))
    where.push('(o.created,o.id)<(?,?)')
    args.push(...parseCursor(cursor))
  }
  const now = nowOf(ctx)
  where.push(authorized)
  const rows = await all(ctx.db,
    `${ticketFields} AND ${where.join(' AND ')} ORDER BY o.created DESC,o.id DESC LIMIT ${pageSize + 1}`,
    ...args, ...session.auth, now)
  const tickets = rows.slice(0, pageSize).map((row) => summary(row, now))
  const last = tickets.at(-1)
  return { tickets, next: rows.length > pageSize ? last.createdAt + '.' + last.id : null }
}

async function ticketDetail(ctx, session, orderId) {
  const now = nowOf(ctx)
  const scope = `o.id=? AND ${ticketScope} AND ${authorized}`
  const args = [orderId, ...session.auth, now]
  const [head, lines, thread] = await ctx.db.batch([
    sql(ctx.db, `${ticketFields} AND o.id=? AND ${authorized}`, ...args),
    sql(ctx.db, `SELECT c.name,c.variant,c.qty AS quantity FROM cart_lines c
      JOIN orders o ON o.id=c.order_id WHERE ${scope} ORDER BY c.position LIMIT 10`, ...args),
    sql(ctx.db, `SELECT m.role,m.body,m.created AS createdAt FROM messages m
      JOIN orders o ON o.id=m.order_id WHERE ${scope} AND ${visibleMessage} ORDER BY m.seq LIMIT 80`, ...args),
  ])
  const row = head.results[0]
  requireThat(row, 404, 'not_found')
  const messages = await Promise.all(thread.results.map(async (message) => ({
    role: message.role,
    body: await unseal(ctx, 'message:' + orderId + ':' + message.role, message.body),
    createdAt: message.createdAt,
  })))
  return { ticket: { ...summary(row, now), items: lines.results, messages, version: messages.length } }
}

async function updateTicket(ctx, session, orderId, data) {
  const close = data.close === true
  fields(data, close ? ['version', 'close'] : ['version', 'body'])
  const version = integer(data.version, 0, 80)
  const body = close ? null : await seal(ctx, 'message:' + orderId + ':merchant', text(data.body, 800, 1))
  const now = nowOf(ctx)
  const writable = `o.id=? AND o.ticket IN ('open','replied') AND o.origin<>'deposit'
    AND (SELECT COUNT(*) FROM messages m WHERE m.order_id=o.id AND ${visibleMessage})=?
    AND ${authorized}`
  const args = [orderId, version, ...session.auth, now]
  const statement = close
    ? sql(ctx.db, `UPDATE orders AS o SET ticket='closed' WHERE ${writable}`, ...args)
    : sql(ctx.db, `INSERT INTO messages(order_id,role,body,created)
        SELECT o.id,'merchant',?,? FROM orders o WHERE ${writable} AND o.created>?`,
      body, now, ...args, now - WEEK)
  if (await audited(ctx, statement, session.member.id, close ? 'close' : 'reply', now, orderId))
    return { ok: true }
  const result = await one(ctx.db,
    `SELECT (SELECT o.created FROM orders o WHERE o.id=? AND ${ticketScope}) AS created
     FROM team_members WHERE ${activeSession}`, orderId, ...session.auth, nowOf(ctx))
  requireThat(result, 401, 'unauthorized')
  requireThat(result.created != null, 404, 'not_found')
  requireThat(close || result.created > now - WEEK, 409, 'ticket_expired')
  throw new Problem(409, 'conflict')
}

export async function teamApi(ctx, request, url) {
  requireThat(!ctx.demo, 403, 'demo_only')
  const path = url.pathname
  const post = request.method === 'POST'
  requireThat(post || request.method === 'GET', 405, 'method_not_allowed')
  requireThat(!url.search || (!post && path === '/api/team/tickets'))
  if (post && path === '/api/team/login') return login(ctx, await bodyOf(request, 1024))
  const session = await authorize(ctx, request)
  if (!post && path === '/api/team/session') return json({ member: session.member, expiresAt: session.expiresAt })
  if (post && path === '/api/team/logout') return logout(ctx, session, await bodyOf(request, 1024))
  if (!post && path === '/api/team/stock') {
    requireThat(session.member.role === 'inventory', 403, 'forbidden')
    return json(await stock(ctx, session))
  }
  const match = /^\/api\/team\/tickets\/(o_[a-f0-9]{32})$/.exec(path)
  requireThat(match || (!post && path === '/api/team/tickets'), 404, 'not_found')
  requireThat(session.member.role === 'support', 403, 'forbidden')
  if (!match) return json(await tickets(ctx, session, url.searchParams))
  if (post) return json(await updateTicket(ctx, session, match[1], await bodyOf(request, 8192)))
  return json(await ticketDetail(ctx, session, match[1]))
}
