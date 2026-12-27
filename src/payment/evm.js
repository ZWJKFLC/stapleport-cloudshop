import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { requireValue } from './transport.js'

export const HUB = '0x16c171e909c29d86267150f004bdd26a6b0d2743'
export const USDT = '0x55d398326f99059ff775485246999027b3197955'
const LEAN = '0x4bf753ba1e2b7d53317c850c30ecfa0a61ff19f4ded1f7c838a05dd9efbd3092'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const ZERO = /^0x0+$/i
const rawAddress = (value) => typeof value === 'string' && /^0x[\da-f]{40}$/i.test(value)
const digest = (value) => bytesToHex(keccak_256(new TextEncoder().encode(value)))
const word = (value) => value.toString(16).padStart(64, '0')
const pad = (hex) => word(hex.slice(2))
const topic = (hex) => '0x' + pad(hex)
const header = (block) => ['eth_getBlockByNumber', [block, false]]
const call = (to, data, block) => ['eth_call', [{ to, data }, block]]
const code = (to, block) => ['eth_getCode', [to, block]]
const deployed = (value) =>
  typeof value === 'string' && /^0x(?:[\da-f]{2})+$/i.test(value) && !ZERO.test(value)
const quantity = (text) => typeof text === 'string' && /^0x[1-9a-f][\da-f]{0,11}$/i.test(text)

export const pathFor = (channel) => '0x' + digest(channel)
export const isHash = (value) =>
  typeof value === 'string' && /^0x[\da-f]{64}$/i.test(value) && !ZERO.test(value)

export function payoutAddress(value) {
  const input = typeof value === 'string' ? value.trim() : ''
  const lower = input.toLowerCase()
  requireValue(
    rawAddress(input) && input.startsWith('0x') && !ZERO.test(lower) && lower !== HUB && lower !== USDT,
    'invalid_address',
  )
  const body = input.slice(2)
  if (body !== body.toLowerCase() && body !== body.toUpperCase()) {
    const hash = digest(lower.slice(2))
    const checksum = [...lower.slice(2)]
      .map((c, i) => (Number.parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c))
      .join('')
    requireValue(body === checksum, 'invalid_address')
  }
  return lower
}

function fields(hex, count) {
  requireValue(typeof hex === 'string' && hex.length === count * 64 + 2 && /^0x[\da-f]+$/i.test(hex))
  return hex.slice(2).toLowerCase().match(/.{64}/g)
}

function totalsQuery(invoice, block) {
  const data =
    '0x25b9516b' +
    pad(invoice.treasury) +
    word(64) +
    word(1) +
    word(32) +
    pad(USDT) +
    word(64) +
    word(1) +
    invoice.path.slice(2)
  return call(invoice.hub, data, block)
}

function walletQuery(invoice, block) {
  return call(invoice.hub, '0xe79bd9dd' + pad(invoice.treasury) + invoice.path.slice(2), block)
}

function totals(result, invoice) {
  const f = fields(result, 12)
  requireValue(
    f[0] === word(32) &&
      f[1] === word(1) &&
      f[2] === word(32) &&
      f[3] === word(64) &&
      f[5] === word(1) &&
      f[6] === invoice.path.slice(2) &&
      f[7] === pad(USDT) &&
      f[8] === pad(invoice.address) &&
      f[4] === f[11],
  )
  const [balance, swept, received] = f.slice(9).map((x) => BigInt('0x' + x))
  requireValue(balance + swept === received && received < (1n << 256n) - 1n)
  return { balance, swept, received }
}

function blockTime(block) {
  requireValue(quantity(block?.number) && isHash(block.hash) && quantity(block.timestamp))
  const time = Number(block.timestamp) * 1000
  requireValue(Number.isSafeInteger(time))
  return time
}

function checkpoint(block) {
  const time = blockTime(block)
  return { block: Number(block.number), blockHash: block.hash.toLowerCase(), time }
}

function sameBlock(actual, expected) {
  requireValue(
    actual?.number === expected.number &&
      actual.hash === expected.hash &&
      actual.timestamp === expected.timestamp,
    'chain_unavailable',
  )
}

function leanEvent(data, path) {
  requireValue(
    typeof data === 'string' && data.length >= 386 && data.length <= 262146 && (data.length - 2) % 64 === 0,
  )
  const f = fields(data, (data.length - 2) / 64)
  requireValue(f[3] === word(128) && f[4] === word(f.length - 5) && f.slice(5).includes(path.slice(2)))
  return { swept: BigInt('0x' + f[0]), paidOut: BigInt('0x' + f[1]), single: f.length === 6 }
}

function settlement(receipt, invoice) {
  const { address, treasury, hub, path, due } = invoice
  const walletTopic = topic(address)
  const hubTopic = topic(hub)
  const treasuryTopic = topic(treasury)
  let inbound = 0n
  let payout = 0n
  let event
  requireValue(Array.isArray(receipt.logs))
  for (const log of receipt.logs) {
    requireValue(
      log &&
        !log.removed &&
        rawAddress(log.address) &&
        log.transactionHash?.toLowerCase() === receipt.transactionHash.toLowerCase() &&
        log.blockHash?.toLowerCase() === receipt.blockHash.toLowerCase() &&
        Array.isArray(log.topics) &&
        log.topics.every((t) => typeof t === 'string'),
    )
    const [kind, from, to] = log.topics.map((t) => t.toLowerCase())
    if (kind === TRANSFER && log.address.toLowerCase() === USDT) {
      requireValue(log.topics.length === 3)
      const value = BigInt('0x' + fields(log.data, 1)[0])
      if (from === walletTopic && to === hubTopic) inbound += value
      if (from === hubTopic && to === treasuryTopic) payout += value
    }
    if (kind === LEAN && log.address.toLowerCase() === hub) {
      requireValue(!event && log.topics.length === 3 && from === treasuryTopic && to === topic(USDT))
      event = leanEvent(log.data, path)
      requireValue(inbound > 0n && payout > 0n && event.paidOut === payout)
    }
  }
  requireValue(
    event &&
      inbound <= due &&
      inbound <= event.swept &&
      payout === event.paidOut &&
      payout <= event.swept &&
      (!event.single || inbound === event.swept),
  )
  return { inbound, net: event.single && inbound === due ? payout.toString() : undefined }
}

export async function evidence(client, invoice) {
  const { hub, treasury } = invoice
  const [chain, head] = await client.rpc([['eth_chainId', []], header('finalized')])
  const time = blockTime(head)
  requireValue(chain === '0x38')
  requireValue(time >= client.now() - 90000 && time <= client.now() + 15000, 'chain_unavailable')
  const height = head.number
  const [hubCode, version, tokenCode, decimals, wallet, total] = await client.rpc([
    code(hub, height),
    call(hub, '0xe51a9fea', height),
    code(USDT, height),
    call(USDT, '0x313ce567', height),
    walletQuery(invoice, height),
    totalsQuery(invoice, height),
  ])
  const account = fields(wallet, 1)[0]
  const address = '0x' + account.slice(-40)
  requireValue(
    deployed(hubCode) &&
      deployed(tokenCode) &&
      version === '0x' + word(1) &&
      decimals === '0x' + word(18) &&
      account === pad(address) &&
      !ZERO.test(address) &&
      address !== treasury &&
      address !== hub &&
      address !== USDT &&
      (invoice.address === undefined || invoice.address === address),
  )
  const state = totals(total, { ...invoice, address })
  const [again] = await client.rpc([header(height)])
  sameBlock(again, head)
  return { ...state, address, head, ...checkpoint(head) }
}

export async function deadlineEvidence(client, invoice, latest) {
  const { createdAt, expiresAt, due } = invoice
  const history = (calls) => client.rpc(calls, { history: true })
  let high = latest.head
  let low
  let step = 1
  for (let reads = 0; reads < 22; reads++) {
    const right = Number(high.number)
    const left = low ? Number(low.number) : 0
    if (right - left <= 1) break
    const probe = low ? Math.floor((left + right) / 2) : Math.max(1, latest.block - step)
    const tag = '0x' + probe.toString(16)
    const [candidate] = await history([header(tag)])
    const time = blockTime(candidate)
    requireValue(
      candidate.number === tag &&
        candidate.hash !== high.hash &&
        time <= blockTime(high) &&
        (!low || (candidate.hash !== low.hash && time >= blockTime(low))),
    )
    if (time < expiresAt) low = candidate
    else high = candidate
    step *= 16
  }
  requireValue(low && Number(low.number) + 1 === Number(high.number))
  const [chain, wallet, total] = await history([
    ['eth_chainId', []],
    walletQuery(invoice, low.number),
    totalsQuery(invoice, low.number),
  ])
  requireValue(chain === '0x38' && fields(wallet, 1)[0] === pad(invoice.address))
  const prior = totals(total, invoice)
  requireValue(prior.received <= latest.received && prior.swept <= latest.swept)
  const [before, after, head] = await history([
    header(low.number),
    header(high.number),
    header(latest.head.number),
  ])
  sameBlock(before, low)
  sameBlock(after, high)
  sameBlock(head, latest.head)
  requireValue(prior.received === due, prior.received > due ? 'overpaid' : 'late_payment')
  requireValue(blockTime(low) + 999 >= createdAt)
  return { ...checkpoint(low), deadlineReceived: prior.received.toString() }
}

export async function receiptDetails(client, invoice, snapshot, tx) {
  const [receipt] = await client.rpc([['eth_getTransactionReceipt', [tx]]])
  requireValue(
    receipt?.status === '0x1' &&
      isHash(receipt.transactionHash) &&
      receipt.transactionHash.toLowerCase() === tx &&
      rawAddress(receipt.to) &&
      receipt.to.toLowerCase() === invoice.hub &&
      isHash(receipt.blockHash) &&
      quantity(receipt.blockNumber) &&
      Number(receipt.blockNumber) <= snapshot.block,
  )
  const { inbound, net } = settlement(receipt, invoice)
  const [block, prior] = await client.rpc([
    header(receipt.blockNumber),
    ...(inbound < invoice.due ? [totalsQuery(invoice, receipt.blockNumber)] : []),
  ])
  const at = blockTime(block)
  requireValue(
    block.number === receipt.blockNumber &&
      block.hash.toLowerCase() === receipt.blockHash.toLowerCase() &&
      at <= snapshot.time &&
      at + 999 >= invoice.createdAt,
  )
  if (block.number === snapshot.head.number) sameBlock(block, snapshot.head)
  if (prior !== undefined) {
    const state = totals(prior, invoice)
    requireValue(state.swept === invoice.due && state.received === invoice.due)
  }
  return { tx, ...(net === undefined ? {} : { net }) }
}
