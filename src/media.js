import { all, id, one, Problem, requireThat, run, text } from './basic.js'

const targetPattern = /^(?:logo|p_[a-f0-9]{32})$/
const versionPattern = /^[a-f0-9]{32}$/
const maxBytes = 65536
const valid = (condition) => requireThat(condition, 400, 'invalid_image')

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let n = i
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

function checksum(bytes, start, end) {
  let n = -1
  for (let i = start; i < end; i++) n = (n >>> 8) ^ crcTable[(n ^ bytes[i]) & 255]
  return ~n >>> 0
}

async function validateRows(parts, stride, height) {
  let part = 0
  let position = 0
  const stream = new ReadableStream({
    pull(controller) {
      const bytes = parts[part]
      if (!bytes) return controller.close()
      const slice = bytes.subarray(position, position + 1024)
      position += slice.length
      if (position === bytes.length) {
        part++
        position = 0
      }
      controller.enqueue(slice)
    },
  }).pipeThrough(new DecompressionStream('deflate'))
  const reader = stream.getReader()
  const expected = stride * height
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      valid(offset + value.length <= expected)
      for (let i = (stride - offset % stride) % stride; i < value.length; i += stride) valid(value[i] <= 4)
      offset += value.length
    }
    valid(offset === expected)
  } finally {
    await reader.cancel()
  }
}

async function decodePng(encoded, logo) {
  valid(typeof encoded === 'string' && encoded.length > 0)
  requireThat(encoded.length <= Math.ceil(maxBytes / 3) * 4, 413, 'invalid_image')
  try {
    const binary = atob(encoded)
    requireThat(binary.length <= maxBytes, 413, 'invalid_image')
    valid(binary.length >= 58 && btoa(binary) === encoded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
    const view = new DataView(bytes.buffer)
    valid(view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a)
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    valid(logo
      ? width === height && width >= 64 && width <= 256
      : width * 3 === height * 4 && width >= 128 && width <= 640)
    valid(bytes[24] === 8 && (bytes[25] === 6 || bytes[25] === 2))
    valid(bytes[26] === 0 && bytes[27] === 0 && bytes[28] === 0)
    const parts = []
    let offset = 8
    for (;;) {
      valid(offset + 12 <= bytes.length)
      const size = view.getUint32(offset)
      const end = offset + 8 + size
      valid(end + 4 <= bytes.length && checksum(bytes, offset + 4, end) === view.getUint32(end))
      const type = binary.slice(offset + 4, offset + 8)
      if (offset === 8) valid(type === 'IHDR' && size === 13)
      else if (type === 'IEND') {
        valid(size === 0 && end + 4 === bytes.length && parts.length > 0)
        break
      } else {
        valid(type === 'IDAT' && size > 0 && parts.length < 64)
        parts.push(bytes.subarray(offset + 8, end))
      }
      offset = end + 4
    }
    await validateRows(parts, width * (bytes[25] === 6 ? 4 : 3) + 1, height)
    return { width, height, png: bytes.buffer }
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(400, 'invalid_image')
  }
}

export function mediaFields(ctx, row, logo = false) {
  const { media_version: version, media_alt: alt } = row
  const target = logo ? 'logo' : row.id
  if (ctx.demo || !alt || !versionPattern.test(version) || !targetPattern.test(target)) return {}
  const url = '/media/' + target + '/' + version + '.png'
  return logo ? { logo: url, logoAlt: alt } : { image: url, imageAlt: alt }
}

export async function readMedia(ctx, params) {
  requireThat(ctx.session, 401, 'unauthorized')
  requireThat(!params.size)
  if (ctx.demo) return { items: [] }
  const rows = await all(ctx.db,
    'SELECT target,version,alt,enabled,width,height,length(png) AS bytes FROM shop_media ORDER BY target LIMIT 201',
  )
  return { items: rows.map((row) => ({ ...row, enabled: !!row.enabled })) }
}

export async function writeMedia(ctx, data) {
  requireThat(ctx.session, 401, 'unauthorized')
  requireThat(!ctx.demo, 403, 'demo_only')
  const { target, version, enabled } = data
  requireThat(typeof target === 'string' && targetPattern.test(target))
  requireThat(version === null || (typeof version === 'string' && versionPattern.test(version)))
  const count = Object.keys(data).length
  const next = id()
  let result
  if (enabled !== undefined) {
    requireThat(count === 3 && version && typeof enabled === 'boolean')
    result = await run(ctx.db,
      'UPDATE shop_media SET enabled=?,version=? WHERE target=? AND version=? AND enabled<>?',
      +enabled, next, target, version, +enabled,
    )
  } else {
    const alt = text(data.alt, 120, 1)
    requireThat(!/[\r\n\t\u2028\u2029]/.test(alt))
    if (data.png === undefined) {
      requireThat(count === 3 && version)
      result = await run(ctx.db,
        'UPDATE shop_media SET alt=?,version=? WHERE target=? AND version=? AND alt<>?',
        alt, next, target, version, alt,
      )
    } else {
      requireThat(count === 4)
      const logo = target === 'logo'
      if (!logo) requireThat(await one(ctx.db, 'SELECT 1 FROM products WHERE id=?', target), 404, 'not_found')
      const { width, height, png } = await decodePng(data.png, logo)
      result = version
        ? await run(ctx.db,
          'UPDATE shop_media SET version=?,alt=?,width=?,height=?,png=? WHERE target=? AND version=?',
          next, alt, width, height, png, target, version,
        )
        : await run(ctx.db,
          `INSERT INTO shop_media(target,product,version,alt,width,height,png)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(target) DO NOTHING`,
          target, logo ? null : target, next, alt, width, height, png,
        )
    }
  }
  requireThat(result.meta.changes === 1, 409, 'conflict')
  return { ok: true, version: next }
}

export async function serveMedia(ctx, request, url) {
  const match = /^(\/api\/admin)?\/media\/(logo|p_[a-f0-9]{32})\/([a-f0-9]{32})\.png$/.exec(url.pathname)
  requireThat(match && !url.search && !ctx.demo, 404, 'not_found')
  const [, admin, target, version] = match
  requireThat(!admin || ctx.session, 401, 'unauthorized')
  const etag = '"' + version + '"'
  const cached = !admin && request.headers.get('if-none-match')?.split(',')
    .some((value) => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag)
  const body = request.method !== 'HEAD' && !cached
  const visible = admin ? '' : `AND enabled=1 AND (target='logo' OR EXISTS (
    SELECT 1 FROM products WHERE id=shop_media.product AND active=1))`
  let row
  try {
    row = await one(ctx.db,
      `SELECT length(png) AS bytes${body ? ',png' : ''} FROM shop_media
       WHERE target=? AND version=? ${visible}`,
      target, version,
    )
  } catch (err) {
    if (!/no such table: (?:main\.)?(?:shop_media|products)\b/.test(err?.message)) throw err
  }
  requireThat(row, 404, 'not_found')
  const headers = {
    'content-type': 'image/png',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...(admin
      ? { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow, noarchive' }
      : { 'cache-control': 'public, max-age=0, must-revalidate, no-transform', etag }),
  }
  if (cached) return new Response(null, { status: 304, headers })
  headers['content-length'] = String(row.bytes)
  return new Response(body ? new Uint8Array(row.png) : null, { headers })
}
