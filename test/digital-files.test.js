import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { digitalFileSchema } from '../migrations/digital-files.js'
import { all, id, one, run, WEEK } from '../src/basic.js'
import {
  beginFile, finishFile, grantDownload, listFiles, readDownload, removeFile, uploadPart,
} from '../src/digital-files.js'
import { database } from './database.js'

const MiB = 1024 * 1024
const name = '课程资料 1.zip'
const fail = (task, status, code) => assert.rejects(task, { status, code })
const request = (body, headers) => new Request('https://store.example/upload', {
  method: 'POST', duplex: 'half', body,
  headers: { 'content-type': 'application/octet-stream', ...headers },
})

async function fixture(t) {
  const db = database()
  t.after(() => db.close())
  await db.batch([
    ...digitalFileSchema,
    'CREATE TABLE orders(id TEXT PRIMARY KEY,origin TEXT,state TEXT,verified INTEGER,created INTEGER)',
    'CREATE TABLE digital_products(product TEXT PRIMARY KEY,file_id TEXT REFERENCES digital_files(id))',
    `CREATE TABLE digital_orders(order_id TEXT PRIMARY KEY REFERENCES orders(id),kind TEXT,
      file_id TEXT REFERENCES digital_files(id) ON DELETE SET NULL)`,
  ].map((query) => db.prepare(query)))
  let now = Date.now()
  const ctx = { db, clock: () => now, env: { SHOP_KEY: 'shop_' + id() + id() } }
  async function order(fileId, kind = 'file') {
    const row = { id: id('o_'), created: now }
    await run(db, `INSERT INTO orders VALUES(?,'local','delivered',?,?)`, row.id, now, now)
    await run(db, 'INSERT INTO digital_orders VALUES(?,?,?)', row.id, kind, fileId)
    return row
  }
  async function ready(bytes) {
    const file = await beginFile(ctx, { name, size: bytes.length })
    for (let part = 0; part < file.parts; part++) {
      const start = part * file.partSize
      await uploadPart(ctx, file.id, part, request(bytes.subarray(start, start + file.partSize)))
    }
    return finishFile(ctx, file.id)
  }
  return { db, ctx, order, ready, step(ms) { now += ms } }
}

test('file reservations count drafts, serialize the last free bytes and release interrupted uploads', async (t) => {
  const { ctx, db } = await fixture(t)
  const limits = await listFiles(ctx)
  assert.deepEqual(limits, {
    files: [], usedBytes: 0, maxFiles: 512, partSize: 256 * 1024, limitBytes: 128 * MiB, maxBytes: 64 * MiB,
  })
  for (const value of ['', '  ', '.', '..', 'dir/a', 'x\\a', '\nname', 'a\tb', 'a\u202eb', 'a'.repeat(181), {}])
    await fail(beginFile(ctx, { name: value, size: 1 }), 400, 'invalid_digital_file')
  for (const size of [0, -1, 0.5, '2', null, NaN, Infinity])
    await fail(beginFile(ctx, { name, size }), 400, 'invalid_digital_file')
  await fail(beginFile(ctx, { name, size: limits.maxBytes + 1 }), 413, 'file_too_large')
  const attempts = await Promise.allSettled([1, 2, 3].map(() => beginFile(ctx, { name, size: limits.maxBytes })))
  const created = attempts.filter((r) => r.status === 'fulfilled').map((r) => r.value)
  assert.equal(created.length, 2)
  assert.equal(attempts.find((r) => r.status === 'rejected').reason.code, 'file_quota')
  const [first, second] = created
  assert.equal(first.parts, 256)
  assert.equal(first.partSize, limits.partSize)
  await uploadPart(ctx, first.id, 0, request(randomBytes(first.partSize)))
  const full = await listFiles(ctx)
  assert.equal(full.usedBytes, limits.limitBytes)
  assert(full.files.every((f) => !f.ready && f.removable && f.name === name))
  await fail(beginFile(ctx, { name, size: 1 }), 409, 'file_quota')
  await removeFile(ctx, first.id)
  assert.deepEqual(await all(db, 'SELECT file_id FROM digital_parts'), [])
  await fail(uploadPart(ctx, first.id, 1, request(randomBytes(first.partSize))), 404, 'not_found')
  await fail(finishFile(ctx, first.id), 404, 'not_found')
  await fail(removeFile(ctx, first.id), 404, 'not_found')
  assert.equal((await listFiles(ctx)).usedBytes, limits.maxBytes)
  await removeFile(ctx, second.id)
  assert.deepEqual(await listFiles(ctx), limits)
})

test('the file count limit also applies to tiny drafts', async (t) => {
  const { ctx } = await fixture(t)
  const { maxFiles } = await listFiles(ctx)
  const small = () => beginFile(ctx, { name, size: 1 })
  const first = await small()
  for (let i = 1; i < maxFiles; i++) await small()
  await fail(small(), 409, 'file_quota')
  await removeFile(ctx, first.id)
  assert((await small()).ok)
  assert.equal((await listFiles(ctx)).usedBytes, maxFiles)
})

test('raw blocks are bounded while reading and must have exactly the declared length', async (t) => {
  const { ctx, db } = await fixture(t)
  const file = await beginFile(ctx, { name, size: 5 })
  const put = (req) => uploadPart(ctx, file.id, 0, req)
  for (const part of [-1, null, false, '0', 0.5, 1, 1024])
    await fail(uploadPart(ctx, file.id, part, request('12345')), 400, 'invalid_part')
  await fail(put(request('12345', { 'content-type': 'text/plain' })), 415, 'invalid_part')
  await fail(put(request('12345', { 'content-length': '90' })), 413, 'invalid_part')
  await fail(put(request('12345', { 'content-length': '3' })), 400, 'invalid_part')
  await fail(put(request(null)), 400, 'invalid_part')
  await fail(put(request('1234')), 400, 'invalid_part')
  let cancelled = false
  const oversized = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(3)) },
    cancel() { cancelled = true },
  })
  await fail(put(request(oversized, { 'content-length': '5' })), 413, 'invalid_part')
  assert(cancelled)
  const interrupted = new ReadableStream({ pull(controller) { controller.error(new Error('interrupted')) } })
  await fail(put(request(interrupted)), 400, 'invalid_part')
  assert.deepEqual(await all(db, 'SELECT file_id FROM digital_parts'), [])
  const valid = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2))
      controller.enqueue(Uint8Array.of(3, 4, 5))
      controller.close()
    },
  })
  assert.deepEqual(await put(request(valid)), { ok: true })
  assert.equal((await finishFile(ctx, file.id)).ready, true)
})

test('concurrent writes cannot replace a block or recreate a draft removed while streaming', async (t) => {
  const { ctx, db, order } = await fixture(t)
  const file = await beginFile(ctx, { name, size: 3 })
  const values = ['one', 'two']
  const put = (value) => uploadPart(ctx, file.id, 0, request(value))
  const attempts = await Promise.allSettled(values.map(put))
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
  assert.equal(attempts.find((a) => a.status === 'rejected').reason.code, 'part_conflict')
  await finishFile(ctx, file.id)
  const { ticket } = await grantDownload(ctx, await order(file.id))
  const stored = await readDownload(ctx, { ticket, part: 0 })
  assert.equal(await stored.text(), values[attempts.findIndex((a) => a.status === 'fulfilled')])

  const draft = await beginFile(ctx, { name, size: 3 })
  const started = Promise.withResolvers()
  const data = new ReadableStream({
    pull(controller) { started.resolve(controller) },
  }, { highWaterMark: 0 })
  const pending = uploadPart(ctx, draft.id, 0, request(data))
  const stream = await started.promise
  await removeFile(ctx, draft.id)
  stream.enqueue(Uint8Array.of(4, 5, 6))
  stream.close()
  await fail(pending, 404, 'not_found')
  assert.equal(await one(db, 'SELECT 1 FROM digital_parts WHERE file_id=?', draft.id), null)
})

test('readiness requires the exact block sequence and length, including the last block', async (t) => {
  const { ctx, db } = await fixture(t)
  const draft = await beginFile(ctx, { name, size: 5 })
  await run(db, 'INSERT INTO digital_parts VALUES(?,0,4,zeroblob(12),zeroblob(20))', draft.id)
  await fail(finishFile(ctx, draft.id), 409, 'file_incomplete')
  await run(db, 'UPDATE digital_parts SET part=1')
  await uploadPart(ctx, draft.id, 0, request('12345'))
  await fail(finishFile(ctx, draft.id), 409, 'file_incomplete')
  assert.equal((await listFiles(ctx)).files[0].ready, false)
})

test('out-of-order uploads retry safely and grant byte-exact downloads without disclosing keys', async (t) => {
  const { ctx, db, order } = await fixture(t)
  const bytes = randomBytes(MiB + 37)
  const file = await beginFile(ctx, { name, size: bytes.length })
  const chunk = (part) => bytes.subarray(part * file.partSize, (part + 1) * file.partSize)
  const put = (part, input = chunk(part)) => uploadPart(ctx, file.id, part, request(input))
  await fail(put(file.parts - 1, chunk(0)), 413, 'invalid_part')
  await Promise.all([put(3), put(1), put(4), put(0), put(1)])
  await fail(finishFile(ctx, file.id), 409, 'file_incomplete')
  await fail(put(0, chunk(1)), 409, 'part_conflict')
  await put(2)
  const finished = { ok: true, id: file.id, name, size: bytes.length, ready: true }
  assert.deepEqual(await finishFile(ctx, file.id), finished)
  assert.deepEqual(await finishFile(ctx, file.id), finished)
  await put(0)
  await fail(put(1, chunk(2)), 409, 'part_conflict')
  const stored = await all(db, 'SELECT part,iv,sealed FROM digital_parts ORDER BY part')
  assert.equal(stored.length, file.parts)
  assert.equal(new Set(stored.map((row) => Buffer.from(row.iv).toString('hex'))).size, file.parts)
  for (const row of stored) assert(!Buffer.from(row.sealed).includes(chunk(row.part)))
  if (typeof stored[0].sealed !== 'string')
    await run(db, 'UPDATE digital_parts SET sealed=? WHERE part=0', Buffer.from(stored[0].sealed).toString('base64'))
  await put(0)
  const row = await order(file.id, 'content')
  const grant = await grantDownload(ctx, row)
  const { ticket } = grant
  assert(!ticket.includes(ctx.env.SHOP_KEY) && !ticket.includes(name))
  assert.deepEqual(grant, {
    ticket, name, size: bytes.length, partSize: file.partSize, parts: file.parts, expiresAt: ctx.clock() + 600000,
  })
  const meta = await readDownload(ctx, { ticket })
  assert.equal(meta.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(await meta.json(), grant)
  for (let part = 0; part < file.parts; part++) {
    const response = await readDownload(ctx, { ticket, part })
    assert.equal(response.headers.get('content-type'), 'application/octet-stream')
    assert.equal(response.headers.get('content-disposition'), 'attachment')
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(response.headers.get('content-length'), String(chunk(part).length))
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), chunk(part))
  }
  for (const part of [-1, 0.5, file.parts, null, '0', 1024])
    await fail(readDownload(ctx, { ticket, part }), 400, 'invalid_part')
})

test('an order keeps its attachment after replacement until seven days from checkout', async (t) => {
  const { ctx, db, step, order, ready } = await fixture(t)
  const original = await ready(Buffer.from('old file'))
  const updated = await ready(Buffer.from('new file'))
  const row = await order(original.id)
  await run(db, 'INSERT INTO digital_products VALUES(?,?)', id('p_'), updated.id)
  const blocked = async () => {
    assert((await listFiles(ctx)).files.every((file) => !file.removable))
    await fail(removeFile(ctx, original.id), 409, 'file_in_use')
    await fail(removeFile(ctx, updated.id), 409, 'file_in_use')
  }
  await blocked()
  const first = await grantDownload(ctx, row)
  step(600000)
  await fail(readDownload(ctx, { ticket: first.ticket, part: 0 }), 410, 'download_expired')
  step(WEEK - 600001)
  const { ticket, expiresAt } = await grantDownload(ctx, row)
  assert.equal(expiresAt, row.created + WEEK)
  assert.equal(await (await readDownload(ctx, { ticket, part: 0 })).text(), 'old file')
  await blocked()
  step(1)
  await fail(readDownload(ctx, { ticket }), 410, 'download_expired')
  await fail(grantDownload(ctx, row), 404, 'not_found')
  const files = (await listFiles(ctx)).files
  assert(files.find((file) => file.id === original.id).removable)
  assert(!files.find((file) => file.id === updated.id).removable)
  await removeFile(ctx, original.id)
  await fail(removeFile(ctx, updated.id), 409, 'file_in_use')
  assert.equal((await one(db, 'SELECT file_id FROM digital_orders')).file_id, null)
  assert.equal((await one(db, 'SELECT file_id FROM digital_parts')).file_id, updated.id)
})

test('tickets require the original store, order, file and a currently verified delivery on every read', async (t) => {
  const { ctx, db, ready, order } = await fixture(t)
  const first = await ready(randomBytes(18))
  const second = await ready(randomBytes(18))
  const row = await order(first.id)
  const other = await order(second.id)
  const { ticket, expiresAt } = await grantDownload(ctx, row)
  const foreign = { ...ctx, env: { SHOP_KEY: 'shop_' + id() + id() }, mac: undefined, key: undefined }
  await fail(readDownload(foreign, { ticket, part: 0 }), 404, 'not_found')
  for (const invalid of [
    null, [ticket], '', ticket + '0', ticket.replace(row.id, other.id), ticket.replace(first.id, second.id),
    ticket.replace(String(expiresAt), String(expiresAt + 60000)),
  ]) await fail(readDownload(ctx, { ticket: invalid, part: 0 }), 404, 'not_found')
  await run(db, 'UPDATE digital_orders SET file_id=? WHERE order_id=?', second.id, row.id)
  await fail(readDownload(ctx, { ticket, part: 0 }), 404, 'not_found')
  await run(db, 'UPDATE digital_orders SET file_id=? WHERE order_id=?', first.id, row.id)
  for (const change of [
    `UPDATE orders SET state='pending'`,
    `UPDATE orders SET state='delivered',verified=NULL`,
    `UPDATE orders SET verified=1,origin='peer'`,
  ]) {
    await run(db, change)
    await fail(grantDownload(ctx, row), 404, 'not_found')
    await fail(readDownload(ctx, { ticket }), 404, 'not_found')
    await fail(readDownload(ctx, { ticket, part: 0 }), 404, 'not_found')
    await fail(removeFile(ctx, first.id), 409, 'file_in_use')
  }
})

test('ciphertext is bound to the file and block number and missing data cannot be downloaded', async (t) => {
  const { ctx, db, ready, order } = await fixture(t)
  const input = randomBytes(2 * (await listFiles(ctx)).partSize)
  const first = await ready(input)
  const second = await ready(input)
  const { ticket } = await grantDownload(ctx, await order(first.id))
  for (const [fileId, part] of [[first.id, 1], [second.id, 0]]) {
    await run(db, `UPDATE digital_parts SET (iv,sealed)=(
      SELECT iv,sealed FROM digital_parts WHERE file_id=? AND part=?) WHERE file_id=? AND part=0`,
      fileId, part, first.id)
    await fail(readDownload(ctx, { ticket, part: 0 }), 503, 'unavailable')
  }
  await run(db, 'DELETE FROM digital_parts WHERE file_id=? AND part=0', first.id)
  await fail(readDownload(ctx, { ticket, part: 0 }), 503, 'unavailable')
})
