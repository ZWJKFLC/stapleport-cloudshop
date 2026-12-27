import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { cleanPng, imagePreview, sourceDimensions } from '../public/admin/media-input.js'
import { error, local, merchant, store } from './shop-fixture.js'

function chunk(name, payload = Buffer.alloc(0)) {
  const result = Buffer.alloc(payload.length + 12)
  result.writeUInt32BE(payload.length)
  result.write(name, 4)
  payload.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

function png(w = 128, h = 96, color = 60, options = {}) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(w)
  header.writeUInt32BE(h, 4)
  header[8] = options.depth ?? 8
  header[9] = options.type ?? 2
  header[12] = options.interlace ?? 0
  const pixels = Buffer.alloc((w * (header[9] === 6 ? 4 : 3) + 1) * h, color)
  for (let i = 0; i < h; i++) pixels[i * pixels.length / h] = options.filter ?? 0
  const deflated = options.deflated ?? deflateSync(options.pixels ?? pixels)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...(options.extra || []),
    ...(options.idat ?? [chunk('IDAT', deflated)]),
    chunk('IEND'),
  ])
}

const route = '/api/admin/media'
const url = (target, version) => '/media/' + target + '/' + version + '.png'
const upload = (target, body, alt = '蓝色手册封面') => ({ target, version: null, png: body.toString('base64'), alt })
const post = (s, data) => s.request(route, data, 'admin')
const cached = (s, path, tag = '*') => s.request(path, undefined, undefined, { 'if-none-match': tag })

async function opened(t) {
  const s = await store(t)
  const { id: target } = await s.open(merchant({ firstProduct: local() }))
  return { s, target }
}

test('media records require an authenticated merchant, a real target and an explicit action', async (t) => {
  const s = await store(t)
  const body = upload('logo', png(64, 64), '海浪标志')
  await error(s.request(route), 401, 'unauthorized')
  await error(s.request(route, body), 401, 'unauthorized')
  await s.login()
  await error(post(s, body), 409, 'shop_required')
  await s.admin('shop', merchant())
  await error(s.request(route, body, 'admin', { origin: 'https://example.org' }), 403, 'forbidden')
  await error(s.request(route + '?q=1', undefined, 'admin'), 400, 'bad_request')
  await error(post(s, { ...body, target: 'p_' + '0'.repeat(32) }), 404, 'not_found')
  for (const options of [
    { target: 'store' }, { target: ['logo'] }, { target: 'https://example.org/logo.png' }, { version: 'old' },
    { version: undefined }, { alt: null }, { alt: ' ' }, { alt: 'a\nb' }, { alt: 'a'.repeat(121) },
    { enabled: false }, { remove: true }, { png: undefined }, { url: 'https://example.org/logo.png' },
  ]) await error(post(s, { ...body, ...options }), 400, 'bad_request')
  assert.deepEqual(await s.admin('media'), { items: [] })
})

test('shop and product metadata contain only references, with byte-exact public and private previews', async (t) => {
  const { s, target } = await opened(t)
  const stride = 168 * 3 + 1
  const pixels = randomBytes(stride * 126)
  for (let i = 0; i < 126; i++) pixels[i * stride] = 0
  const cover = png(168, 126, 0, { pixels })
  const logo = png(256, 256, 40, { type: 6 })
  assert(cover.length > 62000 && cover.length <= 65536)
  const first = upload(target, cover)
  const second = upload('logo', logo, '海浪标志')
  const { version } = await s.admin('media', first)
  const { version: mark } = await s.admin('media', second)
  const list = await s.admin('media')
  assert.deepEqual(list.items, [
    { target: 'logo', version: mark, alt: second.alt, enabled: true, width: 256, height: 256, bytes: logo.length },
    { target, version, alt: first.alt, enabled: true, width: 168, height: 126, bytes: cover.length },
  ])
  const data = await s.data('/api/shop')
  assert.equal(data.shop.logo, url('logo', mark))
  assert.equal(data.shop.logoAlt, second.alt)
  assert.equal(data.products[0].image, url(target, version))
  assert.equal(data.products[0].imageAlt, first.alt)
  const html = await (await s.request('/p/' + target)).text()
  const output = JSON.stringify([data, await s.dash(), list, html])
  for (const item of [first, second]) assert(!output.includes(item.png))

  for (const [path, bytes, etag] of [[data.shop.logo, logo, mark], [data.products[0].image, cover, version]]) {
    const response = await s.request(path)
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.equal(response.headers.get('content-length'), String(bytes.length))
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.match(response.headers.get('cache-control'), /must-revalidate/)
    assert.equal(response.headers.get('etag'), '"' + etag + '"')
    const head = await s.send(new Request(s.origin + path, { method: 'HEAD' }))
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String(bytes.length))
    assert.equal(head.body, null)
    const conditional = await cached(s, path, '"unrelated", W/"' + etag + '"')
    assert.equal(conditional.status, 304)
    assert.equal(conditional.body, null)
    assert.equal((await cached(s, path, '"other"')).status, 200)
    await error(s.request(path + '?x=1'), 404, 'not_found')
    await error(s.request(path, {}), 405, 'method_not_allowed')
    await error(s.request('/api/admin' + path), 401, 'unauthorized')
    const privateImage = await s.request('/api/admin' + path, undefined, 'admin', { 'if-none-match': '*' })
    assert.equal(privateImage.status, 200)
    assert.match(privateImage.headers.get('cache-control'), /private, no-store/)
    assert.match(privateImage.headers.get('x-robots-tag'), /noindex/)
    assert.deepEqual(Buffer.from(await privateImage.arrayBuffer()), bytes)
  }
})

test('version checks keep replacements unique, preserve disabled images and invalidate stale links', async (t) => {
  const { s, target } = await opened(t)
  const body = upload(target, png())
  const writes = await Promise.all([post(s, body), post(s, body)])
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409])
  const { version } = await writes.find((r) => r.ok).json()
  const off = await s.admin('media', { target, version, enabled: false })
  for (const v of [version, off.version]) await error(cached(s, url(target, v)), 404, 'not_found')
  assert.equal((await s.data('/api/shop')).products[0].image, undefined)
  await error(post(s, { ...body, version }), 409, 'conflict')
  await error(post(s, { target, version, enabled: true }), 409, 'conflict')
  const bytes = png(640, 480, 99, { type: 6, filter: 4 })
  const replaced = await s.admin('media', { ...upload(target, bytes), version: off.version })
  await error(cached(s, url(target, replaced.version)), 404, 'not_found')
  const { items } = await s.admin('media')
  assert.equal(items.length, 1)
  assert.equal(items[0].enabled, false)
  const privatePath = '/api/admin' + url(target, replaced.version)
  const preview = await s.request(privatePath, undefined, 'admin')
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes)
  const on = await s.admin('media', { target, version: replaced.version, enabled: true })
  const alt = '新版手册的蓝色硬壳封面'
  const edited = await s.admin('media', { target, version: on.version, alt })
  await error(cached(s, url(target, on.version)), 404, 'not_found')
  const { products } = await s.data('/api/shop')
  assert.equal(products[0].imageAlt, alt)
  assert.equal(products[0].image, url(target, edited.version))
  assert.deepEqual(Buffer.from(await (await s.request(products[0].image)).arrayBuffer()), bytes)
})

test('unlisted and demo media stay private even on cache revalidation', async (t) => {
  const { s, target } = await opened(t)
  const { version } = await s.admin('media', upload(target, png()))
  const { version: mark } = await s.admin('media', upload('logo', png(64, 64)))
  const path = url(target, version)
  const logo = url('logo', mark)
  await s.admin('product', local({ id: target, codes: [], active: false }))
  await error(cached(s, path), 404, 'not_found')
  assert.equal((await s.request('/api/admin' + path, undefined, 'admin')).status, 200)
  assert.equal((await s.data('/api/shop')).products.length, 0)
  assert.equal((await s.request(logo)).status, 200)
  await s.admin('product', local({ id: target, codes: [], active: true }))
  assert.equal((await s.request(path)).status, 200)
  s.options.demo = true
  const demo = await s.data('/api/shop')
  assert.equal(demo.shop.logo, undefined)
  assert.equal(demo.products[0].image, undefined)
  assert.deepEqual(await s.admin('media'), { items: [] })
  await error(post(s, { target, version, enabled: false }), 403, 'demo_only')
  for (const address of [path, logo]) {
    await error(cached(s, address), 404, 'not_found')
    await error(s.request('/api/admin' + address, undefined, 'admin'), 404, 'not_found')
  }
})

test('Worker validates image dimensions, exact PNG structure, checksum, filters and deflated length', async (t) => {
  const { s, target } = await opened(t)
  const sample = png()
  const broken = Buffer.from(sample)
  broken[29] ^= 1
  const deflated = sample.subarray(41, -16)
  const custom = (options) => png(128, 96, 42, options)
  const invalid = [
    broken, sample.subarray(1), sample.subarray(0, -1), Buffer.concat([sample, Buffer.from('extra')]),
    Buffer.from('<svg/>'), png(124, 93), png(644, 483), png(128, 128),
    custom({ type: 3 }), custom({ depth: 16 }), custom({ interlace: 1 }), custom({ filter: 5 }),
    custom({ extra: [chunk('tEXt', Buffer.from('name\0file'))] }), custom({ extra: [chunk('acTL')] }),
    custom({ idat: [] }), custom({ idat: [chunk('IDAT')] }), custom({ deflated: deflated.subarray(0, -1) }),
    custom({ deflated: Buffer.concat([deflated, Buffer.from('extra')]) }),
    custom({ pixels: Buffer.alloc(500) }), custom({ pixels: Buffer.alloc(2_000_000) }),
  ]
  for (const body of invalid) await error(post(s, upload(target, body)), 400, 'invalid_image')
  for (const body of [sample, png(32, 32), png(257, 257)])
    await error(post(s, upload('logo', body)), 400, 'invalid_image')
  const input = upload(target, sample)
  for (const png of [null, '', true, [input.png], 'https://example.org/a.png', 'data:image/png;base64,' + input.png, ' ' + input.png])
    await error(post(s, { ...input, png }), 400, 'invalid_image')
  await error(post(s, upload(target, Buffer.alloc(65537))), 413, 'invalid_image')
  await error(post(s, upload(target, Buffer.alloc(68100))), 413, 'bad_request')
  assert.deepEqual(await s.admin('media'), { items: [] })
  const split = custom({ idat: [chunk('IDAT', deflated.subarray(0, 5)), chunk('IDAT', deflated.subarray(5))] })
  assert((await s.admin('media', upload(target, split))).ok)
})

test('local file checks accept static formats, strip PNG metadata and reject unsupported images before decoding', async () => {
  const buffer = (data) => Uint8Array.from(data).buffer
  const dimensions = (bytes, mime = 'image/png') => sourceDimensions(buffer(bytes), mime)
  const size = { width: 128, height: 96 }
  const annotated = png(128, 96, 60, { extra: [chunk('eXIf', Buffer.from('test')), chunk('pHYs', Buffer.alloc(9))] })
  assert.deepEqual(dimensions(annotated), size)
  const clean = cleanPng(buffer(annotated))
  assert.equal(clean.type, 'image/png')
  assert.deepEqual(Buffer.from(await clean.arrayBuffer()), png())
  const jpeg = Buffer.from('ffd8ffe000046162ffc2000b080060008001011100ffda0008010100003f00aaffd9', 'hex')
  assert.deepEqual(dimensions(jpeg, 'image/jpeg'), size)
  const webp = Buffer.from('524946461600000057454250565038200a0000001000009d012a80006000', 'hex')
  assert.deepEqual(dimensions(webp, 'image/webp'), size)
  const lossless = Buffer.from('5249464612000000574542505650384c050000002f7fc0170000', 'hex')
  assert.deepEqual(dimensions(lossless, 'image/webp'), size)
  const animated = Buffer.from('524946461600000057454250565038580a000000020000007f00005f0000', 'hex')
  assert.throws(() => dimensions(animated, 'image/webp'), /animated_image/)
  const apng = png(128, 96, 60, { extra: [chunk('acTL')] })
  assert.throws(() => dimensions(apng), /animated_image/)
  assert.throws(() => dimensions(png(4097, 32)), /image_dimensions/)
  assert.throws(() => dimensions(png(31, 96)), /image_dimensions/)
  assert.throws(() => sourceDimensions(new ArrayBuffer(8 * 1024 * 1024 + 1), 'image/png'), /image_size/)
  assert.throws(() => dimensions(png(), 'image/jpeg'), /invalid_image/)
  assert.throws(() => dimensions(Buffer.from('<svg/>'), 'image/svg+xml'), /invalid_image/)
  assert.throws(() => dimensions(Buffer.from('<svg/>')), /invalid_image/)
  assert.throws(() => dimensions(webp.subarray(0, -1), 'image/webp'), /invalid_image/)
})

test('local preview crops or fits without sending the original file and always releases the bitmap', async (t) => {
  const calls = []
  const closed = t.mock.fn()
  const bitmap = { width: 800, height: 400, close: closed }
  const drawImage = (_, ...rectangle) => calls.push(rectangle)
  const decode = t.mock.fn(async () => bitmap)
  const metadata = chunk('tEXt', Buffer.from('source\0local-only.png'))
  const file = new File([png(800, 400, 60, { extra: [metadata] })], 'local-only.png', { type: 'image/png' })
  t.mock.method(globalThis, 'fetch', () => assert.fail('local preview must not upload anything'))
  globalThis.createImageBitmap = decode
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas')
      return {
        getContext: () => ({ drawImage }),
        toBlob(resolve, type) {
          assert.equal(type, 'image/png')
          const deflated = this.width === 640 ? deflateSync(Buffer.alloc(1921 * 480), { level: 0 }) : undefined
          const bytes = png(this.width, this.height, 60, { deflated, extra: [metadata] })
          resolve(new Blob([bytes], { type }))
        },
      }
    },
  }
  t.after(() => {
    delete globalThis.createImageBitmap
    delete globalThis.document
  })
  await assert.rejects(imagePreview(new File(['<svg/>'], 'x.png', { type: 'image/png' }), false, 'fit'), /invalid_image/)
  assert.equal(decode.mock.callCount(), 0)
  const logo = await imagePreview(file, true, 'fit')
  assert.deepEqual(calls.shift(), [0, 64, 256, 128])
  assert.deepEqual(Buffer.from(logo.png, 'base64'), png(256, 256))
  for (const [crop, x] of [['start', 0], ['center', -160], ['end', -320]]) {
    const cover = await imagePreview(file, false, crop)
    assert.deepEqual(calls.shift().map((n) => n + 0), [x, 0, 960, 480])
    assert.equal(calls.shift()[3], cover.height)
    assert(cover.width >= 128 && cover.width < 640)
    assert.equal(cover.width * 3, cover.height * 4)
    assert(cover.bytes <= 65536)
    assert.deepEqual(Buffer.from(cover.png, 'base64'), png(cover.width, cover.height))
  }
  assert.equal(closed.mock.callCount(), 4)
})
