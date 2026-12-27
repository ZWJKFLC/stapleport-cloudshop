import { Problem } from './values.js'

export const roles = new Map([
  ['support', { name: '客服', icon: 'support', scope: '查看、回复和关闭售后工单' }],
  ['inventory', { name: '库存员', icon: 'box', scope: '只读商品名称、规格和库存数量' }],
])

export const ticketFilters = new Map([
  ['all', '全部工单'],
  ['open', '待回复'],
  ['replied', '已回复'],
  ['closed', '已关闭'],
])

export const staffKey = /^staff_[a-f0-9]{64}$/
const memberId = /^m_[a-f0-9]{32}$/
const orderId = /^o_[a-f0-9]{32}$/
const ticketCursor = /^[0-9]{1,15}\.o_[a-f0-9]{32}$/
const validVersion = (version) => Number.isSafeInteger(version) && version >= 0 && version <= 80
const validCursor = (cursor) => typeof cursor === 'string' && ticketCursor.test(cursor)

export function memberInfo(member) {
  if (typeof member?.id !== 'string' || !memberId.test(member.id) || !roles.has(member.role) ||
      typeof member.name !== 'string' || !member.name.trim() || !Number.isSafeInteger(member.createdAt))
    throw new Problem('unavailable')
  const { id, name, role, createdAt } = member
  return { id, name, role, createdAt }
}

export function ticketId(id) {
  if (typeof id !== 'string' || !orderId.test(id)) throw new Problem('not_found')
  return id
}

export function ticketQuery(filter = 'all', cursor) {
  if (!ticketFilters.has(filter) || (cursor != null && !validCursor(cursor))) throw new Problem('bad_request')
  const params = new URLSearchParams({ filter })
  if (cursor) params.set('cursor', cursor)
  return '?' + params
}

async function request(path, body) {
  const writing = body !== undefined
  const fallback = writing ? 'uncertain' : 'unavailable'
  try {
    const response = await fetch('/api/team/' + path, {
      method: writing ? 'POST' : 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'same-origin',
      headers: writing
        ? { 'Content-Type': 'application/json', Accept: 'application/json' }
        : { Accept: 'application/json' },
      signal: AbortSignal.timeout(45000),
      body: writing ? JSON.stringify(body) : undefined,
    })
    if (response.status === 401) throw new Problem('unauthorized', 401)
    const result = await response.json()
    if (!response.ok) throw new Problem(result?.error || fallback, response.status)
    if (!result || typeof result !== 'object' || (writing && result.ok !== true)) throw new Problem(fallback)
    return result
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem(fallback)
  }
}

function identity({ member, expiresAt }) {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) throw new Problem('unavailable')
  return { member: memberInfo(member), expiresAt }
}

export const teamApi = {
  async session() {
    return identity(await request('session'))
  },
  async login(key) {
    if (typeof key !== 'string' || !staffKey.test(key)) throw new Problem('invalid_staff_key')
    return identity(await request('login', { key }))
  },
  logout() {
    return request('logout', {})
  },
  async stock() {
    const { products } = await request('stock')
    if (!Array.isArray(products)) throw new Problem('unavailable')
    return products
  },
  async tickets(filter, cursor) {
    const { tickets, next } = await request('tickets' + ticketQuery(filter, cursor))
    if (!Array.isArray(tickets) || (next != null && !validCursor(next))) throw new Problem('unavailable')
    return { tickets, next }
  },
  async ticket(id) {
    const { ticket } = await request('tickets/' + ticketId(id))
    if (ticket?.id !== id || !Array.isArray(ticket.messages) || !Array.isArray(ticket.items) ||
        !ticket.messages.every((item) => ['buyer', 'merchant'].includes(item?.role) && typeof item.body === 'string') ||
        !validVersion(ticket.version) || !Number.isSafeInteger(ticket.accessUntil) ||
        typeof ticket.expired !== 'boolean' || !['open', 'replied', 'closed'].includes(ticket.ticketStatus))
      throw new Problem('unavailable')
    return ticket
  },
  async update(id, version, change) {
    if (!validVersion(version)) throw new Problem('bad_request')
    const path = 'tickets/' + ticketId(id)
    if (change.close === true) return request(path, { version, close: true })
    const body = typeof change.body === 'string' && change.body.trim()
    if (!body || body.length > 800) throw new Problem('bad_request')
    return request(path, { version, body })
  },
}
