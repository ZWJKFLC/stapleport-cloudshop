import { Problem } from './values.js'

const maxInput = 8 * 1024 * 1024
const maxOutput = 64 * 1024

function check(condition, code = 'invalid_image') {
  if (!condition) throw new Problem(code)
}

function bounds(width, height) {
  check(width >= 32 && height >= 32 && width <= 4096 && height <= 4096, 'image_dimensions')
  return { width, height }
}

const tag = (view, start) => String.fromCharCode(
  view.getUint8(start), view.getUint8(start + 1), view.getUint8(start + 2), view.getUint8(start + 3),
)

function png(view, keep) {
  check(view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a)
  const size = bounds(view.getUint32(16), view.getUint32(20))
  let start = 8
  let data = false
  while (start + 12 <= view.byteLength) {
    const length = view.getUint32(start)
    const end = start + length + 12
    check(end <= view.byteLength)
    const type = tag(view, start + 4)
    check(!['acTL', 'fcTL', 'fdAT'].includes(type), 'animated_image')
    if (start === 8) check(type === 'IHDR' && length === 13)
    else check(type !== 'IHDR')
    if (type === 'IDAT' && length) data = true
    if (type === 'IHDR' || type === 'IEND' || (type === 'IDAT' && length)) keep?.(start, end)
    if (type === 'IEND') {
      check(data && length === 0 && end === view.byteLength)
      return size
    }
    start = end
  }
  throw new Problem('invalid_image')
}

function jpeg(view) {
  check(view.getUint16(0) === 0xffd8 && view.getUint16(view.byteLength - 2) === 0xffd9)
  let size
  for (let i = 2; i + 4 < view.byteLength;) {
    check(view.getUint8(i++) === 0xff)
    while (view.getUint8(i) === 0xff) i++
    const marker = view.getUint8(i++)
    const length = view.getUint16(i)
    check(length >= 2 && i + length <= view.byteLength - 2)
    if (marker === 0xda) {
      check(size)
      return size
    }
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      check(!size && length >= 8)
      size = bounds(view.getUint16(i + 5), view.getUint16(i + 3))
    }
    i += length
  }
  throw new Problem('invalid_image')
}

function webp(view) {
  check(tag(view, 0) === 'RIFF' && tag(view, 8) === 'WEBP' && view.getUint32(4, true) + 8 === view.byteLength)
  let frame
  let canvas
  for (let i = 12; i < view.byteLength;) {
    const type = tag(view, i)
    const length = view.getUint32(i + 4, true)
    const start = i + 8
    i = start + length + (length % 2)
    check(i <= view.byteLength)
    check(type !== 'ANIM' && type !== 'ANMF', 'animated_image')
    if (type === 'VP8X') {
      check(length === 10 && start === 20)
      check(!(view.getUint8(start) & 2), 'animated_image')
      canvas = bounds(
        (view.getUint32(start + 4, true) & 0xffffff) + 1,
        (view.getUint32(start + 6, true) >>> 8) + 1,
      )
    } else if (type === 'VP8L') {
      check(!frame && length >= 5 && view.getUint8(start) === 0x2f)
      const bits = view.getUint32(start + 1, true)
      frame = bounds((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    } else if (type === 'VP8 ') {
      check(!frame && length >= 10 && (view.getUint32(start + 2) & 0xffffff) === 0x9d012a)
      frame = bounds(view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff)
    }
  }
  check(frame && (!canvas || (frame.width === canvas.width && frame.height === canvas.height)))
  return frame
}

export function sourceDimensions(buffer, type) {
  try {
    check(buffer.byteLength > 0 && buffer.byteLength <= maxInput, 'image_size')
    const view = new DataView(buffer)
    if (type === 'image/png') return png(view)
    if (type === 'image/jpeg') return jpeg(view)
    if (type === 'image/webp') return webp(view)
    throw new Problem('invalid_image')
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem('invalid_image')
  }
}

export function cleanPng(buffer) {
  const source = new Uint8Array(buffer)
  const chunks = [source.subarray(0, 8)]
  png(new DataView(buffer), (start, end) => chunks.push(source.subarray(start, end)))
  return new Blob(chunks, { type: 'image/png' })
}

function draw(canvas, bitmap, crop, width, height) {
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  const scale = (crop === 'fit' ? Math.min : Math.max)(width / bitmap.width, height / bitmap.height)
  const w = scale * bitmap.width
  const h = scale * bitmap.height
  const anchor = crop === 'start' ? 0 : crop === 'end' ? 1 : 0.5
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, (width - w) * anchor, (height - h) * anchor, w, h)
}

async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export async function imagePreview(file, logo, crop) {
  check(file instanceof File && file.size && file.size <= maxInput, 'image_size')
  const buffer = await file.arrayBuffer()
  sourceDimensions(buffer, file.type)
  const bitmap = await createImageBitmap(new Blob([buffer], { type: file.type }))
  try {
    bounds(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    const min = logo ? 64 : 128
    let width = logo ? 256 : 640
    for (;;) {
      const height = logo ? width : width * 3 / 4
      draw(canvas, bitmap, crop, width, height)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      check(blob?.type === 'image/png')
      const image = await cleanPng(await blob.arrayBuffer())
      if (image.size <= maxOutput) return { canvas, png: await base64(image), width, height, bytes: image.size }
      check(width > min, 'image_size')
      width = Math.max(min, Math.floor(width * Math.sqrt(maxOutput / image.size) * 0.96 / 4) * 4)
    }
  } finally {
    bitmap.close()
  }
}
