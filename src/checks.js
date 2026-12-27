import { scheduleTable } from '../migrations/0001.js'
import { id, nowOf, one, run } from './basic.js'
import { HUB, evidence, pathFor, payoutAddress } from './payment/evm.js'
import { transport } from './payment/transport.js'

const interval = 300000
const missingTable = (error) => /no such table: (?:main\.)?schedule_run\b/.test(error?.message)

export async function noteRun(ctx) {
  const at = nowOf(ctx)
  const record = () =>
    run(
      ctx.db,
      `INSERT INTO schedule_run(id,completed) VALUES(1,?)
       ON CONFLICT(id) DO UPDATE SET completed=excluded.completed
       WHERE schedule_run.completed<=?`,
      at,
      at - interval,
    )
  try {
    await record()
  } catch (error) {
    if (!missingTable(error)) throw error
    await run(ctx.db, scheduleTable)
    await record()
  }
}

async function lastRun(ctx) {
  try {
    const row = await one(ctx.db, 'SELECT completed FROM schedule_run WHERE id=1')
    return row?.completed ?? null
  } catch (error) {
    if (!missingTable(error)) throw error
    return null
  }
}

async function probe(options, mode, treasury) {
  try {
    const client = transport(options, mode)
    const { block, time } = await evidence(client, {
      treasury: payoutAddress(treasury),
      hub: options.testHub === undefined ? HUB : payoutAddress(options.testHub),
      path: pathFor(id()),
    })
    return { ok: true, block, time }
  } catch {
    return { ok: false }
  }
}

async function serviceStatus(options, mode) {
  if (mode !== 'hosted') return 'unused'
  try {
    return (await transport(options, mode).health()) ? 'ok' : 'failed'
  } catch {
    return 'failed'
  }
}

export async function checks(ctx, { treasury, paymentMode: mode }) {
  const [chain, service] = await Promise.all([
    probe(ctx.payment, mode, treasury),
    serviceStatus(ctx.payment, mode),
  ])
  const lastRunAt = await lastRun(ctx)
  const checkedAt = nowOf(ctx)
  const schedule =
    lastRunAt == null
      ? 'missing'
      : lastRunAt <= checkedAt && lastRunAt >= checkedAt - 2 * interval
        ? 'recent'
        : 'stale'
  return { ok: true, mode, treasury, checkedAt, lastRunAt, schedule, chain, service }
}
