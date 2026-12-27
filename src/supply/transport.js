import { SupplyError, identifier, requireValue } from './values.js'

const encoder = new TextEncoder()
const basePath = '/api/v1/upstream'
const blockedSuffixes =
  /(?:^|\.)(?:localhost|localdomain|local|internal|intranet|lan|private|home|arpa|onion|nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me)$/
const knownFailures = new Set([
  'insufficient_balance',
  'insufficient_stock',
  'payment_failed',
  'order_in_progress',
  'sku_unavailable',
  'product_unavailable',
  'product_not_found',
  'order_not_found',
  'invalid_api_key',
  'invalid_signature',
  'timestamp_expired',
  'user_disabled',
  'bad_request',
])

export function supplierOrigin(input) {
  const failure = 'invalid_supplier_origin'
  requireValue(
    typeof input === 'string' && input.length <= 266 && /^https:\/\/[a-z0-9.-]+(?::443)?\/?$/i.test(input),
    failure,
  )
  let url
  try {
    url = new URL(input)
  } catch {
    throw new SupplyError(failure)
  }
  const host = url.hostname
  const labels = host.split('.')
  requireValue(host.length <= 253 && labels.length > 1 && !blockedSuffixes.test(host), failure)
  requireValue(
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    failure,
  )
  requireValue(/^[a-z]{2,63}$/.test(labels.at(-1)) || labels.at(-1).startsWith('xn--'), failure)
  return url.origin
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function bodyDigest(body) {
  try {
    return hex(await crypto.subtle.digest('MD5', body))
  } catch (error) {
    if (error?.name === 'NotSupportedError' && typeof globalThis.process?.getBuiltinModule === 'function') {
      return globalThis.process.getBuiltinModule('node:crypto').createHash('md5').update(body).digest('hex')
    }
    throw new SupplyError('supplier_signing_failed')
  }
}

async function signatureFor(secret, method, path, timestamp, body, signature) {
  const hash = await bodyDigest(encoder.encode(body))
  const message = [method, path.split('?')[0], timestamp, hash].join('\n')
  const signingKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    signature ? ['verify'] : ['sign'],
  )
  if (signature) return crypto.subtle.verify('HMAC', signingKey, signature, encoder.encode(message))
  return crypto.subtle.sign('HMAC', signingKey, encoder.encode(message))
}

export function verifySignature(secret, method, path, timestamp, body, signature) {
  if (!/^[0-9a-f]{64}$/.test(signature)) return false
  const bytes = Uint8Array.from(signature.match(/../g), (s) => parseInt(s, 16))
  return signatureFor(secret, method, path, timestamp, body, bytes)
}

async function signedHeaders(key, secret, method, path, body) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = await signatureFor(secret, method, path, timestamp, body)
  return {
    'Dujiao-Next-Api-Key': key,
    'Dujiao-Next-Timestamp': timestamp,
    'Dujiao-Next-Signature': hex(signature),
    Accept: 'application/json',
    'Cache-Control': 'no-store',
    ...(body && { 'Content-Type': 'application/json' }),
  }
}

async function readJson(response, limit, signal) {
  const size = response.headers.get('content-length')
  requireValue(!size || (/^\d+$/.test(size) && Number(size) <= limit), 'supplier_response_too_large')
  requireValue(response.body)
  const reader = response.body.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let length = 0
  let raw = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      requireValue(length <= limit, 'supplier_response_too_large')
      raw += decoder.decode(value, { stream: true })
    }
    const data = JSON.parse(raw + decoder.decode())
    requireValue(data && typeof data === 'object' && typeof data.ok === 'boolean')
    return data
  } catch (error) {
    cancel()
    if (error instanceof SupplyError) throw error
    throw new SupplyError('invalid_supplier_response')
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

async function parseResponse(response, limit, writing, signal) {
  const status = response.status
  requireValue(!response.redirected && !(status >= 300 && status < 400), 'supplier_redirect')
  if (status === 429 || status === 408 || status >= 500)
    throw new SupplyError('supplier_unavailable', !writing)
  if (status === 401 || status === 403) throw new SupplyError('supplier_auth_failed')
  const data = await readJson(response, limit, signal)
  if (status !== 200 || !data.ok) {
    const code = knownFailures.has(data.error_code) ? data.error_code : 'supplier_rejected'
    throw new SupplyError(code, false, writing ? identifier(data.order_id) : '')
  }
  return data
}

export function client(supplier, options) {
  const origin = supplierOrigin(supplier?.origin)
  const { key, secret } = supplier
  requireValue(typeof key === 'string' && /^[!-~]{1,256}$/.test(key), 'invalid_supplier_key')
  requireValue(typeof secret === 'string' && /^[!-~]{1,512}$/.test(secret), 'invalid_supplier_secret')
  const send = options?.fetch ?? globalThis.fetch
  const timeoutMs = options?.timeoutMs ?? 8000
  requireValue(
    typeof send === 'function' && Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000,
    'invalid_supplier_options',
  )

  return async (suffix, limit, payload) => {
    const writing = suffix === '/orders'
    const method = writing || suffix === '/ping' ? 'POST' : 'GET'
    const path = basePath + suffix
    const body = payload ? JSON.stringify(payload) : ''
    let headers
    try {
      headers = await signedHeaders(key, secret, method, path, body)
    } catch {
      throw new SupplyError('supplier_signing_failed')
    }
    const controller = new AbortController()
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new SupplyError('supplier_timeout', !writing))
        controller.abort()
      }, timeoutMs)
    })
    try {
      const request = async () => {
        const response = await send(origin + path, {
          method,
          headers,
          body: body || undefined,
          redirect: 'manual',
          cache: 'no-store',
          credentials: 'omit',
          signal: controller.signal,
        })
        if (controller.signal.aborted || (response.url && new URL(response.url).origin !== origin)) {
          void response.body?.cancel().catch(() => {})
          throw new SupplyError('supplier_redirect')
        }
        return parseResponse(response, limit, writing, controller.signal)
      }
      return await Promise.race([request(), timeout])
    } catch (error) {
      controller.abort()
      if (error instanceof SupplyError) throw error
      throw new SupplyError('supplier_unavailable', !writing)
    } finally {
      clearTimeout(timer)
    }
  }
}
