import { telegramTable } from '../../migrations/telegram.js'
import { id, nowOf, one, requireThat, run, same, tag } from '../basic.js'
import { configured, identity } from './api.js'

export async function current(ctx) {
  try {
    return await one(ctx.db, 'SELECT * FROM telegram_bot WHERE id=1')
  } catch (error) {
    if (/no such table: (?:main\.)?telegram_bot\b/.test(error?.message)) return null
    throw error
  }
}

export async function matches(ctx, row) {
  return row.origin === ctx.origin && configured(ctx) && same(row.identity_tag, await identity(ctx))
}

export async function status(ctx, row) {
  const active = configured(ctx)
  if (!row?.generation) return { configured: active, stage: active ? 'idle' : 'missing' }
  const info = { configured: active, botUsername: row.username }
  if (!(await matches(ctx, row))) return { ...info, stage: 'mismatch' }
  if (row.owner_id) return { ...info, stage: 'bound', ownerId: row.owner_id }
  const candidate = row.expires > nowOf(ctx) && row.candidate_id
  return {
    ...info,
    stage: candidate ? 'confirm' : 'pending',
    expiresAt: Math.floor(row.expires / 1000),
    ...(candidate ? { candidateId: candidate } : {}),
  }
}

export async function exclusive(ctx, work) {
  await run(ctx.db, telegramTable)
  const now = nowOf(ctx)
  const row = await one(
    ctx.db,
    `INSERT INTO telegram_bot(id,lease,lease_until) VALUES(1,?,?)
     ON CONFLICT(id) DO UPDATE SET lease=excluded.lease,lease_until=excluded.lease_until
     WHERE telegram_bot.lease_until<=? RETURNING *`,
    id(),
    now + 45000,
    now,
  )
  requireThat(row, 409, 'telegram_busy')
  try {
    return await work(row)
  } finally {
    await run(ctx.db, "UPDATE telegram_bot SET lease='',lease_until=0 WHERE id=1 AND lease=?", row.lease)
  }
}

export const pairTag = (ctx, generation, payload) => tag(ctx, 'telegram:pair', generation + ':' + payload)

export async function pairCode(ctx, row, candidate) {
  const value = await tag(ctx, 'telegram:confirm', row.generation + ':' + candidate)
  return String(parseInt(value.slice(0, 12), 16) % 1000000).padStart(6, '0')
}
