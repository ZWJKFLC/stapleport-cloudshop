import { keccak256, recoverTransactionAddress, serializeTransaction, size } from 'viem'
import { privateKeyToAddress, signTransaction } from 'viem/accounts'
import { selfHubFor } from '../../public/admin/merchant-hubs.js'
import {
  HUB, address, asHash, matchTotals, settlement, sweepGroup, totalsCall,
} from '../../public/admin/sweep-tx.js'
import { pathFor, payoutAddress } from '../payment/evm.js'
import {
  SweepFailure, beforeSign, call, check, heads, hex, l1FeeBound, operatorFee, origins, parseFee,
  preflight, quantity, read, receiptBlock, uint, verify,
} from './tx-chain.js'

const networkId = (market) => market.chainId
const gasPriceCall = ['eth_gasPrice', []]
const walletCalls = (from) => [
  ['eth_getTransactionCount', [from, 'latest']],
  ['eth_getTransactionCount', [from, 'pending']],
  ['eth_getBalance', [from, 'latest']],
  ['eth_getBalance', [from, 'pending']],
  gasPriceCall,
]

export function gasAddress(privateKey) {
  try {
    check(typeof privateKey === 'string' && /^0x[\da-f]{64}$/i.test(privateKey), 'gas_key')
    return privateKeyToAddress(privateKey).toLowerCase()
  } catch {
    throw new SweepFailure('gas_key')
  }
}

function scope({ rows, treasury, rpc, now }, from) {
  let group, proofs, allowed
  try {
    allowed = payoutAddress(treasury)
  } catch {
    throw new SweepFailure('invalid_treasury')
  }
  try {
    group = sweepGroup(rows)
    const { hub, market, entries } = group
    const pinned = selfHubFor(market.chainId)
    check(hub === (pinned ?? HUB) && hub === address(hub) && hub !== allowed && hub !== market.token &&
      entries.every((item) => item.address !== hub), 'invalid_rows')
    const mode = rows[0].paymentMode
    check(mode === 'direct' || mode === 'delegated', 'invalid_rows')
    proofs = rows.map((row, i) => {
      check(pinned === null ? !('selfHub' in row) : row.selfHub === hub, 'invalid_rows')
      check(row.paymentMode === mode && typeof row.channel === 'string' && /^[\da-f]{32}$/.test(row.channel) &&
        pathFor(row.channel) === group.paths[i] && Number.isSafeInteger(row.block) && row.block > 0 &&
        Number.isSafeInteger(row.createdAt) && row.createdAt > 0, 'invalid_rows')
      return { height: BigInt(row.block), hash: asHash(row.blockHash), createdAt: row.createdAt }
    })
  } catch {
    throw new SweepFailure('invalid_rows')
  }
  check(group.treasury === allowed, 'invalid_treasury')
  const { market } = group
  check(from !== allowed && from !== group.hub && from !== market.token &&
    group.entries.every((row) => row.address !== from), 'gas_wallet')
  check(typeof rpc === 'function' && typeof now === 'function', 'rpc')
  return { rpc, now, group, market, proofs, network: networkId(market) }
}

function wallet(values, priceLimit, fee) {
  const [confirmed, pending, balance, available, price] = values.map((value) => quantity(value))
  check(price > 0n && price <= priceLimit, 'gas_price')
  check(confirmed === pending && confirmed <= BigInt(Number.MAX_SAFE_INTEGER), 'pending_nonce')
  const required = fee ?? 21000n * price
  check(balance >= required && available >= required, 'insufficient_gas')
  return { nonce: Number(confirmed), gasPrice: price, balance, available }
}

function legacy(group, nonce, gas, gasPrice) {
  return {
    type: 'legacy', chainId: group.market.chainId, nonce, gas, gasPrice, to: group.hub, value: 0n, data: group.data,
  }
}

async function extraCost(state, transaction) {
  if (state.network !== 8453) return 0n
  const tag = state.latest.tag
  const bytes = size(serializeTransaction(transaction))
  const [bound, operator] = await read(state.rpc, [
    l1FeeBound(bytes, tag), operatorFee(transaction.gas, tag),
  ], 'base_fee')
  const l1 = parseFee(bound)
  check(l1 > 0n, 'base_fee')
  return l1 + parseFee(operator)
}

async function prepare(input) {
  const { sign, privateKey, maxGasPriceWei, maxFeeWei } = input
  check(typeof sign === 'boolean', 'invalid_limits')
  const priceLimit = uint(maxGasPriceWei, 'invalid_limits')
  const feeLimit = uint(maxFeeWei, 'invalid_limits')
  const from = gasAddress(privateKey)
  const request = scope(input, from)
  const { rpc, group, proofs } = request
  const { state, tip, values } = await heads(request, walletCalls(from))
  const { nonce, gasPrice, balance, available } = wallet(values, priceLimit)
  check(tip.baseFeePerGas == null || quantity(tip.baseFeePerGas) <= gasPrice, 'gas_price')
  await origins(state, proofs)
  const expected = await preflight(state, group, from)
  const tag = state.latest.tag
  const tx = { from, to: group.hub, value: '0x0', data: group.data, gasPrice: hex(gasPrice) }
  const [estimate] = await read(rpc, [['eth_estimateGas', [tx, tag]]], 'simulation')
  const used = quantity(estimate, 'simulation')
  const gas = (used * 120n + 99n) / 100n
  check(used >= 21000n && gas <= 30000000n && gas <= quantity(tip.gasLimit), 'simulation')
  const transaction = legacy(group, nonce, gas, gasPrice)
  const extra = await extraCost(state, transaction)
  const fee = gas * gasPrice + extra
  check(fee <= feeLimit, 'fee_cap')
  check(balance >= fee && available >= fee, 'insufficient_gas')
  const [simulation] = await read(rpc, [['eth_call', [{ ...tx, gas: hex(gas) }, tag]]], 'simulation')
  check(simulation === '0x', 'simulation')
  const finalValues = await beforeSign(state, group, expected, walletCalls(from))
  const last = wallet(finalValues, priceLimit, fee)
  check(last.nonce === nonce, 'pending_nonce')
  check(last.gasPrice <= gasPrice, 'gas_price')
  const record = {
    from, nonce: String(nonce), gas: String(gas), gasPriceWei: String(gasPrice),
    feeWei: String(fee), extraWei: String(extra),
  }
  if (!sign) return record
  try {
    const raw = await signTransaction({ privateKey, transaction })
    return { ...record, hash: keccak256(raw), raw }
  } catch {
    throw new SweepFailure('signing')
  }
}

export async function prepareSweep(input) {
  try {
    return await prepare(input)
  } catch (error) {
    throw error instanceof SweepFailure ? error : new SweepFailure('rpc')
  }
}

function record(input) {
  try {
    const nonce = uint(input.nonce, 'invalid_record', true)
    const gas = uint(input.gas, 'invalid_record')
    const gasPrice = uint(input.gasPriceWei, 'invalid_record')
    const fee = uint(input.feeWei, 'invalid_record')
    const extra = uint(input.extraWei, 'invalid_record', true)
    check(nonce <= BigInt(Number.MAX_SAFE_INTEGER) && gas >= 21000n && gas <= 30000000n &&
      fee === gas * gasPrice + extra, 'invalid_record')
    return {
      from: address(input.from), hash: asHash(input.hash), nonce: Number(nonce), gas, gasPrice, fee, extra,
    }
  } catch {
    throw new SweepFailure('invalid_record')
  }
}

function signaturePart(value) {
  check(typeof value === 'string' && /^0x[\da-f]{1,64}$/i.test(value), 'receipt')
  return '0x' + value.slice(2).padStart(64, '0')
}

async function original(tx, receipt, mined, group, saved) {
  const { hash, from, nonce, gas, gasPrice } = saved
  const chain = BigInt(group.market.chainId)
  const index = quantity(receipt.transactionIndex, 'receipt')
  check(index <= BigInt(Number.MAX_SAFE_INTEGER) && Array.isArray(mined.transactions) &&
    asHash(mined.transactions[Number(index)]) === hash && asHash(tx.hash) === hash &&
    address(tx.to) === group.hub && address(tx.from) === from && tx.blockNumber === receipt.blockNumber &&
    asHash(tx.blockHash) === asHash(receipt.blockHash) && tx.transactionIndex === receipt.transactionIndex &&
    (tx.chainId == null || quantity(tx.chainId, 'receipt') === chain) &&
    (tx.type == null || tx.type === '0x0') && tx.value === '0x0' && tx.input.toLowerCase() === group.data &&
    quantity(tx.nonce, 'receipt') === BigInt(nonce) && quantity(tx.gas, 'receipt') === gas &&
    quantity(tx.gasPrice, 'receipt') === gasPrice, 'receipt')
  const v = quantity(tx.v, 'receipt')
  check(v === chain * 2n + 35n || v === chain * 2n + 36n, 'receipt')
  const raw = serializeTransaction(legacy(group, nonce, gas, gasPrice), {
    r: signaturePart(tx.r), s: signaturePart(tx.s), v,
  })
  check(keccak256(raw) === hash &&
    address(await recoverTransactionAddress({ serializedTransaction: raw })) === from, 'receipt')
}

function events(receipt, group) {
  check(Array.isArray(receipt.logs), 'receipt')
  if (receipt.status === '0x0') {
    check(receipt.logs.length === 0, 'receipt')
    return 'reverted'
  }
  let prior
  for (const log of receipt.logs) {
    const index = quantity(log.logIndex, 'receipt')
    check((prior === undefined || index === prior + 1n) &&
      log.blockNumber === receipt.blockNumber && log.transactionIndex === receipt.transactionIndex &&
      (log.removed === false || log.removed === undefined), 'receipt')
    prior = index
  }
  check(settlement(receipt, group) === 'confirmed', 'receipt')
  return 'confirmed'
}

async function actualFees(request, receipt, saved) {
  const { network, rpc } = request
  const gas = quantity(receipt.gasUsed, 'receipt')
  const price = quantity(receipt.effectiveGasPrice, 'receipt')
  check(gas >= 21000n && gas <= saved.gas && price > 0n &&
    (network === 42161 ? price <= saved.gasPrice : price === saved.gasPrice), 'receipt')
  let l1 = 0n
  let operator = 0n
  if (network === 8453) {
    l1 = quantity(receipt.l1Fee, 'receipt')
    const [result] = await read(rpc, [operatorFee(gas, receipt.blockNumber)], 'base_fee')
    operator = parseFee(result)
    check(l1 > 0n, 'receipt')
  } else if (network === 42161 && receipt.gasUsedForL1 != null) {
    const l1Gas = quantity(receipt.gasUsedForL1, 'receipt')
    check(l1Gas <= gas - 21000n, 'receipt')
    l1 = l1Gas * price
  }
  const fee = gas * price + (network === 8453 ? l1 + operator : 0n)
  check(fee <= saved.fee, 'receipt')
  return {
    gasUsed: String(gas), actualFeeWei: String(fee),
    ...(network === 8453 && { l1FeeWei: String(l1), operatorFeeWei: String(operator) }),
    ...(network === 42161 && receipt.gasUsedForL1 != null && { l1FeeWei: String(l1) }),
  }
}

async function reconcile(request, saved, state, receipt) {
  const { hash, from } = saved
  const { rpc, group, proofs } = request
  check(asHash(receipt.transactionHash) === hash && address(receipt.to) === group.hub &&
    address(receipt.from) === from && (receipt.type == null || receipt.type === '0x0') &&
    (receipt.chainId == null || quantity(receipt.chainId, 'receipt') === BigInt(group.market.chainId)), 'receipt')
  const height = quantity(receipt.blockNumber, 'receipt')
  check(proofs.every((item) => item.height < height), 'receipt')
  if (height > state.final.height) return { state: 'pending' }
  const tag = receipt.blockNumber
  const [mined, tx] = await read(rpc, [
    ['eth_getBlockByNumber', [tag, false]], ['eth_getTransactionByHash', [hash]],
  ])
  const at = receiptBlock(state.final, receipt, mined)
  await origins({ rpc, final: at }, proofs, 'receipt')
  await original(tx, receipt, mined, group, saved)
  const outcome = events(receipt, group)
  const fees = await actualFees(request, receipt, saved)
  const [after] = await verify(state, [at, state.final], outcome === 'confirmed'
    ? [call(group.hub, totalsCall(group), tag)] : [])
  if (outcome === 'confirmed') {
    const entries = group.entries.map((item) => ({ ...item, balance: '0', swept: item.received }))
    matchTotals({ ...group, entries }, after)
  }
  return { state: outcome, block: String(height), blockHash: at.hash, ...fees }
}

export async function receiptSweep(input) {
  const saved = record(input)
  const request = scope(input, saved.from)
  check((request.network === 8453) === (saved.extra > 0n), 'invalid_record')
  try {
    const { state, values: [receipt] } = await heads(request, [['eth_getTransactionReceipt', [saved.hash]]])
    if (receipt === null) return { state: 'pending' }
    return await reconcile(request, saved, state, receipt)
  } catch (error) {
    if (error instanceof SweepFailure && ['rpc', 'chain_changed', 'chain_stale', 'base_fee'].includes(error.code))
      throw error
    return { state: 'review' }
  }
}
