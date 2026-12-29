import { all, id, json, nowOf, one, Problem, requireThat, run, same, sql, tag, vault, WEEK } from './basic.js'

const partSize = 256 * 1024
const maxBytes = 64 * 1024 * 1024
const limitBytes = 128 * 1024 * 1024
const maxFiles = 512
const ticketLifetime = 10 * 60 * 1000
const ticketLabel = 'digital-download:v1'
const ticketPattern = /^(o_[0-9a-f]{32})\.(f_[0-9a-f]{32})\.([1-9][0-9]{0,15})\.([0-9a-f]{64})$/
const removable = `NOT EXISTS (SELECT 1 FROM digital_products WHERE file_id=digital_files.id)
  AND NOT EXISTS (SELECT 1 FROM digital_orders d JOIN orders o ON o.id=d.order_id
    WHERE d.file_id=digital_files.id AND o.created>?)`

function checkedId(value) {
  requireThat(typeof value === 'string' && /^f_[0-9a-f]{32}$/.test(value), 404, 'not_found')
  return value
}

export async function listFiles(ctx) {
  const rows = await all(ctx.db,
    `SELECT id,name,size,ready,created AS createdAt,(${removable}) AS removable
      FROM digital_files ORDER BY created DESC,id DESC`,
    nowOf(ctx) - WEEK,
  )
  return {
    files: rows.map((row) => ({ ...row, ready: !!row.ready, removable: !!row.removable })),
    usedBytes: rows.reduce((total, row) => total + row.size, 0),
    limitBytes,
    maxBytes,
    partSize,
    maxFiles,
  }
}

export async function beginFile(ctx, { name, size }) {
  const filename = typeof name === 'string' ? name.trim() : ''
  requireThat(
    filename && filename.length <= 180 && !/^[.]+$/.test(filename) &&
      !/[/\\\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(name) &&
      Number.isSafeInteger(size) && size > 0,
    400, 'invalid_digital_file',
  )
  requireThat(size <= maxBytes, 413, 'file_too_large')
  const fileId = id('f_')
  const result = await run(ctx.db,
    `INSERT INTO digital_files(id,name,size,part_size,created)
     SELECT ?,?,?,?,? WHERE (SELECT count(*)<? AND coalesce(sum(size),0)<=? FROM digital_files)`,
    fileId, filename, size, partSize, nowOf(ctx), maxFiles, limitBytes - size,
  )
  requireThat(result.meta.changes, 409, 'file_quota')
  return { ok: true, id: fileId, partSize, parts: Math.ceil(size / partSize) }
}

function partLength(file, part) {
  requireThat(Number.isSafeInteger(part) && part >= 0 && part < Math.ceil(file.size / file.part_size),
    400, 'invalid_part')
  return Math.min(file.part_size, file.size - part * file.part_size)
}

async function readPart(request, expected) {
  const type = request.headers.get('content-type') ?? ''
  requireThat(/^application\/octet-stream(?:\s*;|$)/i.test(type), 415, 'invalid_part')
  const length = request.headers.get('content-length')
  if (length !== null) {
    requireThat(Number(length) <= expected, 413, 'invalid_part')
    requireThat(/^\d+$/.test(length) && Number(length) === expected, 400, 'invalid_part')
  }
  const reader = request.body?.getReader()
  requireThat(reader, 400, 'invalid_part')
  const bytes = new Uint8Array(expected)
  let offset = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (offset + value.byteLength > expected) {
        await reader.cancel().catch(() => {})
        throw new Problem(413, 'invalid_part')
      }
      bytes.set(value, offset)
      offset += value.byteLength
    }
    requireThat(offset === expected, 400, 'invalid_part')
    return bytes
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem(400, 'invalid_part')
  } finally {
    reader.releaseLock()
  }
}

function algorithm(file, part, iv) {
  const label = ['digital-part:v1', file.id, part, file.size, file.part_size, file.name]
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(JSON.stringify(label)) }
}

function decodeCipher(value) {
  if (typeof value !== 'string') return new Uint8Array(value)
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value)
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function decryptPart(ctx, file, part, stored = file) {
  const expected = partLength(file, part)
  requireThat(stored?.bytes === expected, 503, 'unavailable')
  try {
    const plaintext = await crypto.subtle.decrypt(
      algorithm(file, part, new Uint8Array(stored.iv)), await vault(ctx), decodeCipher(stored.sealed),
    )
    requireThat(plaintext.byteLength === expected, 503, 'unavailable')
    return new Uint8Array(plaintext)
  } catch {
    throw new Problem(503, 'unavailable')
  }
}

export async function uploadPart(ctx, fileId, part, request) {
  const file = await one(ctx.db,
    'SELECT id,name,size,part_size FROM digital_files WHERE id=?', checkedId(fileId),
  )
  requireThat(file, 404, 'not_found')
  const bytes = await readPart(request, partLength(file, part))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(algorithm(file, part, iv), await vault(ctx), bytes)
  const sealed = !ctx.quick && Uint8Array.prototype.toBase64 ? new Uint8Array(cipher).toBase64() : cipher
  const result = await run(ctx.db,
    `INSERT INTO digital_parts(file_id,part,bytes,iv,sealed)
     SELECT id,?,?,?,? FROM digital_files WHERE id=? AND ready=0
     ON CONFLICT(file_id,part) DO NOTHING`,
    part, bytes.length, iv.buffer, sealed, fileId,
  )
  if (!result.meta.changes) {
    const stored = await one(ctx.db,
      'SELECT bytes,iv,sealed FROM digital_parts WHERE file_id=? AND part=?', fileId, part,
    )
    requireThat(stored, 404, 'not_found')
    const original = await decryptPart(ctx, file, part, stored)
    requireThat(bytes.every((byte, index) => byte === original[index]), 409, 'part_conflict')
  }
  return { ok: true }
}

export async function finishFile(ctx, fileId) {
  const [, result] = await ctx.db.batch([
    sql(ctx.db,
      `UPDATE digital_files SET ready=1 WHERE id=? AND ready=0 AND
       (SELECT count(*)=(size+part_size-1)/part_size
          AND sum(bytes=min(part_size,size-part*part_size))=count(*)
        FROM digital_parts WHERE file_id=digital_files.id)`,
      checkedId(fileId),
    ),
    sql(ctx.db, 'SELECT id,name,size,ready FROM digital_files WHERE id=?', fileId),
  ])
  const [file] = result.results
  requireThat(file, 404, 'not_found')
  requireThat(file.ready, 409, 'file_incomplete')
  return { ok: true, ...file, ready: true }
}

export async function removeFile(ctx, fileId) {
  const result = await run(ctx.db,
    `DELETE FROM digital_files WHERE id=? AND ${removable}`, checkedId(fileId), nowOf(ctx) - WEEK,
  )
  if (!result.meta.changes) {
    requireThat(await one(ctx.db, 'SELECT 1 FROM digital_files WHERE id=?', fileId), 404, 'not_found')
    throw new Problem(409, 'file_in_use')
  }
  return { ok: true }
}

async function orderFile(ctx, order, part) {
  const includePart = part !== undefined
  if (includePart) requireThat(Number.isSafeInteger(part) && part >= 0 && part < 1024, 400, 'invalid_part')
  const file = await one(ctx.db,
    `SELECT f.id,f.name,f.size,f.part_size,o.created${includePart ? ',p.bytes,p.iv,p.sealed' : ''}
     FROM orders o JOIN digital_orders d ON d.order_id=o.id JOIN digital_files f ON f.id=d.file_id
     ${includePart ? 'LEFT JOIN digital_parts p ON p.file_id=f.id AND p.part=?' : ''}
     WHERE o.id=? AND o.origin='local' AND o.state='delivered' AND o.verified IS NOT NULL
       AND o.created>? AND d.kind IN ('file','content') AND f.ready=1`,
    ...(includePart ? [part] : []), order, nowOf(ctx) - WEEK,
  )
  requireThat(file, 404, 'not_found')
  return file
}

function metadata(file, ticket, expiresAt) {
  const { name, size, part_size: partSize } = file
  return { ticket, name, size, partSize, parts: Math.ceil(size / partSize), expiresAt }
}

export async function grantDownload(ctx, row) {
  const file = await orderFile(ctx, row.id)
  const expiresAt = Math.min(file.created + WEEK, nowOf(ctx) + ticketLifetime)
  const body = `${row.id}.${file.id}.${expiresAt}`
  const ticket = body + '.' + await tag(ctx, ticketLabel, body)
  requireThat(expiresAt > nowOf(ctx), 404, 'not_found')
  return metadata(file, ticket, expiresAt)
}

export async function readDownload(ctx, { ticket, part }) {
  const match = typeof ticket === 'string' && ticketPattern.exec(ticket)
  requireThat(match, 404, 'not_found')
  const [, order, fileId, expiry, mac] = match
  const body = `${order}.${fileId}.${expiry}`
  requireThat(same(mac, await tag(ctx, ticketLabel, body)), 404, 'not_found')
  const expiresAt = Number(expiry)
  requireThat(expiresAt > nowOf(ctx), 410, 'download_expired')
  const file = await orderFile(ctx, order, part)
  requireThat(file.id === fileId && expiresAt <= file.created + WEEK, 404, 'not_found')
  const bytes = part === undefined ? null : await decryptPart(ctx, file, part)
  requireThat(expiresAt > nowOf(ctx), 410, 'download_expired')
  if (!bytes) return json(metadata(file, ticket, expiresAt))
  return new Response(bytes, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment',
      'content-length': String(bytes.length),
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow, noarchive',
    },
  })
}
