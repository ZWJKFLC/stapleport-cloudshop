import { gatewayOptions, purchaseMarket, requestedMarket } from './markets.js'
import { scheduleTable } from '../migrations/0001.js'
import { id, nowOf, one, run } from './basic.js'
import { evidence, pathFor, payoutAddress } from './payment/evm.js'
import { paymentHub } from './payment/hub.js'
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

async function probe(options, mode, treasury, market) {
  try {
    const client = transport(options, mode, market)
    const { block, time } = await evidence(client, {
      treasury: payoutAddress(treasury),
      hub: options.testHub === undefined ? paymentHub(mode, market) : payoutAddress(options.testHub),
      path: pathFor(id()),
    })
    return { ok: true, block, time }
  } catch {
    return { ok: false }
  }
}

async function serviceStatus(options, mode, market) {
  if (mode !== 'hosted') return 'unused'
  try {
    return (await transport(options, mode, market).health()) ? 'ok' : 'failed'
  } catch {
    return 'failed'
  }
}

export async function checks(ctx, shop, data = {}) {
  const { treasury, paymentMode: mode } = shop
  const selected = shop.markets || Object.hasOwn(data, 'marketId') ? requestedMarket(data) : null
  const { market } = selected ? purchaseMarket(ctx, shop, selected) : {}
  const options = market ? gatewayOptions(ctx, { market: market.id }) : ctx.payment
  const [chain, service] = await Promise.all([
    probe(options, mode, treasury, market),
    serviceStatus(options, mode, market),
  ])
  const lastRunAt = await lastRun(ctx)
  const checkedAt = nowOf(ctx)
  const schedule =
    lastRunAt == null
      ? 'missing'
      : lastRunAt <= checkedAt && lastRunAt >= checkedAt - 2 * interval
        ? 'recent'
        : 'stale'
  return { ok: true, mode, treasury, checkedAt, lastRunAt, schedule, chain, service, ...(market ? { market } : {}) }
}
