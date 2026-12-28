import { adminKey, id, nowOf, one, requireThat, same, sql, tag } from './basic.js'
import { bootstrap, ready } from './auth.js'
import { checkedAddress } from './catalog.js'
import { token } from './telegram/api.js'

const activationTable = `CREATE TABLE IF NOT EXISTS shop_activation (
  id INTEGER PRIMARY KEY CHECK(id=1), activation_code TEXT, demo INTEGER NOT NULL CHECK(demo IN (0,1)),
  wallet_tag TEXT)`

const endWalletClaim = `CREATE TRIGGER IF NOT EXISTS end_wallet_claim AFTER UPDATE OF activation_code ON shop_activation
  WHEN OLD.wallet_tag IS NOT NULL
  BEGIN UPDATE shop_activation SET wallet_tag=NULL WHERE id=1; END`

const walletTag = (ctx, code, treasury) => tag(ctx, 'wallet:first', code + ':' + treasury)

const pendingMode = `ALTER TABLE shop ADD COLUMN payment_pending INTEGER NOT NULL DEFAULT 1
  CHECK(payment_pending=0 OR (payment_pending=1 AND open=0))`

export function quickSettings(env) {
  if (env.TELEGRAM_BOT_TOKEN === 'demo' && env.SHOP_TREASURY === 'demo') return { demo: true }
  requireThat(env.SHOP_TREASURY, 503, 'setup_required')
  if (env.TELEGRAM_BOT_TOKEN !== undefined && env.TELEGRAM_BOT_TOKEN !== '') token({ env })
  const input = env.SHOP_TREASURY
  if (typeof input === 'string' && input.startsWith('eoa:')) {
    return { demo: false, treasury: checkedAddress(input.slice(4)), wallet: true }
  }
  return { demo: false, treasury: checkedAddress(input) }
}

export async function initialize(ctx) {
  await bootstrap(ctx)
  const existing = await one(ctx.db, 'SELECT id FROM shop WHERE id=1')
  if (!existing) {
    const settings = quickSettings(ctx.env)
    const now = nowOf(ctx)
    const claim = id('claim_') + id()
    const setup = [
      ...(!settings.demo ? [sql(ctx.db, pendingMode)] : []),
      sql(ctx.db, activationTable),
      sql(ctx.db, endWalletClaim),
      sql(
        ctx.db,
        'INSERT OR IGNORE INTO shop_activation(id,activation_code,demo,wallet_tag) VALUES(1,?,?,?)',
        claim,
        +settings.demo,
        settings.wallet ? await walletTag(ctx, claim, settings.treasury) : null,
      ),
      sql(
        ctx.db,
        `INSERT OR IGNORE INTO shop(id,name,headline,notice,support,open,payment_mode,treasury,created,updated)
         VALUES(1,?,?,?,'',0,?,?,?,?)`,
        settings.demo ? 'CloudShop · 部署演示' : 'CloudShop',
        settings.demo ? '只读演示 · 暂不接单' : '',
        settings.demo ? '本店仅用于验证部署。请勿转账或提交资料。' : '',
        settings.demo ? 'hosted' : 'direct',
        settings.treasury ?? '',
        now,
        now,
      ),
    ]
    try {
      await ctx.db.batch(setup)
    } catch (error) {
      if (!/duplicate column name: payment_pending/.test(error?.message) ||
          !await one(ctx.db, 'SELECT id FROM shop WHERE id=1')) throw error
    }
  }
  const record = await one(ctx.db, 'SELECT demo FROM shop_activation WHERE id=1')
  requireThat(record?.demo === 0 || record?.demo === 1, 503, 'setup_required')
  return { demo: !!record.demo }
}

export async function claimState(ctx) {
  const row = await one(ctx.db, 'SELECT a.*,s.treasury FROM shop_activation a JOIN shop s ON s.id=a.id WHERE a.id=1')
  requireThat(row, 409, 'activation_unavailable')
  const eligible = ctx.walletClaim && !ctx.demo && !row.demo && row.activation_code && row.wallet_tag
  const wallet = eligible && same(row.wallet_tag, await walletTag(ctx, row.activation_code, row.treasury))
  return { code: row.activation_code, treasury: row.treasury, wallet: !!wallet }
}

export async function activation(ctx) {
  if (!ctx.quick) return { stage: 'manual' }
  await ready(ctx)
  const { code, wallet } = await claimState(ctx)
  return { stage: code ? 'claim' : 'active', ...(wallet && { wallet }) }
}

export async function activate(ctx, { code }, wallet = null) {
  requireThat(ctx.quick, 409, 'activation_unavailable')
  requireThat(typeof code === 'string' && /^claim_[0-9a-f]{64}$/.test(code), 403, 'invalid_activation')
  await ready(ctx)
  const row = await one(ctx.db, 'SELECT activation_code FROM shop_activation WHERE id=1')
  requireThat(row && same(row.activation_code, code), 403, 'invalid_activation')
  const key = await adminKey(ctx.env)
  const claimed = await one(
    ctx.db,
    `UPDATE shop_activation SET activation_code=NULL WHERE id=1 AND activation_code=?
     ${wallet ? 'AND wallet_tag=? AND EXISTS(SELECT 1 FROM shop WHERE id=1 AND treasury=?)' : ''} RETURNING id`,
    code,
    ...(wallet ? [await walletTag(ctx, code, wallet), wallet] : []),
  )
  requireThat(claimed, 403, 'invalid_activation')
  return { ok: true, key }
}
