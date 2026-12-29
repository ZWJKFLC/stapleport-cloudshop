import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { failure, requireValue } from './transport.js'
import { BSC_USDT, HUB, USDT } from './market.js'
import { compareAmounts, readReceipts } from './receipts.js'

export { HUB, USDT }
const chainQuery = ['eth_chainId', []]
const chainTag = (market) => '0x' + market.chainId.toString(16)
const maxFinalityLag = 30 * 60 * 1000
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
    pad(invoice.market.token) +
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
      /^0{24}/.test(f[7]) &&
      /^0{24}/.test(f[8]),
  )
  const request = { token: invoice.market.token, paths: [invoice.path], accounts: [invoice.address] }
  const info = {
    path: '0x' + f[6],
    token: '0x' + f[7].slice(-40),
    account: '0x' + f[8].slice(-40),
    balance: BigInt('0x' + f[9]),
    paid_total: BigInt('0x' + f[10]),
    received: BigInt('0x' + f[11]),
  }
  const group = { accountinfos: [info], total_received: BigInt('0x' + f[4]) }
  try {
    const [receipt] = readReceipts([request], [group])
    const { accountMatched, balance, paidTotal, received } = receipt.rows[0]
    requireValue(accountMatched && received < (1n << 256n) - 1n)
    return { balance, swept: paidTotal, received }
  } catch (error) {
    if (error instanceof RangeError) throw failure('invalid_evidence')
    throw error
  }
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

function sameBlock(actual, expected, error = 'chain_unavailable') {
  requireValue(
    actual?.number === expected.number &&
      actual.hash === expected.hash &&
      actual.timestamp === expected.timestamp,
    error,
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

function settlement(receipt, invoice, strict) {
  const { address, treasury, hub, path, due } = invoice
  const { token } = invoice.market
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
        (!strict || log.blockNumber === undefined || log.blockNumber === receipt.blockNumber) &&
        Array.isArray(log.topics) &&
        log.topics.every((t) => typeof t === 'string'),
    )
    const [kind, from, to] = log.topics.map((t) => t.toLowerCase())
    if (kind === TRANSFER && log.address.toLowerCase() === token) {
      requireValue(log.topics.length === 3)
      const value = BigInt('0x' + fields(log.data, 1)[0])
      if (from === walletTopic && to === hubTopic) inbound += value
      if (from === hubTopic && to === treasuryTopic) payout += value
    }
    if (kind === LEAN && log.address.toLowerCase() === hub) {
      requireValue(!event && log.topics.length === 3 && from === treasuryTopic && to === topic(token))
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

export function checkFreshness(client, { time, tipTime }) {
  if (!client.market) return
  const now = client.now()
  requireValue(
    tipTime >= now - 90000 && tipTime <= now && time >= now - maxFinalityLag && time <= tipTime,
    'chain_unavailable',
  )
}

async function finalizedHead(client, market) {
  const bsc = market.chainId === 56
  const [chain, head, live] = await client.rpc([
    chainQuery, header('finalized'), ...(bsc ? [] : [header('latest')]),
  ])
  const time = blockTime(head)
  requireValue(chain === chainTag(market))
  const tipTime = bsc ? time : blockTime(live)
  if (!client.market) {
    const now = client.now()
    requireValue(time >= now - 90000 && time <= now + 15000, 'chain_unavailable')
  } else checkFreshness(client, { time, tipTime })
  if (!bsc) {
    requireValue(Number(head.number) <= Number(live.number), 'chain_unavailable')
    if (Number(head.number) === Number(live.number)) sameBlock(head, live)
    else requireValue(head.hash.toLowerCase() !== live.hash.toLowerCase(), 'chain_unavailable')
  }
  return { head, tipTime }
}

export async function evidence(client, input) {
  const market = client.market ?? BSC_USDT
  const invoice = { ...input, market }
  const { hub, treasury } = invoice
  const { head, tipTime } = await finalizedHead(client, market)
  const height = head.number
  const [hubCode, version, tokenCode, decimals, wallet, total] = await client.rpc([
    code(hub, height),
    call(hub, '0xe51a9fea', height),
    code(market.token, height),
    call(market.token, '0x313ce567', height),
    walletQuery(invoice, height),
    totalsQuery(invoice, height),
  ])
  const account = fields(wallet, 1)[0]
  const address = '0x' + account.slice(-40)
  requireValue(
    deployed(hubCode) &&
      deployed(tokenCode) &&
      version === '0x' + word(1) &&
      decimals === '0x' + word(market.decimals) &&
      account === pad(address) &&
      !ZERO.test(address) &&
      address !== treasury &&
      address !== hub &&
      address !== market.token &&
      address !== USDT &&
      (invoice.address === undefined || invoice.address === address),
  )
  const state = totals(total, { ...invoice, address })
  const [again, chain] = await client.rpc([header(height), ...(client.market ? [chainQuery] : [])])
  if (client.market) requireValue(chain === chainTag(market))
  sameBlock(again, head)
  const snapshot = { ...state, address, head, tipTime, ...checkpoint(head) }
  checkFreshness(client, snapshot)
  return snapshot
}

function marketProbe(latest, low, high, cutoff, reads) {
  const right = Number(high.number)
  const left = low ? Number(low.number) : 0
  if (reads === 0) return Math.max(1, right - 16)
  const blocks = low ? right - left : latest.block - right
  const time = blockTime(high)
  const span = low ? time - blockTime(low) : latest.time - time
  if (low && (span <= 1000 || reads >= 8)) return Math.floor((left + right) / 2)
  if (!span) return Math.max(1, right - blocks * 4)
  const estimate = time - cutoff < 1000
    ? Math.ceil((1000 * blocks) / span)
    : Math.floor(((time - cutoff) / span) * blocks) + 1
  const distance = !low && reads >= 5 ? Math.max(estimate, 2 ** (reads - 1)) : estimate
  return Math.max(left + 1, right - distance)
}

async function historyBefore(client, invoice, latest, cutoff) {
  const history = (calls) => client.rpc(calls, { history: true })
  let high = latest.head
  let low
  let step = 1
  for (let reads = 0; reads < 22; reads++) {
    const right = Number(high.number)
    const left = low ? Number(low.number) : 0
    if (right - left <= 1) break
    const probe = client.market
      ? marketProbe(latest, low, high, cutoff, reads)
      : low ? Math.floor((left + right) / 2) : Math.max(1, latest.block - step)
    const tag = '0x' + probe.toString(16)
    const [candidate] = await history([header(tag)])
    const time = blockTime(candidate)
    requireValue(
      candidate.number === tag &&
        candidate.hash.toLowerCase() !== high.hash.toLowerCase() &&
        time <= blockTime(high) &&
        (!low || (candidate.hash.toLowerCase() !== low.hash.toLowerCase() && time >= blockTime(low))),
    )
    if (time < cutoff) low = candidate
    else high = candidate
    step *= 16
  }
  requireValue(
    low && Number(low.number) + 1 === Number(high.number) &&
      blockTime(low) < cutoff && blockTime(high) >= cutoff,
  )
  const [chain, wallet, total] = await history([
    chainQuery,
    walletQuery(invoice, low.number),
    totalsQuery(invoice, low.number),
  ])
  requireValue(chain === chainTag(invoice.market) && fields(wallet, 1)[0] === pad(invoice.address))
  const prior = totals(total, invoice)
  requireValue(prior.received <= latest.received && prior.swept <= latest.swept)
  const [before, after, head, finalChain] = await history([
    header(low.number),
    header(high.number),
    header(latest.head.number),
    ...(client.market ? [chainQuery] : []),
  ])
  if (client.market) {
    requireValue(finalChain === chainTag(invoice.market))
    requireValue(
      [high, after].every((block) => block.parentHash === undefined ||
        (isHash(block.parentHash) && block.parentHash.toLowerCase() === low.hash.toLowerCase())),
      'chain_unavailable',
    )
  }
  sameBlock(before, low)
  sameBlock(after, high)
  sameBlock(head, latest.head)
  return { low, prior }
}

export async function openingEvidence(client, invoice, latest) {
  const openingSecond = Math.floor(invoice.createdAt / 1000) * 1000
  const { prior } = await historyBefore(client, invoice, latest, openingSecond)
  requireValue(prior.received === 0n)
}

export async function deadlineEvidence(client, invoice, latest) {
  const { createdAt, expiresAt, due } = invoice
  const { low, prior } = await historyBefore(client, invoice, latest, expiresAt)
  const { relation } = compareAmounts({ received: prior.received, baseline: 0n, due })
  requireValue(relation === 'exact', relation === 'excess' ? 'overpaid' : 'late_payment')
  requireValue(blockTime(low) + 999 >= createdAt)
  return { ...checkpoint(low), deadlineReceived: prior.received.toString() }
}

export async function receiptDetails(client, invoice, snapshot, tx, execution) {
  const [receipt, chain] = await client.rpc([
    ['eth_getTransactionReceipt', [tx]], ...(client.market ? [chainQuery] : []),
  ])
  if (client.market) requireValue(chain === chainTag(invoice.market), 'chain_changed')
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
  const { inbound, net } = settlement(receipt, invoice, !!client.market)
  if (execution) requireValue(execution.block === Number(receipt.blockNumber) &&
    execution.blockHash === receipt.blockHash.toLowerCase())
  const atHead = receipt.blockNumber === snapshot.head.number
  const [block, ...other] = await client.rpc([
    header(receipt.blockNumber),
    ...(client.market ? [chainQuery] : []),
    ...(client.market && !atHead ? [header(snapshot.head.number)] : []),
    ...(inbound < invoice.due ? [totalsQuery(invoice, receipt.blockNumber)] : []),
  ])
  if (client.market) {
    requireValue(other[0] === chainTag(invoice.market), 'chain_changed')
    sameBlock(atHead ? block : other[1], snapshot.head, 'chain_changed')
  }
  const at = blockTime(block)
  requireValue(
    block.number === receipt.blockNumber &&
      block.hash.toLowerCase() === receipt.blockHash.toLowerCase() &&
      at <= snapshot.time &&
      at + 999 >= invoice.createdAt,
  )
  if (!client.market && atHead) sameBlock(block, snapshot.head)
  if (inbound < invoice.due) {
    const state = totals(other.at(-1), invoice)
    requireValue(state.swept === invoice.due && state.received === invoice.due)
  }
  return { tx, ...(net === undefined ? {} : { net }) }
}
