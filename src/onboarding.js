import { nowOf, one, requireThat } from './basic.js'
import { defaultMarket, supported } from './markets.js'
import { validateIndependentRpcUrl } from './payment/transport.js'

export function rpcConfigured(ctx) {
  try {
    return !!validateIndependentRpcUrl(ctx.env.SHOP_RPC_URL)
  } catch {
    return false
  }
}

export function checkedMode(ctx, mode, treasury) {
  requireThat(['direct', 'delegated', 'hosted'].includes(mode))
  requireThat(mode !== 'delegated' || rpcConfigured(ctx), 409, 'rpc_required')
  requireThat(supported(ctx, mode, treasury, defaultMarket), 409, 'market_unavailable')
  return mode
}

export async function paymentModePending(ctx) {
  if (!ctx.quick || ctx.demo) return false
  return (await one(ctx.db, 'SELECT * FROM shop WHERE id=1'))?.payment_pending === 1
}

export async function choosePaymentMode(ctx, data) {
  requireThat(Object.keys(data).length === 1)
  requireThat(await paymentModePending(ctx), 409, 'conflict')
  const { treasury } = await one(ctx.db, 'SELECT treasury FROM shop WHERE id=1')
  const mode = checkedMode(ctx, data.paymentMode, treasury)
  const selected = await one(
    ctx.db,
    `UPDATE shop SET payment_mode=?,payment_pending=0,open=1,updated=?
     WHERE id=1 AND payment_pending=1 AND open=0 AND treasury=?
       AND EXISTS(SELECT 1 FROM shop_activation WHERE id=1 AND demo=0 AND activation_code IS NULL)
     RETURNING id`,
    mode,
    nowOf(ctx),
    treasury,
  )
  requireThat(selected, 409, 'conflict')
  return { ok: true }
}
