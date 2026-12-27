import { botChange } from '../../migrations/changes.js'
import { confirm } from '../auth.js'
import { id, nowOf, one, Problem, requireThat, run, same } from '../basic.js'
import {
  botProfile,
  callBot,
  checkOrigin,
  configured,
  endpoint,
  hookSecret,
  identity,
  webhookUrl,
} from './api.js'
import { merchantMenu } from './commands.js'
import { current, exclusive, matches, pairCode, pairTag, status } from './state.js'
import { alertPreferences, telegramAlerts } from './alerts.js'

const ok = (telegram) => ({ ok: true, telegram })
const requireResult = (row) => {
  requireThat(row, 409, 'telegram_busy')
  return row
}

async function ownerStatus(ctx, row) {
  const info = await status(ctx, row)
  if (info.stage === 'bound' && !ctx.demo) info.alerts = await alertPreferences(ctx, row).catch(() => null)
  return info
}

async function connect(ctx) {
  checkOrigin(ctx.origin)
  requireThat(configured(ctx), 409, 'telegram_missing')
  return exclusive(ctx, async (row) => {
    if (row.generation) requireThat(await matches(ctx, row), 409, 'telegram_mismatch')
    requireThat(!row.owner_id, 409, 'telegram_busy')
    const profile = await botProfile(ctx)
    const url = ctx.origin + endpoint
    const existing = await webhookUrl(ctx)
    requireThat(!existing || existing === url, 409, 'telegram_in_use')
    const generation = id()
    const registered = await callBot(ctx, 'setWebhook', {
      url,
      secret_token: await hookSecret(ctx, generation),
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
      max_connections: 1,
    })
    requireThat(registered === true, 502, 'telegram_unavailable')
    const payload = id('bind_')
    const saved = requireResult(
      await one(
        ctx.db,
        `UPDATE telegram_bot SET origin=?,username=?,bot_id=?,identity_tag=?,generation=?,
         owner_id=NULL,candidate_id=NULL,pair_message=NULL,pair_tag=?,expires=?,attempts=0,last_update=-1,last_at=0
         WHERE id=1 AND lease=? AND owner_id IS NULL RETURNING *`,
        ctx.origin,
        profile.username,
        String(profile.id),
        await identity(ctx),
        generation,
        await pairTag(ctx, generation, payload),
        Math.floor(nowOf(ctx) / 1000) * 1000 + 600000,
        row.lease,
      ),
    )
    requireThat((await webhookUrl(ctx)) === url, 502, 'telegram_unavailable')
    return ok({
      ...(await status(ctx, saved)),
      pairUrl: 'https://t.me/' + profile.username + '?start=' + payload,
    })
  })
}

async function openMenu(ctx, row) {
  if (!row.pair_message) return false
  try {
    const menu = await merchantMenu(ctx, row.origin, 'openstore')
    const linked = await current(ctx)
    if (linked?.generation !== row.generation || linked?.owner_id !== row.candidate_id) return false
    const updated = await callBot(ctx, 'editMessageText', {
      chat_id: Number(row.candidate_id),
      message_id: row.pair_message,
      link_preview_options: { is_disabled: true },
      ...menu,
    })
    return updated?.message_id === row.pair_message
  } catch {
    return false
  }
}

async function approve(ctx, { code, candidateId }) {
  const row = await current(ctx)
  const now = nowOf(ctx)
  requireThat(row?.generation && !row.owner_id && row.expires > now, 409, 'telegram_expired')
  requireThat(await matches(ctx, row), 409, 'telegram_mismatch')
  requireThat(row.candidate_id, 409, 'telegram_wait')
  requireThat(row.candidate_id === candidateId, 409, 'telegram_expired')
  const valid = same(await pairCode(ctx, row, candidateId), code)
  if (valid) await run(ctx.db, botChange)
  const changed = valid
    ? 'owner_id=candidate_id,candidate_id=NULL,pair_message=NULL,expires=0,attempts=0'
    : 'attempts=attempts+1,expires=CASE WHEN attempts>=4 THEN ? ELSE expires END'
  const saved = requireResult(
    await one(
      ctx.db,
      `UPDATE telegram_bot SET ${changed}
       WHERE id=1 AND generation=? AND owner_id IS NULL AND candidate_id=? AND
       attempts<5 AND expires>? AND lease_until<=? RETURNING *`,
      ...(valid ? [] : [now]),
      row.generation,
      candidateId,
      now,
      now,
    ),
  )
  requireThat(saved.attempts < 5, 409, 'telegram_expired')
  requireThat(valid, 403, 'telegram_code')
  return ok({ ...(await ownerStatus(ctx, saved)), menuReady: await openMenu(ctx, row) })
}

async function removeHook(ctx, row) {
  if (!row.generation) return true
  if (!configured(ctx)) return false
  try {
    if (String((await botProfile(ctx)).id) !== row.bot_id) return false
    const url = await webhookUrl(ctx)
    if (!url) return true
    if (url !== row.origin + endpoint) return false
    return (await callBot(ctx, 'deleteWebhook', { drop_pending_updates: false })) === true
  } catch {
    return false
  }
}

async function disconnect(ctx, { key }) {
  await confirm(ctx, key)
  return exclusive(ctx, async (row) => {
    if (row.owner_id) await run(ctx.db, botChange)
    const saved = requireResult(
      await one(
        ctx.db,
        `UPDATE telegram_bot SET origin=NULL,username=NULL,bot_id=NULL,identity_tag=NULL,generation=NULL,
         owner_id=NULL,candidate_id=NULL,pair_message=NULL,pair_tag=NULL,expires=0,attempts=0,last_update=-1,last_at=0
         WHERE id=1 AND lease=? RETURNING *`,
        row.lease,
      ),
    )
    return ok({ ...(await status(ctx, saved)), webhookRemoved: await removeHook(ctx, row) })
  })
}

export async function telegramSettings(ctx, path, data) {
  if (path === '/telegram' && data === undefined) return ok(await ownerStatus(ctx, await current(ctx)))
  if (path === '/telegram/alerts') return telegramAlerts(ctx, data)
  if (data) {
    if (path === '/telegram/connect') return connect(ctx)
    if (path === '/telegram/confirm') return approve(ctx, data)
    if (path === '/telegram/disconnect') return disconnect(ctx, data)
  }
  throw new Problem(404, 'not_found')
}
