import assert from 'node:assert/strict'
import test from 'node:test'
import { api } from '../public/admin/api.js'
import { listFiles, prepareUpload } from '../public/admin/digital-files.js'

const path = '/api/admin/files'
const id = 'f_' + '1'.repeat(32)
const full = { id, name: '练习.zip', size: 7, ready: true }
const limits = { usedBytes: 7, limitBytes: 20, maxBytes: 10, partSize: 3, maxFiles: 8, files: [full] }
const local = new File([new Uint8Array([0, 255, 42, 3, 4, 5, 6])], full.name)
const started = { id, ok: true, partSize: 3, parts: 3 }
const ignore = () => {}

test('admin binaries are restricted to numbered parts and use the same origin and session as JSON writes', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ ok: true }))
  for (const route of ['/product', '/files', '/files/../0', '/files/' + id + '/finish', '/files/' + id + '/00'])
    await assert.rejects(api(route, local), { code: 'bad_request' })
  for (const body of [{}, undefined]) await assert.rejects(api('/files/' + id + '/0', body), { code: 'bad_request' })
  assert.equal(fetch.mock.callCount(), 0)
  await api('/files/' + id + '/0', local)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, path + '/' + id + '/0')
  assert.equal(options.method, 'POST')
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.redirect, 'error')
  assert.equal(options.credentials, 'same-origin')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.headers['Content-Type'], 'application/octet-stream')
  assert.equal(options.body, local)
})

test('file selection rejects blank, ambiguous and oversized names and quota overflow before upload', () => {
  for (const name of ['', '..', ' ', 'a/b', 'a\\b', 'a\nb', '\u202e.txt', 'x'.repeat(181)])
    assert.throws(() => prepareUpload(new File(['test'], name), limits), { code: 'invalid_digital_file' })
  assert.throws(() => prepareUpload(new File([], 'empty'), limits), { code: 'invalid_digital_file' })
  assert.throws(() => prepareUpload(local, { ...limits, maxBytes: 6 }), { code: 'file_too_large' })
  assert.throws(() => prepareUpload(local, { ...limits, usedBytes: 14 }), { code: 'file_quota' })
  assert.throws(() => prepareUpload(local, { ...limits, maxFiles: 1 }), { code: 'file_quota' })
  assert.equal(prepareUpload(local, { ...limits, usedBytes: 13 }).size, 7)
})

test('file list validates unique identifiers, readiness and quota metadata before selection', async (t) => {
  let result = limits
  t.mock.method(globalThis, 'fetch', () => Response.json(result))
  assert.deepEqual(await listFiles(), limits)
  for (const patch of [
    { files: [full, full] }, { files: [{ ...full, ready: 1 }] }, { files: [{ ...full, id: 'broken' }] },
    { files: [{ ...full, size: 0 }] }, { usedBytes: -1 }, { limitBytes: 0 }, { maxBytes: 0 }, { partSize: -1 },
  ]) {
    result = { ...limits, ...patch }
    await assert.rejects(listFiles(), { code: 'unavailable' })
  }
})

test('a dropped part and a lost finish response retry only the same session, preserving exact bytes and progress', async (t) => {
  const calls = []
  let lostPart = true
  let lostFinish = true
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const raw = body instanceof Blob
    calls.push([url, raw ? [...await body.bytes()] : JSON.parse(body)])
    if (url === path) return Response.json(started)
    if (url.endsWith('/1') && lostPart) {
      lostPart = false
      throw new Error('offline')
    }
    if (url.endsWith('/finish')) {
      if (lostFinish) {
        lostFinish = false
        return new Response('')
      }
      return Response.json({ ...full, ok: true })
    }
    return Response.json({ ok: true })
  })
  const upload = prepareUpload(local, limits)
  const progress = []
  const send = () => upload.send((bytes) => progress.push(bytes))
  const inFlight = send()
  await assert.rejects(send(), { code: 'conflict' })
  await assert.rejects(inFlight, { code: 'uncertain' })
  assert.equal(upload.id, id)
  assert.equal(upload.uncertain, false)
  await assert.rejects(send(), { code: 'uncertain' })
  assert.deepEqual(await send(), { ...full, ok: true })
  await assert.rejects(send(), { code: 'conflict' })
  const prefix = path + '/' + id + '/'
  assert.deepEqual(calls, [
    [path, { name: full.name, size: 7 }],
    [prefix + '0', [0, 255, 42]], [prefix + '1', [3, 4, 5]], [prefix + '1', [3, 4, 5]], [prefix + '2', [6]],
    [prefix + 'finish', {}], [prefix + 'finish', {}],
  ])
  assert.deepEqual(progress, [0, 3, 3, 6, 7, 7])
})

test('an unknown creation result never starts a second upload and detached forms stop before sending any parts', async (t) => {
  let response
  const fetch = t.mock.method(globalThis, 'fetch', async () => response)
  for (const result of [new Response(''), Response.json({ ...started, id: '../wrong' }), Response.json({ ...started, parts: 2 })]) {
    response = result
    const pending = prepareUpload(local, limits)
    await assert.rejects(pending.send(ignore), { code: 'uncertain' })
    assert.equal(pending.uncertain, true)
    await assert.rejects(pending.send(ignore), { code: 'conflict' })
  }
  response = Response.json(started)
  const detached = prepareUpload(local, limits)
  await assert.rejects(detached.send(ignore, () => false), { code: 'file_incomplete' })
  assert.equal(fetch.mock.callCount(), 4)
  assert.ok(fetch.mock.calls.every(({ arguments: [url] }) => url === path))
})

test('finishing a different file cannot replace a selected attachment', async (t) => {
  let reply
  t.mock.method(globalThis, 'fetch', async (url) => Response.json(
    url === path ? started : url.endsWith('/finish') ? { ...full, ok: true, ...reply } : { ok: true },
  ))
  const upload = prepareUpload(local, limits)
  for (const patch of [{ ready: false }, { id: 'f_' + '2'.repeat(32) }, { size: 8 }, { name: 'other' }]) {
    reply = patch
    await assert.rejects(upload.send(ignore), { code: 'uncertain' })
  }
  reply = {}
  assert.equal((await upload.send(ignore)).id, id)
})
