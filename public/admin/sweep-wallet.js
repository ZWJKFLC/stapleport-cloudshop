import {
  LEAN,
  SweepError,
  address,
  asHash,
  check,
  matchTotals,
  pad,
  settlement,
  sweepGroup,
  totalsCall,
  word,
} from './sweep-tx.js'
import { chainTag, nativeSymbol } from './sweep-markets.js'

const ZERO = '0x' + '0'.repeat(40)
const hex = (number) => '0x' + number.toString(16)
const deployed = (code) =>
  typeof code === 'string' && /^0x(?:[a-f\d]{2})+$/i.test(code) && !/^0x0+$/i.test(code)
const unavailable = '钱包节点暂时无法核验链上数据，请稍后再试。'
const simulation = '模拟或估算失败，请检查归集权限、余额及合约报价路径。不会切换到付费接口。'
const changed = '钱包、合约或费用已变动，请重新预览。'

export function requireProvider(provider) {
  check(typeof provider?.request === 'function', '请用带 EVM 钱包的浏览器打开，切到订单所在网络后再试。')
  return provider
}

function quantity(value) {
  check(typeof value === 'string' && /^0x(?:0|[1-9a-f][\da-f]{0,63})$/i.test(value), unavailable)
  return BigInt(value)
}

async function request(provider, method, params = [], issue = unavailable) {
  let timer
  try {
    const response = provider.request({ method, params })
    if (method === 'eth_requestAccounts') return await response
    return await Promise.race([
      response,
      new Promise((_, reject) => {
        timer = setTimeout(reject, 20000)
      }),
    ])
  } catch (error) {
    throw new SweepError(error?.code === 4001 ? '已取消连接钱包。' : issue)
  } finally {
    clearTimeout(timer)
  }
}

async function chain(provider, market) {
  requireProvider(provider)
  const current = await request(provider, 'eth_chainId')
  check(
    typeof current === 'string' && current.toLowerCase() === chainTag(market),
    '请在钱包中切换至 ' + market.network + ' 主网（链 ID ' + market.chainId + '）。',
  )
}

async function account(provider, market, connect) {
  await chain(provider, market)
  const accounts = await request(provider, connect ? 'eth_requestAccounts' : 'eth_accounts')
  check(Array.isArray(accounts) && accounts.length, '未连接钱包，请重新预览。')
  await chain(provider, market)
  return address(accounts[0])
}

function abiAddress(result, key, words = 1) {
  check(typeof result === 'string' && result.length === words * 64 + 2 && /^0x[\da-f]+$/i.test(result), key)
  const value = result.slice(-64).toLowerCase()
  check(value.startsWith('0'.repeat(24)), key)
  return '0x' + value.slice(-40)
}

async function headAt(provider, tag, market) {
  const data = await request(provider, 'eth_getBlockByNumber', [tag, false])
  check(
    data && quantity(data.number) > 0n && (tag === 'latest' || tag === 'finalized' || data.number === tag),
    unavailable,
  )
  const hash = asHash(data.hash)
  if (tag === 'latest' || tag === 'finalized') {
    const time = Number(quantity(data.timestamp)) * 1000
    const bsc = market.chainId === 56
    const maxAge = tag === 'finalized' && !bsc ? 30 * 60 * 1000 : 90000
    const now = Date.now()
    check(
      time >= now - maxAge && time <= now + (bsc ? 15000 : 0),
      '钱包节点区块时间异常，请检查时间和网络。',
    )
  }
  return { ...data, hash }
}

async function finalizedHead(provider, market) {
  const final = await headAt(provider, 'finalized', market)
  if (market.chainId !== 56) {
    const latest = await headAt(provider, 'latest', market)
    check(
      quantity(final.number) <= quantity(latest.number) &&
        quantity(final.timestamp) <= quantity(latest.timestamp) &&
        (final.number === latest.number
          ? final.hash === latest.hash && final.timestamp === latest.timestamp
          : final.hash !== latest.hash),
      unavailable,
    )
  }
  return final
}

async function contracts(provider, group, from, block) {
  const { market, hub } = group
  const view = (to, data) => request(provider, 'eth_call', [{ to, data }, block])
  const code = (addr) => request(provider, 'eth_getCode', [addr, block])
  const [hubCode, token, version, decimals, result, settings, totals] = await Promise.all([
    code(hub),
    code(market.token),
    view(hub, '0xe51a9fea'),
    view(market.token, '0x313ce567'),
    view(hub, '0x9ccfa66f' + LEAN.slice(2).padEnd(64, '0')),
    view(hub, '0x4b1dcfeb' + pad(group.treasury)),
    view(hub, totalsCall(group)),
  ])
  const issue = '无法确认 ' + market.network + ' 归集合约或所选代币精度，已停止操作。'
  check(
    deployed(hubCode) && deployed(token) && version === '0x' + word(1) && decimals === '0x' + word(market.decimals),
    issue,
  )
  const logic = abiAddress(result, issue)
  check(logic !== ZERO && deployed(await code(logic)), issue)
  const auth = abiAddress(settings, issue, 5)
  check(
    auth === ZERO || from === auth || from === group.treasury,
    '当前钱包未获归集权限，请使用国库或已获授权的钱包。',
  )
  matchTotals(group, totals)
  return { logic, auth }
}

export async function previewSweep(provider, rows, previous = null) {
  const group = sweepGroup(rows)
  const { market } = group
  if (previous) check(previous.group.market === market && previous.group.hub === group.hub &&
    previous.transaction.to === group.hub && previous.provider === provider, changed)
  const from = await account(provider, market, !previous)
  if (previous) {
    check(
      from === previous.from &&
        group.data === previous.group.data &&
        group.total === previous.group.total,
      changed,
    )
  }
  const head = await headAt(provider, 'latest', market)
  const { logic, auth } = await contracts(provider, group, from, head.number)
  if (previous) check(previous.logic === logic && previous.auth === auth, changed)
  const base = { from, to: group.hub, value: '0x0', data: group.data }
  const [gas, price, funds] = await Promise.all([
    request(provider, 'eth_estimateGas', [base], simulation),
    request(provider, 'eth_gasPrice'),
    request(provider, 'eth_getBalance', [from, 'pending']),
  ])
  const estimate = quantity(gas)
  const gasLimit = (estimate * 120n + 99n) / 100n
  const gasPrice = quantity(price)
  const fee = gasLimit * gasPrice
  check(estimate >= 21000n && gasLimit <= quantity(head.gasLimit) && gasPrice > 0n, simulation)
  if (previous) check(gasLimit <= previous.gasLimit && gasPrice <= previous.gasPrice, changed)
  check(quantity(funds) >= fee, '签名钱包的 ' + nativeSymbol(market) + ' 不足以支付网络费，请检查余额。')
  const transaction = { ...base, gas: hex(gasLimit), gasPrice: hex(gasPrice) }
  const result = await request(provider, 'eth_call', [{ ...transaction }, head.number], simulation)
  check(result === '0x', simulation)
  check((await headAt(provider, head.number, market)).hash === head.hash, changed)
  check((await account(provider, market, false)) === from, changed)
  return {
    provider,
    group,
    from,
    logic,
    auth,
    gasLimit,
    estimate,
    gasPrice,
    fee,
    transaction,
    height: head.number,
  }
}

function matchesTransactionChain(tx, chainId) {
  const hasChainId = Object.hasOwn(tx, 'chainId')
  if (hasChainId && quantity(tx.chainId) !== chainId) return false
  if (!Object.hasOwn(tx, 'type')) return hasChainId && !Object.hasOwn(tx, 'v')
  const type = quantity(tx.type)
  if (type !== 0n) return hasChainId && type <= 4n && (!Object.hasOwn(tx, 'v') || quantity(tx.v) <= 1n)
  const v = quantity(tx.v)
  return v === chainId * 2n + 35n || v === chainId * 2n + 36n
}

export async function verifySweep(provider, record) {
  const hash = asHash(record.hash)
  const group = sweepGroup(record.entries)
  const { market } = group
  const chainId = BigInt(market.chainId)
  check(!Object.hasOwn(record, 'marketId') || record.marketId === market.id)
  check(!Object.hasOwn(record, 'selfHub') || record.selfHub === group.hub)
  await chain(provider, market)
  const receipt = await request(provider, 'eth_getTransactionReceipt', [hash])
  if (receipt === null) return 'pending'
  const issue = '交易信息与本次归集不符，请核对交易哈希与钱包记录。'
  check(
    receipt &&
      asHash(receipt.transactionHash) === hash &&
      (receipt.chainId == null || quantity(receipt.chainId) === chainId) &&
      address(receipt.to) === group.hub &&
      address(receipt.from) === record.from &&
      quantity(receipt.blockNumber) > 0n,
    issue,
  )
  const final = await finalizedHead(provider, market)
  if (quantity(receipt.blockNumber) > quantity(final.number)) return 'pending'
  const [block, tx] = await Promise.all([
    headAt(provider, receipt.blockNumber, market),
    request(provider, 'eth_getTransactionByHash', [hash]),
  ])
  check(
    block.hash === asHash(receipt.blockHash) &&
      (block.number === final.number ? block.hash === final.hash : block.hash !== final.hash) &&
      (market.chainId === 56 || quantity(block.timestamp) <= quantity(final.timestamp)) &&
      tx &&
      asHash(tx.hash) === hash &&
      address(tx.to) === group.hub &&
      address(tx.from) === record.from &&
      matchesTransactionChain(tx, chainId) &&
      (receipt.type == null || quantity(receipt.type) === quantity(tx.type)) &&
      quantity(tx.value) === 0n &&
      tx.input?.toLowerCase() === group.data &&
      asHash(tx.blockHash) === block.hash &&
      tx.blockNumber === block.number,
    issue,
  )
  await chain(provider, market)
  return settlement(receipt, group)
}
