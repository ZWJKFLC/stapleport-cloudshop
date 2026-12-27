import { failure, now } from './api.js'
import { WEEK, validId, validProof } from './model.js'

const format = 'cloudshop-order'
const version = 1
const maxBytes = 4096
const encode = (text) => new TextEncoder().encode(text)
const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const cipher = (iv) => ({ name: 'AES-GCM', iv, additionalData: encode(format + ':' + version) })

function origin() {
  const value = globalThis.location?.origin
  if (!globalThis.crypto?.subtle || globalThis.isSecureContext === false || !value)
    throw failure('file_device')
  const url = new URL(value)
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.origin !== value || (url.protocol !== 'https:' && !local)) throw failure('file_device')
  return value
}

function parse(text, fields) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw failure('file_invalid')
  }
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(data, key)) ||
    JSON.stringify(data) !== text.trim()
  )
    throw failure('file_invalid')
  return data
}

function bytes(value, min, max = min) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value) || value.length % 4)
    throw failure('file_invalid')
  const raw = Uint8Array.from(atob(value), (char) => char.charCodeAt(0))
  if (raw.length < min || raw.length > max || base64(raw) !== value) throw failure('file_invalid')
  return raw
}

function identity(receipt) {
  const { id, productId, proof, createdAt, accessUntil } = receipt || {}
  if (
    !validId(id) ||
    !/^o_[a-z0-9]+$/.test(id) ||
    !validId(productId) ||
    !/^p_[a-z0-9]+$/.test(productId) ||
    !validProof(proof) ||
    !Number.isSafeInteger(createdAt) ||
    createdAt <= 0 ||
    !Number.isSafeInteger(accessUntil) ||
    accessUntil !== createdAt + WEEK ||
    createdAt > now() + 60_000
  )
    throw failure('file_invalid')
  if (accessUntil <= now()) throw failure('file_expired')
  return { id, productId, proof, createdAt, accessUntil }
}

export function validPassphrase(value) {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    !/[\p{Cc}\p{Cs}]/u.test(value) &&
    [...value.trim()].length >= 12
  )
}

async function derive(passphrase, salt, usage) {
  if (!validPassphrase(passphrase)) throw failure('file_password')
  const material = await crypto.subtle.importKey('raw', encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  )
}

export async function exportReceipt(receipt, passphrase) {
  const data = { origin: origin(), ...identity(receipt) }
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await derive(passphrase, salt, 'encrypt')
  const encrypted = await crypto.subtle.encrypt(cipher(iv), key, encode(JSON.stringify(data)))
  if (data.accessUntil <= now()) throw failure('file_expired')
  return JSON.stringify({ format, version, salt: base64(salt), iv: base64(iv), ciphertext: base64(encrypted) })
}

export async function readReceiptFile(file, passphrase, expectedId) {
  const here = origin()
  if (!(file instanceof Blob) || !file.size || file.size > maxBytes) throw failure('file_invalid')
  const envelope = parse(await file.text(), ['format', 'version', 'salt', 'iv', 'ciphertext'])
  if (envelope.format !== format) throw failure('file_invalid')
  if (envelope.version !== version) throw failure('file_version')
  const salt = bytes(envelope.salt, 16)
  const iv = bytes(envelope.iv, 12)
  const ciphertext = bytes(envelope.ciphertext, 128, 2048)
  const key = await derive(passphrase, salt, 'decrypt')
  let text
  try {
    const clear = await crypto.subtle.decrypt(cipher(iv), key, ciphertext)
    text = new TextDecoder('utf-8', { fatal: true }).decode(clear)
  } catch {
    throw failure('file_decrypt')
  }
  const data = parse(text, ['origin', 'id', 'productId', 'proof', 'createdAt', 'accessUntil'])
  if (data.origin !== here) throw failure('file_origin')
  const receipt = identity(data)
  if (expectedId !== undefined && expectedId !== receipt.id) throw failure('file_order')
  return receipt
}
