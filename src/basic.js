export class Problem extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}
export function requireThat(ok, status = 400, code = 'bad_request') {
  if (!ok) throw new Problem(status, code)
}
export const DAY = 86400000
export const WEEK = DAY * 7
export const UNIT = 1000000
export const MIN_RETAIL = 100000
export const MAX_PRICE = 1000000 * UNIT
export function amount(n, decimals = 6) {
  const raw = BigInt(n)
  if (raw < 0n) throw new Error('invalid_amount')
  const value = raw.toString().padStart(decimals + 1, '0')
  return (value.slice(0, -decimals) + '.' + value.slice(-decimals)).replace(/\.?0+$/, '')
}
export const retailMinimum = (ctx) => ctx.minRetail ?? MIN_RETAIL
export const retailPrice = (ctx, input, max) => micro(input, retailMinimum(ctx), max)
export function micro(input, min = UNIT, max = MAX_PRICE) {
  requireThat(typeof input === 'string' && /^(0|[1-9][0-9]{0,8})(?:\.[0-9]{1,6})?$/.test(input))
  const [a, b = ''] = input.split('.')
  const value = Number(a) * UNIT + Number(b.padEnd(6, '0'))
  requireThat(Number.isSafeInteger(value) && value >= min && value <= max)
  return value
}
export function text(value, max, min = 0) {
  const s = typeof value === 'string' ? value.trim() : value == null && !min ? '' : null
  requireThat(
    s !== null &&
      s.length >= min &&
      s.length <= max &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s),
  )
  return s
}
export function flag(value, fallback) {
  if (value === undefined && fallback != null) return +fallback
  requireThat(typeof value === 'boolean')
  return +value
}
export function integer(value, min, max) {
  requireThat(Number.isSafeInteger(value) && value >= min && value <= max)
  return value
}
export const sql = (db, query, ...values) =>
  values.length ? db.prepare(query).bind(...values) : db.prepare(query)
export const one = (db, q, ...args) => sql(db, q, ...args).first()
export const all = async (db, q, ...args) => (await sql(db, q, ...args).all()).results
export const run = (db, q, ...args) => sql(db, q, ...args).run()
export const id = (prefix = '') => prefix + hex(crypto.getRandomValues(new Uint8Array(16)))
export const hex = (bytes) => [...new Uint8Array(bytes)].map((n) => n.toString(16).padStart(2, '0')).join('')
const encode = (value) => new TextEncoder().encode(value)
export const digest = async (value) => hex(await crypto.subtle.digest('SHA-256', encode(value)))
export function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
export function shopSecret(env) {
  const k = env.SHOP_KEY
  requireThat(
    typeof k === 'string' && /^shop_[a-f0-9]{64}$/.test(k) && new Set(k.slice(5)).size >= 8,
    503,
    'setup_required',
  )
  return k
}
export const adminKey = async (env) => 'admin_' + (await digest('cloud-shop:admin:v1:' + shopSecret(env)))
export function vault(ctx) {
  if (!ctx.key)
    ctx.key = crypto.subtle
      .digest('SHA-256', encode('cloud-shop:vault:v1:' + shopSecret(ctx.env)))
      .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']))
  return ctx.key
}
const to64 = (b) => {
  const bytes = new Uint8Array(b)
  if (bytes.toBase64) return bytes.toBase64()
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}
const from64 = (b) => Uint8Array.fromBase64 ? Uint8Array.fromBase64(b) : Uint8Array.from(atob(b), (c) => c.charCodeAt(0))
export async function seal(ctx, label, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encode(label) },
    await vault(ctx),
    encode(value),
  )
  return to64(iv) + '.' + to64(cipher)
}
export async function unseal(ctx, label, sealed) {
  const [iv, data] = sealed.split('.')
  const raw = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: from64(iv), additionalData: encode(label) },
    await vault(ctx),
    from64(data),
  )
  return new TextDecoder().decode(raw)
}
export async function tag(ctx, label, value) {
  if (!ctx.mac)
    ctx.mac = crypto.subtle.importKey(
      'raw',
      encode('cloud-shop:tags:v1:' + shopSecret(ctx.env)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
  return hex(await crypto.subtle.sign('HMAC', await ctx.mac, encode(label + '\0' + value)))
}
export const nowOf = (ctx) => (ctx.clock ? ctx.clock() : Date.now())
export function safeId(value) {
  requireThat(typeof value === 'string' && /^[a-z0-9_]{1,64}$/.test(value))
  return value
}
export const json = (data, status = 200, headers = {}) =>
  Response.json(data, {
    status,
    headers: {
      ...headers,
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
    },
  })
export async function readText(request, max) {
  requireThat(Number(request.headers.get('content-length')) <= max, 413)
  const reader = request.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let bytes = 0,
    out = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > max) {
        await reader.cancel()
        throw new Problem(413, 'bad_request')
      }
      out += decoder.decode(value, { stream: true })
    }
    return out + decoder.decode()
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(400, 'bad_request')
  }
}

export function jsonObject(raw) {
  try {
    const data = JSON.parse(raw)
    requireThat(data && typeof data === 'object' && !Array.isArray(data))
    return data
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(400, 'bad_request')
  }
}

export async function bodyOf(request, max = 66000) {
  requireThat(/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? ''), 415)
  return jsonObject((await readText(request, max)).replace(/^\ufeff/, ''))
}
