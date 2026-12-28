import { chainTag } from '../../public/admin/sweep-markets.js'
import {
  LEAN, asHash, matchTotals, pad, totalsCall, units, word,
} from '../../public/admin/sweep-tx.js'

const oracle = '0x420000000000000000000000000000000000000f'
const chain = ['eth_chainId', []]
const header = (height) => ['eth_getBlockByNumber', [height, false]]
const codeAt = (address, height) => ['eth_getCode', [address, height]]
const deployed = (code) =>
  typeof code === 'string' && /^0x(?:[\da-f]{2})+$/i.test(code) && !/^0x0+$/i.test(code)
const zero = '0x' + '0'.repeat(40)

export const hex = (n) => '0x' + n.toString(16)
export const call = (to, data, height) => ['eth_call', [{ to, data }, height]]
export const operatorFee = (gas, height) => call(oracle, '0x275aedd2' + word(gas), height)
export const l1FeeBound = (bytes, height) => call(oracle, '0xf1c7a58b' + word(bytes), height)
const settingsCall = ({ hub, treasury }, tag) => call(hub, '0x4b1dcfeb' + pad(treasury), tag)

export class SweepFailure extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export function check(condition, code) {
  if (!condition) throw new SweepFailure(code)
}

export function quantity(value, code = 'rpc') {
  check(typeof value === 'string' && /^0x(0|[1-9a-f][\da-f]{0,63})$/i.test(value), code)
  return BigInt(value)
}

export function uint(value, code, allowZero = false) {
  check(typeof value === 'string' && /^(0|[1-9]\d{0,77})$/.test(value), code)
  const n = BigInt(value)
  check(n < 1n << 256n && (allowZero || n > 0n), code)
  return n
}

export function parseFee(result) {
  check(typeof result === 'string' && /^0x[\da-f]{64}$/i.test(result), 'base_fee')
  return BigInt(result)
}

export async function read(rpc, calls, code = 'rpc') {
  const values = []
  for (let i = 0; i < calls.length; i += 10) {
    const batch = calls.slice(i, i + 10)
    let reply
    try {
      reply = await rpc(batch)
    } catch {
      throw new SweepFailure(code)
    }
    check(Array.isArray(reply) && reply.length === batch.length, code)
    values.push(...reply)
  }
  return values
}

function block(input, tag) {
  const height = quantity(input?.number)
  const time = Number(quantity(input.timestamp)) * 1000
  check(height > 0n && height <= BigInt(Number.MAX_SAFE_INTEGER) &&
    (!tag || tag === input.number) && Number.isSafeInteger(time) && time > 0, 'rpc')
  return { height, time, tag: input.number, hash: asHash(input.hash) }
}

function same(a, b) {
  check(a.hash === b.hash && a.height === b.height && a.time === b.time, 'chain_changed')
}

function fresh({ final, latest, now, network }) {
  const at = now()
  const bsc = network === 56
  check(Number.isSafeInteger(at) && at > 0 && latest.time >= at - 90000 &&
    latest.time <= at + (bsc ? 15000 : 0) && final.time >= at - (bsc ? 90000 : 1800000) &&
    final.time <= latest.time && final.height <= latest.height, 'chain_stale')
  if (final.height === latest.height) same(final, latest)
  else check(final.hash !== latest.hash, 'chain_changed')
}

export async function heads({ rpc, market, now, network }, calls) {
  const [id, finalized, tip, ...values] = await read(rpc, [chain, header('finalized'), header('latest'), ...calls])
  check(id === chainTag(market), 'chain_changed')
  const state = { rpc, market, now, network, final: block(finalized), latest: block(tip) }
  fresh(state)
  return { state, tip, values }
}

export async function verify(state, blocks, calls = []) {
  const unique = [...new Map(blocks.map((item) => [item.tag, item])).values()]
  const [id, ...values] = await read(state.rpc, [chain, ...unique.map((item) => header(item.tag)), ...calls])
  check(id === chainTag(state.market), 'chain_changed')
  unique.forEach((item, i) => same(item, block(values[i], item.tag)))
  fresh(state)
  return values.slice(unique.length)
}

export async function origins(state, proofs, conflict = 'chain_changed') {
  const { final, rpc } = state
  const heights = new Set()
  for (const proof of proofs) {
    check(proof.height <= final.height, 'chain_stale')
    if (proof.height !== final.height) heights.add(hex(proof.height))
  }
  const byTag = new Map([[final.tag, final]])
  const tags = [...heights]
  for (let i = 0; i < tags.length; i += 2) {
    const pair = tags.slice(i, i + 2)
    const anchors = await read(rpc, pair.map(header))
    pair.forEach((tag, j) => byTag.set(tag, block(anchors[j], tag)))
  }
  for (const proof of proofs) {
    const anchor = byTag.get(hex(proof.height))
    check(anchor.hash === proof.hash && anchor.time <= final.time && anchor.time + 999 >= proof.createdAt &&
      (anchor.height === final.height || anchor.hash !== final.hash), conflict)
  }
}

export function receiptBlock(final, receipt, mined) {
  const at = block(mined, receipt.blockNumber)
  check(at.hash === asHash(receipt.blockHash) && at.time <= final.time && at.height <= final.height, 'receipt')
  if (at.height === final.height) same(at, final)
  else check(at.hash !== final.hash, 'receipt')
  return at
}

function abiAddress(result, words) {
  check(typeof result === 'string' && result.length === words * 64 + 2 &&
    /^0x[\da-f]+$/i.test(result) && result.slice(-64, -40) === '0'.repeat(24), 'contract')
  return '0x' + result.slice(-40).toLowerCase()
}

async function contracts(rpc, group, from, tag) {
  const { market, hub } = group
  const [hubCode, tokenCode, version, decimals, router, settings, totals] = await read(rpc, [
    codeAt(hub, tag),
    codeAt(market.token, tag),
    call(hub, '0xe51a9fea', tag),
    call(market.token, '0x313ce567', tag),
    call(hub, '0x9ccfa66f' + LEAN.slice(2).padEnd(64, '0'), tag),
    settingsCall(group, tag),
    call(hub, totalsCall(group), tag),
  ])
  const logic = abiAddress(router, 1)
  const auth = abiAddress(settings, 5)
  check(deployed(hubCode) && deployed(tokenCode) && logic !== zero &&
    version === '0x' + word(1) && decimals === '0x' + word(market.decimals), 'contract')
  check(auth === zero || auth === from, 'permission')
  try {
    matchTotals(group, totals)
  } catch {
    throw new SweepFailure('balance_changed')
  }
  return { logic, auth, totals: totals.toLowerCase() }
}

export async function preflight(state, group, from) {
  const { rpc, final, latest, market } = state
  const first = await contracts(rpc, group, from, final.tag)
  const calls = [codeAt(first.logic, final.tag)]
  if (final.tag !== latest.tag) {
    const last = await contracts(rpc, group, from, latest.tag)
    check(last.logic === first.logic && last.auth === first.auth, 'contract')
    calls.push(codeAt(first.logic, latest.tag))
  }
  const accounts = group.entries.flatMap((row) => [
    call(group.hub, '0xe79bd9dd' + pad(group.treasury) + row.path.slice(2), final.tag),
    call(market.token, '0x70a08231' + pad(row.address), final.tag),
  ])
  const values = await read(rpc, [...calls, ...accounts])
  check(values.slice(0, calls.length).every(deployed), 'contract')
  group.entries.forEach((row, i) => {
    const start = calls.length + 2 * i
    check(abiAddress(values[start], 1) === row.address &&
      values[start + 1] === '0x' + word(units(row.balance, market.decimals)), 'balance_changed')
  })
  return first
}

export async function beforeSign(state, group, expected, calls) {
  const [settings, totals, ...wallet] = await verify(state, [state.final, state.latest], [
    settingsCall(group, 'latest'), call(group.hub, totalsCall(group), 'latest'), ...calls,
  ])
  check(abiAddress(settings, 5) === expected.auth, 'permission')
  check(typeof totals === 'string' && totals.toLowerCase() === expected.totals, 'balance_changed')
  return wallet
}
