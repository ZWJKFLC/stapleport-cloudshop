import { tables } from '../migrations/0001.js'
import { guards } from '../migrations/guards.js'
import {
  adminKey,
  digest,
  id,
  json,
  nowOf,
  one,
  Problem,
  requireThat,
  run,
  same,
  shopSecret,
  sql,
  tag,
} from './basic.js'

const COOKIE = '__Host-shop-session'
const DURATION = 43200
const version = 1
const cookie = (token, age) => `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`

function token(request) {
  const raw = (request.headers.get('cookie') || '')
    .split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(COOKIE + '='))
    ?.slice(COOKIE.length + 1)
  requireThat(typeof raw === 'string' && /^[a-f0-9]{64}$/.test(raw), 401, 'unauthorized')
  return raw
}

export async function confirm(ctx, key) {
  requireThat(same(await adminKey(ctx.env), key), 403, 'invalid_key')
}

export function missingDatabase(error) {
  return /no such table: (?:main\.)?(?:app_meta|shop|sessions|orders)\b/.test(error?.message)
}

export async function bootstrap(ctx) {
  const fingerprint = await tag(ctx, 'schema', 'v1')
  let meta
  try {
    meta = await one(ctx.db, 'SELECT * FROM app_meta WHERE id=1')
  } catch (err) {
    if (!missingDatabase(err)) throw err
  }
  if (!meta) {
    const rows = await ctx.db.batch([
      ...[...tables, ...guards].map((q) => sql(ctx.db, q)),
      sql(ctx.db, 'INSERT OR IGNORE INTO app_meta(id,version,key_tag) VALUES(1,?,?)', version, fingerprint),
      sql(ctx.db, 'SELECT * FROM app_meta WHERE id=1'),
    ])
    meta = rows.at(-1).results[0]
  }
  requireThat(meta?.version === version && same(meta.key_tag, fingerprint), 503, 'key_mismatch')
}

export async function ready(ctx) {
  shopSecret(ctx.env)
  const row = await one(ctx.db, 'SELECT version,key_tag FROM app_meta WHERE id=1')
  requireThat(
    row?.version === version && same(row.key_tag, await tag(ctx, 'schema', 'v1')),
    503,
    'key_mismatch',
  )
}

export async function login(ctx, { key }) {
  await confirm(ctx, key)
  await bootstrap(ctx)
  const raw = id() + id()
  await run(
    ctx.db,
    'INSERT INTO sessions(hash,expires) VALUES(?,?)',
    await digest(raw),
    nowOf(ctx) + DURATION * 1000,
  )
  return json({ ok: true }, 200, { 'set-cookie': cookie(raw, DURATION) })
}

export async function authorize(ctx, request) {
  const hash = await digest(token(request))
  let valid
  try {
    valid = await one(
      ctx.db,
      `SELECT key_tag, version FROM sessions JOIN app_meta ON app_meta.id=1
      WHERE hash=? AND expires>?`,
      hash,
      nowOf(ctx),
    )
  } catch (err) {
    if (missingDatabase(err)) throw new Problem(401, 'unauthorized')
    throw err
  }
  requireThat(valid, 401, 'unauthorized')
  requireThat(
    valid.version === version && same(valid.key_tag, await tag(ctx, 'schema', 'v1')),
    503,
    'key_mismatch',
  )
  ctx.session = hash
}

export async function logout(ctx) {
  await run(ctx.db, 'UPDATE sessions SET expires=0 WHERE hash=?', ctx.session)
  return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) })
}

export async function buyerHash(request) {
  const bearer = request.headers.get('authorization') || ''
  requireThat(/^Bearer wc_[0-9a-f]{64}$/.test(bearer), 404, 'not_found')
  return digest('buyer:' + bearer.slice(7))
}

export function webOnly(request) {
  const ua = request.headers.get('user-agent') || ''
  requireThat(!/telegram|tgwebview|tg-ios|tg-android/i.test(ua), 403, 'open_in_browser')
}
