import {
  all,
  flag,
  id,
  integer,
  micro,
  retailPrice,
  nowOf,
  one,
  Problem,
  requireThat,
  run,
  safeId,
  seal,
  sql,
  tag,
  text,
  unseal,
} from './basic.js'
import { schemaVersion as marketVersion } from '../migrations/payment-markets.js'
import { shopMarkets, supported } from './markets.js'
import { payoutAddress } from './payment/index.js'
import { checkedMode } from './onboarding.js'
import { mediaFields } from './media.js'
import { confirm, missingDatabase, ready } from './auth.js'
import { cleanCode, stockBatch } from './inventory.js'
import { listProducts, productRow, productSettings } from './retail.js'
export { listProducts }
export { rpcConfigured } from './onboarding.js'
export { couponCode, coupon, coupons } from './promotions.js'

export async function getShop(ctx, admin = false) {
  const read = () => one(ctx.db, `SELECT s.*,a.theme,img.version AS media_version,img.alt AS media_alt
    FROM shop s LEFT JOIN shop_media img ON img.target='logo' AND img.enabled=1
    LEFT JOIN shop_appearance a ON a.id=1 WHERE s.id=1`)
  let row
  try {
    row = await read()
  } catch (err) {
    if (missingDatabase(err)) return null
    if (!/no such table: (?:main\.)?shop_(?:media|appearance)\b/.test(err?.message)) throw err
    await ready(ctx)
    row = await read()
  }
  if (!row) return null
  const { name, headline, notice, support, open, treasury } = row
  const pending = row.payment_pending === 1
  return {
    name,
    headline,
    notice,
    support,
    open: !!open,
    ...(row.theme && row.theme !== 'night' ? { theme: row.theme } : {}),
    ...mediaFields(ctx, row, true),
    ...shopMarkets(row, admin),
    ...(admin && { treasury, paymentMode: pending ? null : row.payment_mode }),
    ...(!admin && pending && { paymentModeRequired: true }),
  }
}

export async function appearance(ctx, data) {
  if (!data) return one(ctx.db, 'SELECT theme,version FROM shop_appearance WHERE id=1')
  requireThat(['night', 'paper', 'plum'].includes(data.theme))
  const version = integer(data.version, 0, Number.MAX_SAFE_INTEGER - 1)
  const result = await run(
    ctx.db,
    'UPDATE shop_appearance SET theme=?, version=version+1 WHERE id=1 AND version=?',
    data.theme, version,
  )
  requireThat(result.meta.changes > 0, 409, 'conflict')
  return { ok: true, version: version + 1 }
}

export async function opened(ctx) {
  const shop = await getShop(ctx, true)
  requireThat(shop?.open, 409, 'shop_paused')
  return shop
}

export async function storefront(ctx, productId = null, translations = false) {
  const shop = await getShop(ctx)
  return { shop, products: shop ? await listProducts(ctx, false, productId, translations) : [] }
}

export function checkedAddress(value) {
  try {
    return payoutAddress(value)
  } catch {
    throw new Problem(400, 'invalid_address')
  }
}

export async function saveShop(ctx, data) {
  const existing = await getShop(ctx, true)
  const now = nowOf(ctx)
  requireThat(existing?.paymentMode !== null, 409, 'payment_mode_required')
  if (data.setup === true) requireThat(!existing, 409, 'conflict')
  const treasury = existing?.treasury ?? checkedAddress(data.treasury)
  const mode = existing && !Object.hasOwn(data, 'paymentMode') ? null : checkedMode(ctx, data.paymentMode, treasury)
  const fields = [
    text(data.name, 48, 1),
    text(data.headline, 80),
    text(data.notice, 400),
    text(data.support, 160),
    flag(data.open, true),
  ]
  if (existing) {
    requireThat(
      !data.firstProduct && (data.treasury == null || checkedAddress(data.treasury) === existing.treasury),
      409,
      'conflict',
    )
    if (existing.markets && mode && mode !== existing.paymentMode)
      requireThat(existing.markets.every((m) => supported(ctx, mode, existing.treasury, m)), 409, 'market_unavailable')
    const result = await run(
      ctx.db,
      `UPDATE shop SET name=?,headline=?,notice=?,support=?,open=?,payment_mode=COALESCE(?,payment_mode),updated=?
      WHERE id=1 AND treasury=? AND ${existing.markets ? 'market_revision=?' : '(SELECT version FROM app_meta WHERE id=1)<?'}`,
      ...fields,
      mode,
      now,
      existing.treasury,
      existing.marketVersion ?? marketVersion,
    )
    requireThat(result.meta.changes, 409, 'conflict')
    return { ok: true }
  }
  const create = sql(
    ctx.db,
    `INSERT INTO shop(id,name,headline,notice,support,open,payment_mode,treasury,created,updated)
    VALUES(1,?,?,?,?,?,?,?,?,?)`,
    ...fields,
    mode,
    treasury,
    now,
    now,
  )
  if (data.firstProduct != null) {
    requireThat(!data.firstProduct.id)
    return product(ctx, data.firstProduct, create)
  }
  await create.run()
  return { ok: true }
}

export async function changeTreasury(ctx, data) {
  await confirm(ctx, data.key)
  const result = await run(
    ctx.db,
    'UPDATE shop SET treasury=?,updated=? WHERE id=1',
    checkedAddress(data.treasury),
    nowOf(ctx),
  )
  requireThat(result.meta.changes, 409, 'conflict')
  return { ok: true }
}

export async function packedCode(ctx, product, code) {
  const clean = cleanCode(code)
  const fp = await tag(ctx, 'stock', clean)
  return [fp, await seal(ctx, 'stock:' + product + ':' + fp, clean)]
}

export async function deliveredCodes(ctx, owner, product, qty) {
  const rows = await all(
    ctx.db,
    `SELECT fingerprint,sealed FROM codes WHERE owner=? AND product=? AND state='sent' ORDER BY seq LIMIT 11`,
    owner,
    product,
  )
  return decodeCodes(ctx, rows, product, qty)
}

export function decodeCodes(ctx, rows, product, qty) {
  requireThat(rows.length === qty, 503, 'unavailable')
  return Promise.all(rows.map((c) => unseal(ctx, 'stock:' + product + ':' + c.fingerprint, c.sealed)))
}

async function writeStock(ctx, product, codes, before, expected = null) {
  requireThat(Array.isArray(codes) && codes.length <= 25)
  const fingerprints = []
  const writes = await Promise.all(
    [...new Set(codes)].map(async (code) => {
      const [fp, encrypted] = await packedCode(ctx, product, code)
      fingerprints.push(fp)
      if (expected !== null)
        return sql(
          ctx.db,
          `INSERT INTO codes(product,fingerprint,sealed)
      SELECT id,?,? FROM products WHERE id=? AND updated=? AND origin='local'
      ON CONFLICT(fingerprint) DO NOTHING`,
          fp,
          encrypted,
          product,
          expected,
        )
      return sql(
        ctx.db,
        `INSERT INTO codes(product,fingerprint,sealed) VALUES(?,?,?)
      ON CONFLICT(fingerprint) DO NOTHING`,
        product,
        fp,
        encrypted,
      )
    }),
  )
  const result = await stockBatch(ctx, product, before, writes, fingerprints)
  if (expected !== null) requireThat(result[0].results.length === 1, 409, 'conflict')
  else if (before.length) requireThat(result[0].meta.changes > 0, 409, 'conflict')
  const added = result.slice(before.length).filter((r) => r.meta.changes > 0).length
  return { ok: true, id: product, added }
}

export async function migrateStock(ctx, data) {
  const { sku, codes } = data
  requireThat(Object.keys(data).length === 6 && typeof sku === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(sku))
  requireThat(typeof data.category === 'string' && typeof data.description === 'string')
  requireThat(Array.isArray(codes) && codes.length > 0 && codes.length <= 25)
  const name = text(data.name, 80, 1)
  const category = text(data.category, 32)
  const description = text(data.description, 800)
  const price = retailPrice(ctx, data.price)
  const current = await one(ctx.db, 'SELECT * FROM products WHERE migration_sku=?', sku)
  if (current) {
    requireThat(
      current.origin === 'local' &&
        current.name === name &&
        current.category === category &&
        current.description === description &&
        current.price === price,
      409,
      'conflict',
    )
    const guard = sql(
      ctx.db,
      `SELECT id FROM products WHERE id=? AND updated=? AND origin='local'`,
      current.id,
      current.updated,
    )
    return { ...(await writeStock(ctx, current.id, codes, [guard], current.updated)), created: false }
  }
  const pid = id('p_')
  const now = nowOf(ctx)
  const create = sql(
    ctx.db,
    `INSERT INTO products(id,name,category,description,price,migration_sku,active,origin,created,updated)
    VALUES(?,?,?,?,?,?,0,'local',?,?)`,
    pid,
    name,
    category,
    description,
    price,
    sku,
    now,
    now,
  )
  return { ...(await writeStock(ctx, pid, codes, [create])), created: true }
}

export async function replenish(ctx, { id: pid, codes }) {
  const p = await productRow(ctx, pid)
  requireThat(p?.origin === 'local' && p.prompt == null && codes?.length)
  return writeStock(ctx, pid, codes, [])
}

export async function product(ctx, data, setup = null) {
  const fields = [
    text(data.name, 80, 1),
    text(data.category, 32),
    text(data.description, 800),
    retailPrice(ctx, data.price),
    flag(data.active, true),
  ]
  const wholesale = data.wholesale == null || data.wholesale === '' ? null : micro(data.wholesale, 1)
  const now = nowOf(ctx)
  const codes = data.codes ?? []
  if (data.id != null) {
    const pid = safeId(data.id)
    const p = await productRow(ctx, pid)
    requireThat(p, 404, 'not_found')
    requireThat(p.origin === 'local' || (wholesale === null && !codes.length))
    if (data.version !== undefined) {
      requireThat(integer(data.version, 0, Number.MAX_SAFE_INTEGER) === p.updated, 409, 'conflict')
    }
    const settings = await productSettings(ctx, pid, data, p)
    const change = sql(
      ctx.db,
      `UPDATE products SET name=?,category=?,description=?,price=?,active=?,wholesale=?,
      updated=CASE WHEN updated=? THEN max(updated+1,?) ELSE updated END
      ${settings.adjust ? ',stock=?' : ''} WHERE id=?${settings.adjust ? ' AND stock IS ?' : ''}`,
      ...fields,
      wholesale,
      p.updated,
      now,
      ...(settings.adjust ? [settings.capacity, pid, p.stock] : [pid]),
    )
    return writeStock(ctx, pid, codes, [change, ...settings.statements])
  }
  const pid = id('p_')
  const settings = await productSettings(ctx, pid, data, null)
  const create = sql(
    ctx.db,
    `INSERT INTO products(id,name,category,description,price,active,wholesale,origin,created,updated,stock)
    VALUES(?,?,?,?,?,?,?,'local',?,?,?)`,
    pid,
    ...fields,
    wholesale,
    now,
    now,
    settings.capacity,
  )
  return writeStock(ctx, pid, codes, [...(setup ? [setup] : []), create, ...settings.statements])
}
