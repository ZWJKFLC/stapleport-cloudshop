import { alertPaidIndex, alertTable } from '../../migrations/alerts.js'
import { flag, id, integer, nowOf, one, requireThat, run, same, tag } from '../basic.js'
import { callBot, checkOrigin, configured } from './api.js'
import { baseline, digest } from './alert-digest.js'
import { current, exclusive, matches } from './state.js'

const interval = 300000
const keys = ['revision', 'stock', 'threshold', 'paid', 'delivered', 'tickets']
const enabled = (row) => row.stock || row.paid || row.delivered || row.tickets
const binding = (ctx, bot) =>
  tag(ctx, 'telegram:alerts', [bot.generation, bot.origin, bot.identity_tag, bot.owner_id].join('\n'))

function publicSettings(key, row) {
  return {
    revision: row?.revision ?? key.slice(0, 32),
    stock: !!row?.stock,
    threshold: row?.threshold ?? 5,
    paid: !!row?.paid,
    delivered: !!row?.delivered,
    tickets: !!row?.tickets,
    lastSentAt: row?.last_sent ? Math.floor(row.last_sent / 1000) : null,
    retryAt: row?.failures && enabled(row) ? Math.ceil(row.next_at / 1000) : null,
  }
}

async function installed(db) {
  return one(db, "SELECT 1 FROM pragma_table_info('telegram_alerts') LIMIT 1")
}

async function saved(db, key) {
  if (!(await installed(db))) return null
  return one(db, 'SELECT * FROM telegram_alerts WHERE id=1 AND binding=?', key)
}

export async function alertPreferences(ctx, bot) {
  const key = await binding(ctx, bot)
  return publicSettings(key, await saved(ctx.db, key))
}

async function requireOwner(ctx, bot) {
  requireThat(bot?.generation && bot.owner_id, 409, 'conflict')
  requireThat(await matches(ctx, bot), 409, 'telegram_mismatch')
}

async function save(ctx, bot, data) {
  await requireOwner(ctx, bot)
  requireThat(Object.keys(data).every((name) => keys.includes(name)))
  const { revision, stock, threshold, paid, delivered, tickets } = data
  const choices = [flag(stock), integer(threshold, 0, 999), flag(paid), flag(delivered), flag(tickets)]
  const key = await binding(ctx, bot)
  const previous = await saved(ctx.db, key)
  requireThat(same(revision, publicSettings(key, previous).revision), 409, 'conflict')
  const seen = await baseline(ctx.db, data, previous)
  if (!previous) await run(ctx.db, alertTable)
  if (paid && !previous?.paid) await run(ctx.db, alertPaidIndex)
  const row = await one(
    ctx.db,
    `INSERT INTO telegram_alerts(id,binding,revision,stock,threshold,paid,delivered,tickets,seen,
      last_sent,next_at,failures)
     SELECT 1,?,?,?,?,?,?,?,?,?,?,? FROM telegram_bot WHERE id=1 AND lease=? AND generation=? AND owner_id=?
     ON CONFLICT(id) DO UPDATE SET binding=excluded.binding,revision=excluded.revision,version=0,
      stock=excluded.stock,threshold=excluded.threshold,paid=excluded.paid,delivered=excluded.delivered,
      tickets=excluded.tickets,seen=excluded.seen,last_sent=excluded.last_sent,
      next_at=excluded.next_at,failures=excluded.failures RETURNING *`,
    key,
    id(),
    ...choices,
    seen,
    previous?.last_sent ?? 0,
    previous?.next_at ?? 0,
    previous?.failures ?? 0,
    bot.lease,
    bot.generation,
    bot.owner_id,
  )
  requireThat(row, 409, 'conflict')
  return publicSettings(key, row)
}

export async function telegramAlerts(ctx, data) {
  requireThat(!ctx.demo, 403, 'demo_only')
  const bot = await current(ctx)
  await requireOwner(ctx, bot)
  const alerts = data === undefined
    ? await alertPreferences(ctx, bot)
    : await exclusive(ctx, (locked) => save(ctx, locked, data))
  return { ok: true, alerts }
}

async function send(ctx, bot, row, summary) {
  if (!bot.owner_id || !same(await binding(ctx, bot), row.binding)) return false
  checkOrigin(bot.origin)
  if (!(await matches({ ...ctx, origin: bot.origin }, bot))) return false
  const chat = Number(bot.owner_id)
  if (!Number.isSafeInteger(chat) || chat <= 0 || String(chat) !== bot.owner_id) return false
  const now = nowOf(ctx)
  const claim = await one(
    ctx.db,
    `UPDATE telegram_alerts SET version=version+1,next_at=?
     WHERE id=1 AND revision=? AND version=? AND next_at<=? RETURNING version`,
    now + interval,
    row.revision,
    row.version,
    now,
  )
  if (!claim) return false
  try {
    const message = await callBot(ctx, 'sendMessage', {
      chat_id: chat,
      protect_content: true,
      link_preview_options: { is_disabled: true },
      text: ['CloudShop · 店主提醒', ...summary.lines, '', '请在本店后台核对详情。'].join('\n'),
      reply_markup: { inline_keyboard: [[{ text: '打开本店后台', url: bot.origin + '/admin#overview' }]] },
    })
    requireThat(Number.isSafeInteger(message?.message_id) && message.message_id > 0, 502, 'telegram_unavailable')
  } catch (error) {
    const delay = Math.max(interval * 2 ** Math.min(row.failures, 6), (error.retryAfter ?? 0) * 1000)
    await run(
      ctx.db,
      `UPDATE telegram_alerts SET failures=failures+1,next_at=?
       WHERE id=1 AND revision=? AND version=?`,
      nowOf(ctx) + delay,
      row.revision,
      claim.version,
    )
    return false
  }
  const sent = nowOf(ctx)
  await run(
    ctx.db,
    `UPDATE telegram_alerts SET seen=?,last_sent=?,next_at=?,failures=0
     WHERE id=1 AND revision=? AND version=?`,
    summary.seen,
    sent,
    sent + interval,
    row.revision,
    claim.version,
  )
  return true
}

export async function nextAlert(ctx) {
  try {
    if (ctx.demo || !configured(ctx) || !(await installed(ctx.db))) return false
    const row = await one(ctx.db, 'SELECT * FROM telegram_alerts WHERE id=1 AND next_at<=?', nowOf(ctx))
    if (!row || !enabled(row)) return false
    const bot = await current(ctx)
    if (!bot?.owner_id || !same(await binding(ctx, bot), row.binding)) return false
    if (!(await matches({ ...ctx, origin: bot.origin }, bot))) return false
    const summary = await digest(ctx.db, row)
    if (summary.lines.length) return await exclusive(ctx, (locked) => send(ctx, locked, row, summary))
    if (summary.seen !== row.seen || row.failures) {
      await run(
        ctx.db,
        `UPDATE telegram_alerts SET seen=?,version=version+1,failures=0
         WHERE id=1 AND revision=? AND version=? AND next_at<=?`,
        summary.seen,
        row.revision,
        row.version,
        nowOf(ctx),
      )
    }
  } catch {}
  return false
}
