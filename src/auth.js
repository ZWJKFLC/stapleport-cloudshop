import { schemaVersion as marketVersion } from '../migrations/payment-markets.js'
import { hasPolicies } from '../migrations/collection-policy.js'
import { installDigital, installed, readMeta } from '../migrations/digital.js'
import { fromVersionOne, schemaVersion as previous } from '../migrations/upgrade.js'
import { createSchema, schemaVersion as version, upgradeRetail } from '../migrations/retail-v3.js'
import {
  adminKey,
  MIN_RETAIL,
  UNIT,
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

async function checkSchema(ctx, meta, fingerprint) {
  requireThat(meta && same(meta.key_tag, fingerprint), 503, 'key_mismatch')
  if (meta.version === 1) {
    const rows = await ctx.db.batch([
      ...fromVersionOne.map((query) => sql(ctx.db, query)),
      sql(ctx.db, 'UPDATE app_meta SET version=? WHERE id=1 AND version=1 AND key_tag=?', previous, fingerprint),
      sql(ctx.db, `SELECT *,${installed} FROM app_meta WHERE id=1`),
    ])
    meta = rows.at(-1).results[0]
  }
  requireThat([previous, version, marketVersion].includes(meta?.version) && same(meta.key_tag, fingerprint), 503, 'key_mismatch')
  ctx.marketSchema = meta.version === marketVersion
  ctx.policySchema = meta.policies === 1
  ctx.minRetail = meta.version === previous ? UNIT : MIN_RETAIL
  if (meta.digital == null) await installDigital(ctx.db)
  else requireThat(meta.digital === 1, 503, 'setup_required')
}

export async function enableMicroRetail(ctx, data) {
  await confirm(ctx, data.key)
  requireThat(data.minimum === '0.1')
  if (ctx.minRetail === UNIT) {
    const fingerprint = await tag(ctx, 'schema', 'v1')
    try {
      await upgradeRetail(ctx.db, fingerprint)
    } catch {
      const meta = await one(ctx.db, 'SELECT version,key_tag FROM app_meta WHERE id=1')
      requireThat([version, marketVersion].includes(meta?.version) && same(meta.key_tag, fingerprint), 409, 'retail_upgrade_failed')
    }
    ctx.minRetail = MIN_RETAIL
  }
  return { ok: true, minimum: '0.1' }
}

export async function bootstrap(ctx) {
  const fingerprint = await tag(ctx, 'schema', 'v1')
  let meta
  try {
    meta = await readMeta(ctx.db, `SELECT *,${installed} FROM app_meta WHERE id=1`)
  } catch (err) {
    if (!missingDatabase(err)) throw err
  }
  if (!meta && await one(ctx.db, "SELECT 1 FROM sqlite_master WHERE name IN ('products','orders') LIMIT 1")) {
    meta = await readMeta(ctx.db, `SELECT *,${installed} FROM app_meta WHERE id=1`)
    requireThat(meta, 503, 'key_mismatch')
  }
  if (!meta) {
    const rows = await ctx.db.batch([
      ...createSchema.map((q) => sql(ctx.db, q)),
      sql(ctx.db, 'INSERT OR IGNORE INTO app_meta(id,version,key_tag) VALUES(1,?,?)', version, fingerprint),
      sql(ctx.db, `SELECT *,${installed} FROM app_meta WHERE id=1`),
    ])
    meta = rows.at(-1).results[0]
  }
  await checkSchema(ctx, meta, fingerprint)
}

export async function ready(ctx, { upgrade = true, payments = true } = {}) {
  shopSecret(ctx.env)
  const row = await readMeta(ctx.db, `SELECT version,key_tag,${installed},${payments ? hasPolicies : '0'} AS policies FROM app_meta WHERE id=1`)
  if (!upgrade) requireThat([previous, version, marketVersion].includes(row?.version), 401, 'invalid_api_key')
  await checkSchema(ctx, row, await tag(ctx, 'schema', 'v1'))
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

export async function authorize(ctx, request, { payments = true } = {}) {
  const hash = await digest(token(request))
  let valid
  try {
    valid = await readMeta(
      ctx.db,
      `SELECT key_tag, version, ${installed},${payments ? hasPolicies : '0'} AS policies FROM sessions JOIN app_meta ON app_meta.id=1
      WHERE hash=? AND expires>?`,
      hash,
      nowOf(ctx),
    )
  } catch (err) {
    if (missingDatabase(err)) throw new Problem(401, 'unauthorized')
    throw err
  }
  requireThat(valid, 401, 'unauthorized')
  await checkSchema(ctx, valid, await tag(ctx, 'schema', 'v1'))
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
