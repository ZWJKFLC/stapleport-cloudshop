import { ready } from '../auth.js'
import { bodyOf, nowOf, Problem, requireThat, run, same, WEEK } from '../basic.js'
import { callBot, verifyHook } from './api.js'
import { merchantMenu } from './commands.js'
import { current, matches, pairCode, pairTag } from './state.js'

const ignored = { ok: true }
const menuActions = new Set(['openstore', 'stock', 'orders', 'tickets', 'help'])

function envelope(data) {
  const click = data.callback_query
  if (!Number.isSafeInteger(data.update_id) || data.update_id < 0 || !!click === !!data.message) return
  const message = click ? click.message : data.message
  const actor = click ? click.from : message?.from
  if (
    !Number.isSafeInteger(actor?.id) ||
    actor.id <= 0 ||
    actor.is_bot !== false ||
    message?.chat?.type !== 'private' ||
    message.chat.id !== actor.id ||
    message.sender_chat ||
    message.forward_origin ||
    message.forward_date ||
    message.is_automatic_forward ||
    message.via_bot ||
    message.business_connection_id
  )
    return
  const base = { actor: String(actor.id), update: data.update_id }
  if (click) {
    if (
      !menuActions.has(click.data) ||
      typeof click.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(click.id) ||
      message.from?.is_bot !== true ||
      !Number.isSafeInteger(message.from.id)
    )
      return
    return { ...base, command: click.data, callback: click.id, bot: String(message.from.id) }
  }
  if (typeof message.text !== 'string' || message.text.length > 128) return
  const parsed =
    /^\/(start|openstore|help|stock|orders|tickets)(?:@([a-zA-Z0-9_]{5,32}))?(?: (bind_[a-f0-9]{32}|openstore))?$/.exec(
      message.text.trim(),
    )
  if (!parsed || (parsed[3] && parsed[1] !== 'start')) return
  return {
    ...base,
    command: parsed[3] === 'openstore' ? 'openstore' : parsed[1],
    username: parsed[2],
    payload: parsed[3]?.startsWith('bind_') ? parsed[3] : null,
  }
}

function send(ctx, actor, message) {
  return callBot(ctx, 'sendMessage', {
    chat_id: Number(actor),
    protect_content: true,
    link_preview_options: { is_disabled: true },
    ...message,
  })
}

async function pair(ctx, row, { payload, actor, update }) {
  const now = nowOf(ctx)
  if (row.owner_id || row.candidate_id || row.expires <= now) return
  const hash = await pairTag(ctx, row.generation, payload)
  if (!same(row.pair_tag, hash)) return
  const result = await run(
    ctx.db,
    `UPDATE telegram_bot SET pair_tag=NULL,candidate_id=?,last_update=?,last_at=?
     WHERE id=1 AND generation=? AND pair_tag=? AND owner_id IS NULL AND candidate_id IS NULL
     AND expires>? AND lease_until<=?`,
    actor,
    update,
    now,
    row.generation,
    hash,
    now,
    now,
  )
  if (!result.meta.changes) return
  try {
    const code = await pairCode(ctx, row, actor)
    const result = await send(ctx, actor, {
      text: [
        'CloudShop · 店主配对',
        'Telegram 账号 ID ' + actor,
        '配对码 ' + code,
        '请回到你刚打开的 ' + new URL(row.origin).hostname + ' 后台，刷新状态，核对账号 ID 后填写配对码。',
        '配对链接自生成起 10 分钟有效。请勿转发配对码。若非本人操作，请忽略。',
      ].join('\n'),
    })
    if (Number.isSafeInteger(result?.message_id) && result.message_id > 0) {
      await run(
        ctx.db,
        `UPDATE telegram_bot SET pair_message=?
         WHERE id=1 AND generation=? AND owner_id IS NULL AND candidate_id=? AND last_update=?`,
        result.message_id,
        row.generation,
        actor,
        update,
      )
    }
  } catch (error) {
    await run(
      ctx.db,
      `UPDATE telegram_bot SET pair_tag=?,pair_message=NULL,candidate_id=NULL,last_update=-1,last_at=0
       WHERE id=1 AND generation=? AND owner_id IS NULL AND candidate_id=? AND last_update=?`,
      hash,
      row.generation,
      actor,
      update,
    )
    throw error
  }
}

async function dispatch(ctx, row, action) {
  const { actor, command, update } = action
  if (action.payload) {
    await pair(ctx, row, action)
    return ignored
  }
  if (actor !== row.owner_id || (action.callback && action.bot !== row.bot_id)) return ignored
  const response = action.callback
    ? { method: 'answerCallbackQuery', callback_query_id: action.callback }
    : ignored
  const now = nowOf(ctx)
  if (row.last_update >= update && row.last_at > now - WEEK) return response
  const menu = await merchantMenu(ctx, row.origin, command)
  const result = await run(
    ctx.db,
    `UPDATE telegram_bot SET last_update=?,last_at=?
     WHERE id=1 AND generation=? AND owner_id=? AND lease_until<=? AND (last_update<? OR last_at<=?)`,
    update,
    now,
    row.generation,
    actor,
    now,
    update,
    now - WEEK,
  )
  if (result.meta.changes) {
    try {
      await send(ctx, actor, menu)
    } catch (error) {
      await run(
        ctx.db,
        `UPDATE telegram_bot SET last_update=?,last_at=?
         WHERE id=1 AND generation=? AND owner_id=? AND last_update=?`,
        row.last_update,
        row.last_at,
        row.generation,
        actor,
        update,
      )
      throw error
    }
  }
  return response
}

export async function telegramWebhook(ctx, request) {
  const generation = await verifyHook(ctx, request)
  let action
  try {
    action = envelope(await bodyOf(request, 65536))
  } catch (error) {
    if (error instanceof Problem && error.status < 500) return ignored
    throw error
  }
  if (!action) return ignored
  await ready(ctx)
  const row = await current(ctx)
  requireThat(row?.generation === generation && (await matches(ctx, row)), 403, 'forbidden')
  if (action.username && action.username.toLowerCase() !== row.username.toLowerCase()) return ignored
  return dispatch(ctx, row, action)
}
