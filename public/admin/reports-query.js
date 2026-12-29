import { api } from './api.js'
import { Problem } from './values.js'

const day = 86400000
export const vip = '@VIP'
export const couponName = (code, prefix = '') => code === vip ? '会员折扣' : prefix + code

export const statuses = new Map([
  ['all', '全部状态'],
  ['verified', '已成交（全部核收）'],
  ['manual', '待人工交付'],
  ['api', '接口待处理'],
  ['review', '待复核'],
  ['delivered', '已交付'],
  ['pending', '待付款'],
  ['partial', '部分付款'],
  ['confirming', '确认中'],
  ['paid', '已核收待处理'],
  ['procuring', '采购中'],
  ['expired', '已过期'],
  ['creating', '创建中'],
])

function validDay(value) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

export function reportParams(input) {
  const fields = {
    from: validDay,
    to: validDay,
    product: (v) => /^p_[a-f0-9]{32}$/.test(v),
    market: (v) => /^[1-9]\d{0,9}\/0x[a-f0-9]{40}$/.test(v),
    status: (v) => statuses.has(v),
    cursor: (v) => /^\d{1,15}\.o_[a-f0-9]{32}$/.test(v),
  }
  const params = new URLSearchParams()
  for (const [name, value] of input) {
    if (!Object.hasOwn(fields, name) || params.has(name) || !fields[name](value))
      throw new Problem('bad_request')
    params.set(name, value)
  }
  if (params.has('from') && params.has('to')) {
    const from = Date.parse(params.get('from'))
    const to = Date.parse(params.get('to'))
    if (!(from <= to && to - from < day * 366)) throw new Problem('bad_request')
  }
  return params
}

export async function requestReport(filters, coupon = '', csv = false) {
  const params = reportParams(filters)
  const suffix = params.size ? '?' + params : ''
  const check = (result) => {
    if ((result?.filters?.market ?? null) !== params.get('market')) throw new Problem('conflict')
    return result
  }
  if (!csv && !coupon) return check(await api('/reports' + suffix))
  if (typeof coupon !== 'string' || (coupon && coupon !== vip && !/^[A-Z0-9_-]{3,24}$/.test(coupon)))
    throw new Problem('bad_request')
  const path = '/api/admin/reports' + (csv ? '/orders.csv' : '') + suffix
  const headers = { Accept: csv ? 'text/csv' : 'application/json' }
  if (coupon) headers['X-Report-Coupon'] = coupon
  try {
    const response = await fetch(path, {
      credentials: 'same-origin',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(45000),
      headers,
    })
    if (response.status === 401) throw new Problem('unauthorized', 401)
    if (csv) {
      if (!response.ok || !/^text\/csv(?:;|$)/i.test(response.headers.get('content-type')))
        throw new Problem('unavailable')
      if (coupon && response.headers.get('x-report-scope') !== 'coupon') throw new Problem('conflict')
      if (response.headers.get('x-report-market') !== params.get('market')) throw new Problem('conflict')
      return response
    }
    const result = await response.json()
    if (!response.ok) throw new Problem(result?.error || 'unavailable', response.status)
    if (result?.couponFilter !== coupon) throw new Problem('conflict')
    return check(result)
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem('unavailable')
  }
}
