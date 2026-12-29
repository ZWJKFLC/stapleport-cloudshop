import assert from 'node:assert/strict'
import test from 'node:test'
import { readDownload } from '../public/store/api.js'
import { authorizeFile, collectFile, inspectTicket, mediaType, validFile } from '../public/store/download.js'
import { safeMessage, validTicket } from '../public/store/model.js'

const id = 'o_' + 'a'.repeat(32)
const fileId = 'f_' + 'b'.repeat(32)
const proof = 'wc_' + 'd'.repeat(64)
const receipt = { id, proof, accessUntil: Date.now() + 3_600_000 }
const partSize = 65_536
const file = { name: '订单附件.mp3', size: partSize + 3 }

function metadata(expiresAt = Date.now() + 240_000) {
  const ticket = [id, fileId, expiresAt, 'c'.repeat(64)].join('.')
  return { ...file, ticket, expiresAt, partSize, parts: 2 }
}

function binary(data, headers) {
  return new Response(data, { headers: { 'Content-Type': 'application/octet-stream', ...headers } })
}

test('a private grant uses the receipt only for issuance, fetches parts in order and assembles exact bytes', async (t) => {
  const info = metadata()
  const calls = []
  const first = new Uint8Array(partSize)
  first.set([73, 68, 51])
  const last = new Uint8Array([7, 8, 9])
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(options.method, 'POST')
    assert.equal(options.mode, 'same-origin')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.equal(options.referrerPolicy, 'no-referrer')
    const body = JSON.parse(options.body)
    calls.push([path, options.headers.Authorization, body])
    if (body.part === undefined) return Response.json(info)
    return binary(body.part === 0 ? first : last)
  })
  const { signal } = new AbortController()
  assert.deepEqual(await authorizeFile(receipt, file, signal), info)
  assert.deepEqual(await inspectTicket(info.ticket, signal), info)
  const progress = []
  const blob = await collectFile(info, signal, (n) => progress.push(n))
  assert.equal(blob.type, 'application/octet-stream')
  assert.equal(blob.size, file.size)
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array([...first, ...last]))
  assert.deepEqual(progress, [partSize, file.size])
  assert.deepEqual(calls, [
    ['/api/order/download', 'Bearer ' + proof, {}],
    ['/api/download', undefined, { ticket: info.ticket }],
    ['/api/download', undefined, { ticket: info.ticket, part: 0 }],
    ['/api/download', undefined, { ticket: info.ticket, part: 1 }],
  ])
})

test('invalid filenames, ticket formats, sizes and receipt mismatches cannot be used as grants', async (t) => {
  const ok = metadata()
  assert.ok(validTicket(ok.ticket))
  assert.ok(!safeMessage('see ' + ok.ticket))
  assert.ok(!safeMessage('https://shop.example/#download=abc'))
  for (const bad of [proof, ' ' + ok.ticket, ok.ticket + '\n', ok.ticket + '#', ok.ticket.slice(1), null]) {
    assert.equal(validTicket(bad), false)
    assert.throws(() => readDownload(bad), { code: 'download_expired' })
  }
  for (const name of ['../a', '..', '   ', 'x.exe\u202e.mp3', 'n'.repeat(181), 'a\u0000b', 'a\\b'])
    assert.equal(validFile({ ...file, name }), false)
  for (const size of [0, -1, Infinity, 67_108_865, 3.2, '1'])
    assert.equal(validFile({ ...file, size }), false)
  let data = ok
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(data))
  const { signal } = new AbortController()
  await assert.rejects(authorizeFile({ ...receipt, proof: '' }, file, signal), { code: 'missing' })
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(authorizeFile({ ...receipt, accessUntil: ok.expiresAt - 1 }, file, signal), { code: 'download_invalid' })
  for (const change of [
    { name: 'different.mp3' }, { size: file.size + 1 }, { parts: 1 }, { partSize: 12 },
    { partSize: 65_536.5 }, { partSize: 1_048_576, parts: 1 }, { expiresAt: ok.expiresAt - 1 },
    { ticket: ok.ticket.replace(id, 'o_' + '0'.repeat(32)) }, metadata(Date.now() + 1_200_000),
  ]) {
    data = { ...ok, ...change }
    await assert.rejects(authorizeFile(receipt, file, signal), { code: 'download_invalid' })
  }
  data = metadata(ok.expiresAt + 1)
  await assert.rejects(inspectTicket(ok.ticket, signal), { code: 'download_invalid' })
  data = metadata(Date.now() - 1)
  await assert.rejects(inspectTicket(data.ticket, signal), { code: 'download_expired' })
})

test('invalid type, oversized, truncated, canceled and expired transfers never produce a file', async (t) => {
  const info = metadata()
  let reply
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply)
  const full = new Uint8Array(partSize)
  const controller = new AbortController()
  for (reply of [
    binary(full.subarray(0, -1)),
    binary(new Uint8Array(partSize + 1)),
    binary(full, { 'Content-Length': partSize - 1 }),
    binary(full, { 'Content-Type': 'text/html' }),
  ]) await assert.rejects(collectFile(info, controller.signal, assert.fail), { code: 'invalid_part' })
  reply = Response.json({ error: 'download_expired' }, { status: 410 })
  await assert.rejects(collectFile(info, controller.signal, assert.fail), { code: 'download_expired' })
  reply = binary(full)
  await assert.rejects(collectFile(info, controller.signal, () => controller.abort()), { code: 'cancelled' })
  await assert.rejects(collectFile(info, controller.signal, assert.fail), { code: 'cancelled' })
  assert.equal(fetch.mock.callCount(), 6)
})

test('inline playback requires both an allowed extension and a corresponding file signature', async (t) => {
  let signature
  const fetch = t.mock.method(globalThis, 'fetch', async () => binary(Uint8Array.from(signature)))
  const { signal } = new AbortController()
  const info = { ...metadata(), parts: 1 }
  for (const name of ['x.mp3.html', 'x.svg', 'x.zip', 'x.mp4.exe', 'song']) {
    assert.equal(mediaType(name), undefined)
    await assert.rejects(collectFile({ ...info, name, size: 3 }, signal, assert.fail, true), { code: 'media_unsupported' })
  }
  assert.equal(fetch.mock.callCount(), 0)
  for (const [name, type, bytes] of [
    ['music.MP3', 'audio/mpeg', [73, 68, 51, 0]],
    ['music.mp3', 'audio/mpeg', [255, 251, 144, 0]],
    ['demo.mp4', 'video/mp4', [0, 0, 0, 24, 102, 116, 121, 112]],
    ['demo.webm', 'video/webm', [26, 69, 223, 163]],
  ]) {
    const item = { ...info, name, size: bytes.length }
    signature = bytes
    const media = await collectFile(item, signal, () => {}, true)
    assert.equal(media.type, type)
    signature = Array(bytes.length).fill(60)
    await assert.rejects(collectFile(item, signal, assert.fail, true), { code: 'media_unsupported' })
  }
})
