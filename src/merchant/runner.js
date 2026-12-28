import { knownMarket } from '../../public/admin/sweep-markets.js'
import { LIMIT } from '../../public/admin/sweep-tx.js'
import { isHash, payoutAddress } from '../payment/evm.js'
import { merchantRpc } from './rpc.js'
import { SweepFailure, check } from './tx-chain.js'
import { gasAddress, prepareSweep, receiptSweep } from './tx.js'

const failures = new Set([
  'gas_key', 'gas_wallet', 'invalid_treasury', 'invalid_rows', 'invalid_limits', 'invalid_record',
  'rpc', 'chain_changed', 'chain_stale', 'contract', 'permission', 'balance_changed',
  'gas_price', 'fee_cap', 'insufficient_gas', 'pending_nonce', 'simulation', 'base_fee', 'signing',
])
const waits = new Set([
  ...failures, 'delay', 'minimum', 'interval', 'daily_limit', 'signer_changed', 'treasury_changed',
  'busy', 'pending', 'review', 'cooldown', 'simulated', 'merchant_changed', 'executor_conflict',
])

function errorCode(error) {
  return error instanceof SweepFailure && failures.has(error.code) ? error.code : 'rpc'
}

function waiting(reason) {
  return { state: 'waiting', reason: waits.has(reason) ? reason : 'rpc' }
}

async function exchange({ queue, address, treasury }, op, fields) {
  try {
    return await queue.exchange({ op, address, treasury, ...fields })
  } catch {
    return null
  }
}

function connection(env, task, treasury, fetch) {
  const { rows, chainId, marketId } = task
  check(task.treasury === treasury, 'invalid_treasury')
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= LIMIT, 'invalid_rows')
  for (const row of rows) {
    const market = knownMarket(row?.market)
    check(market && market.id === marketId && market.chainId === chainId, 'invalid_rows')
    check(row.treasury === treasury, 'invalid_treasury')
  }
  return merchantRpc(chainId, env['SWEEP_RPC_URL_' + chainId], fetch)
}

function summary({ hash, from, nonce, gas, gasPriceWei, feeWei, extraWei }) {
  return { hash, from, nonce, gas, gasPriceWei, feeWei, extraWei }
}

async function reconcile({ env, task, identity, now, fetch }) {
  const { address, treasury } = identity
  const { lease, rows, hash } = task
  if (!isHash(hash)) return waiting('invalid_record')
  let outcome
  try {
    check(task.from === address, 'invalid_record')
    const { rpc } = connection(env, task, treasury, fetch)
    outcome = await receiptSweep({ now, rpc, treasury, rows, ...summary(task) })
  } catch (error) {
    const reason = errorCode(error)
    const review = ['invalid_treasury', 'invalid_rows', 'invalid_record', 'gas_wallet'].includes(reason)
    outcome = { state: review ? 'review' : 'pending', reason }
  }
  const { state, reason, actualFeeWei } = outcome
  await exchange(identity, 'finish', {
    lease, hash, state, reason: reason ?? state, ...(actualFeeWei !== undefined && { actualFeeWei }),
  })
  return { state, hash, ...(reason && { reason }) }
}

async function prepare({ env, task, privateKey, identity, now, fetch }) {
  const { treasury } = identity
  const { lease, rows, maxGasPriceWei, maxFeeWei, mode } = task
  let tx, client
  try {
    check(mode === 'observe' || mode === 'auto', 'invalid_rows')
    client = connection(env, task, treasury, fetch)
    tx = await prepareSweep({
      now, rpc: client.rpc, privateKey, treasury, rows, maxGasPriceWei, maxFeeWei, sign: mode === 'auto',
    })
  } catch (error) {
    const reason = errorCode(error)
    await exchange(identity, 'wait', { lease, reason })
    return waiting(reason)
  }
  if (mode === 'observe') {
    await exchange(identity, 'wait', { lease, reason: 'simulated' })
    return { state: 'simulated' }
  }
  return submitPrepared({ lease, tx, identity, broadcast: client.broadcast })
}

export async function submitPrepared({ lease, tx, identity, broadcast }) {
  const commit = await exchange(identity, 'commit', { lease, tx: summary(tx) })
  if (commit?.ok !== true || !Object.hasOwn(commit, 'ok')) return waiting(commit?.reason)

  const { hash } = tx
  let reason = 'submitted'
  try {
    await broadcast(tx.raw, hash)
  } catch {
    reason = 'broadcast_unknown'
  }
  await exchange(identity, 'finish', { lease, hash, state: 'pending', reason })
  return reason === 'submitted' ? { state: 'submitted', hash } : { state: 'pending', hash, reason }
}

export function merchantIdentity(env) {
  const address = gasAddress(env?.SWEEP_PRIVATE_KEY)
  let treasury
  try {
    treasury = payoutAddress(env.SWEEP_TREASURY)
  } catch {
    throw new SweepFailure('invalid_treasury')
  }
  check(address !== treasury, 'gas_wallet')
  return { address, treasury }
}

export async function merchantTick(env, { now = Date.now, fetch = globalThis.fetch } = {}) {
  try {
    const identity = { ...merchantIdentity(env), queue: env.SHOP_QUEUE }
    const task = await exchange(identity, 'pull')
    if (task?.state === 'idle') return { state: 'idle' }
    if (task?.state === 'waiting') return waiting(task.reason)
    if (typeof task?.lease !== 'string' || !/^[a-f0-9]{32}$/.test(task.lease)) return waiting('rpc')
    const context = { env, task, identity, now, fetch }
    if (task.state === 'receipt') return await reconcile(context)
    if (task.state === 'prepare') return await prepare({ ...context, privateKey: env.SWEEP_PRIVATE_KEY })
    return waiting('rpc')
  } catch (error) {
    return waiting(errorCode(error))
  }
}
