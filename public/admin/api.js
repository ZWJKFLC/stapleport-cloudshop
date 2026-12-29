import { Problem } from './values.js'

let expire = () => {}
export function onUnauthorized(handler) {
  expire = handler
}

export async function api(path, body) {
  const writing = body !== undefined
  const fallback = writing ? 'uncertain' : 'unavailable'
  if (typeof path !== 'string') throw new Problem('bad_request')
  const binary = body instanceof Blob
  if (binary !== /^\/files\/f_[a-f0-9]{32}\/(?:0|[1-9]\d*)$/.test(path)) throw new Problem('bad_request')
  const specialPath = path === '/merchant-sweep' || (writing
    ? path === '/article-english' || path === '/payment-markets' || path === '/payment-mode'
    : /^\/article-english\/(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path))
  if (
    (!specialPath && !/^\/[a-z0-9_]+(?:\/[a-z0-9_-]+)*(?:\?[^#\\\s]*)?$/.test(path)) ||
    (writing && path.includes('?'))
  ) {
    throw new Problem('bad_request')
  }
  let response
  let result
  try {
    response = await fetch('/api/admin' + path, {
      method: writing ? 'POST' : 'GET',
      credentials: 'same-origin',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'same-origin',
      signal: AbortSignal.timeout(45000),
      headers: writing
        ? { 'Content-Type': binary ? 'application/octet-stream' : 'application/json', Accept: 'application/json' }
        : { Accept: 'application/json' },
      body: binary ? body : writing ? JSON.stringify(body) : undefined,
    })
    if (response.status === 401 && path !== '/activation' && path !== '/activate') {
      if (path !== '/login') expire()
      throw new Problem(path === '/login' ? 'invalid_key' : 'unauthorized', 401)
    }
    result = await response.json()
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem(fallback)
  }
  if (!response.ok) throw new Problem(result?.error || fallback, response.status)
  if (!result || typeof result !== 'object' || (writing && result.ok !== true)) throw new Problem(fallback)
  return result
}
