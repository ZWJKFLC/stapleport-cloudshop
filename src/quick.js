import { adminKey, id, nowOf, one, requireThat, same, sql } from './basic.js'
import { bootstrap, ready } from './auth.js'
import { checkedAddress } from './catalog.js'
import { token } from './telegram/api.js'

const activationTable = `CREATE TABLE IF NOT EXISTS shop_activation (
  id INTEGER PRIMARY KEY CHECK(id=1), activation_code TEXT, demo INTEGER NOT NULL CHECK(demo IN (0,1)))`

export function quickSettings(env) {
  if (env.TELEGRAM_BOT_TOKEN === 'demo' && env.SHOP_TREASURY === 'demo') return { demo: true }
  requireThat(env.TELEGRAM_BOT_TOKEN && env.SHOP_TREASURY, 503, 'setup_required')
  token({ env })
  return { demo: false, treasury: checkedAddress(env.SHOP_TREASURY) }
}

export async function initialize(ctx) {
  await bootstrap(ctx)
  const existing = await one(ctx.db, 'SELECT id FROM shop WHERE id=1')
  if (!existing) {
    const settings = quickSettings(ctx.env)
    const now = nowOf(ctx)
    await ctx.db.batch([
      sql(ctx.db, activationTable),
      sql(
        ctx.db,
        'INSERT OR IGNORE INTO shop_activation(id,activation_code,demo) VALUES(1,?,?)',
        id('claim_') + id(),
        +settings.demo,
      ),
      sql(
        ctx.db,
        `INSERT OR IGNORE INTO shop(id,name,headline,notice,support,open,payment_mode,treasury,created,updated)
         VALUES(1,?,?,?,'',?,'hosted',?,?,?)`,
        settings.demo ? 'CloudShop · 部署演示' : 'CloudShop',
        settings.demo ? '只读演示 · 暂不接单' : '',
        settings.demo ? '本店仅用于验证部署。请勿转账或提交资料。' : '',
        +!settings.demo,
        settings.treasury ?? '',
        now,
        now,
      ),
    ])
  }
  const record = await one(ctx.db, 'SELECT demo FROM shop_activation WHERE id=1')
  requireThat(record?.demo === 0 || record?.demo === 1, 503, 'setup_required')
  return { demo: !!record.demo }
}

export async function activation(ctx) {
  if (!ctx.quick) return { stage: 'manual' }
  await ready(ctx)
  const row = await one(
    ctx.db,
    'SELECT activation_code IS NOT NULL AS pending FROM shop_activation WHERE id=1',
  )
  requireThat(row, 409, 'activation_unavailable')
  return { stage: row.pending ? 'claim' : 'active' }
}

export async function activate(ctx, { code }) {
  requireThat(ctx.quick, 409, 'activation_unavailable')
  requireThat(typeof code === 'string' && /^claim_[0-9a-f]{64}$/.test(code), 403, 'invalid_activation')
  await ready(ctx)
  const row = await one(ctx.db, 'SELECT activation_code FROM shop_activation WHERE id=1')
  requireThat(row && same(row.activation_code, code), 403, 'invalid_activation')
  const key = await adminKey(ctx.env)
  const claimed = await one(
    ctx.db,
    'UPDATE shop_activation SET activation_code=NULL WHERE id=1 AND activation_code=? RETURNING id',
    code,
  )
  requireThat(claimed, 403, 'invalid_activation')
  return { ok: true, key }
}
