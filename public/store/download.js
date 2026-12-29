import { failure, now, readDownload, requestDownload } from './api.js'
import { validTicket } from './model.js'

export function validFile(file) {
  return typeof file?.name === 'string' && file.name === file.name.trim() &&
    file.name.length > 0 && file.name.length <= 180 && !/^\.+$/.test(file.name) &&
    !/[/\\\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(file.name) &&
    Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 64 * 1024 * 1024
}

function metadata(data) {
  if (!validFile(data) || !validTicket(data.ticket)) throw failure('download_invalid')
  const { name, size, ticket, partSize, parts, expiresAt } = data
  if (!Number.isSafeInteger(partSize) || partSize < 64 * 1024 || partSize > 512 * 1024 ||
      parts !== Math.ceil(size / partSize) || !Number.isSafeInteger(expiresAt) ||
      String(expiresAt) !== ticket.split('.')[2] || expiresAt > now() + 600_000)
    throw failure('download_invalid')
  if (expiresAt <= now()) throw failure('download_expired')
  return { name, size, ticket, partSize, parts, expiresAt }
}

export async function authorizeFile(receipt, file, signal) {
  const info = metadata(await requestDownload(receipt, signal))
  if (info.ticket.split('.')[0] !== receipt.id || info.name !== file.name ||
      info.size !== file.size || info.expiresAt > receipt.accessUntil) throw failure('download_invalid')
  return info
}

export async function inspectTicket(ticket, signal) {
  const info = metadata(await readDownload(ticket, signal))
  if (info.ticket !== ticket) throw failure('download_invalid')
  return info
}

export function mediaType(name) {
  if (/\.mp3$/i.test(name)) return 'audio/mpeg'
  if (/\.mp4$/i.test(name)) return 'video/mp4'
  if (/\.webm$/i.test(name)) return 'video/webm'
}

function playable(type, bytes) {
  if (type === 'audio/mpeg') return (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)
  )
  if (type === 'video/mp4') return bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  if (type === 'video/webm') return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
  return false
}

export async function collectFile(info, signal, progress, preview = false) {
  const { name, size, ticket, partSize, parts, expiresAt } = metadata(info)
  const type = preview ? mediaType(name) : 'application/octet-stream'
  if (!type) throw failure('media_unsupported')
  const active = () => {
    if (signal.aborted) throw failure('cancelled')
    if (now() >= expiresAt) throw failure('download_expired')
  }
  const blocks = []
  let received = 0
  for (let part = 0; part < parts; part++) {
    active()
    const length = Math.min(partSize, size - received)
    const block = await readDownload(ticket, signal, part, length)
    active()
    if (!part && preview && !playable(type, block)) throw failure('media_unsupported')
    blocks.push(block)
    received += block.byteLength
    progress(received)
  }
  const blob = new Blob(blocks, { type })
  if (blob.size !== size) throw failure('invalid_part')
  return blob
}
