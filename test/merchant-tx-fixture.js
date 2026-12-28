import {
  encodeAbiParameters, encodeFunctionData, parseAbi, parseUnits,
  toFunctionSelector,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { BSC_USDT } from '../public/admin/sweep-markets.js'
import { HUB, pathFor } from '../src/payment/evm.js'

const abi = parseAbi([
  'function collectLean(address,address,bytes32[],uint256,uint256,uint256)',
  'function gettokensreceiveds(address,(address,bytes32[])[]) view returns (((bytes32,address,address,uint256,uint256,uint256)[],uint256)[])',
])
const hex = (n) => '0x' + n.toString(16)
const field = (n) => BigInt(n).toString(16).padStart(64, '0')
const word = (n) => '0x' + field(n)
const addr = (n) => '0x' + field(n).slice(-40)
const treasury = addr(400)
const logic = addr(500)
const oracle = '0x42' + '0'.repeat(37) + 'f'
const l1 = toFunctionSelector('getL1FeeUpperBound(uint256)')
const operator = toFunctionSelector('getOperatorFee(uint256)')
const price = 1000000n
const gas = 240002n
const fee = gas * price
const time = 1800000000000
const header = (index) => ({
  number: hex(index), timestamp: hex(time / 1000 - 100 + index), hash: word(index),
  gasLimit: hex(30000000), baseFeePerGas: hex(price),
})

export function fixture(selection, count = 1, paymentMode = 'direct') {
  const market = selection ?? BSC_USDT
  const { token, chainId, decimals } = market
  const privateKey = generatePrivateKey()
  const from = privateKeyToAccount(privateKey).address.toLowerCase()
  const rows = Array.from({ length: count }, (_, index) => {
    const channel = (index + 1).toString(16).padStart(32, '0')
    return {
      id: 'order_' + index, channel, path: pathFor(channel), paymentMode,
      ...(selection && { market }), treasury, address: addr(index + 1),
      createdAt: time - 100000, block: 20 + index, blockHash: word(20 + index),
      received: '0.3', swept: '0.2', balance: '0.1',
    }
  })
  const paths = rows.map((row) => row.path)
  const data = encodeFunctionData({ abi, functionName: 'collectLean', args: [treasury, token, paths, 0n, 0n, 0n] })
  const query = encodeFunctionData({ abi, functionName: 'gettokensreceiveds', args: [treasury, [[token, paths]]] })
  const channels = rows.map((row) => [
    row.path, token, row.address,
    ...[row.balance, row.swept, row.received].map((value) => parseUnits(value, decimals)),
  ])
  const total = channels.reduce((amount, row) => amount + row[5], 0n)
  const totals = encodeAbiParameters(abi[1].outputs, [[[channels, total]]])
  const views = new Map([
    ['0xe51a9fea', word(1)],
    ['0x313ce567', word(decimals)],
    ['0x9ccfa66f' + data.slice(2, 10).padEnd(64, '0'), word(logic)],
    ['0x4b1dcfeb' + field(treasury), '0x' + field(0).repeat(4) + field(from)],
    [query, totals],
    ...rows.map((row) => ['0xe79bd9dd' + field(treasury) + row.path.slice(2), word(row.address)]),
    ...rows.map((row) => ['0x70a08231' + field(row.address), word(parseUnits(row.balance, decimals))]),
    [data, '0x'],
  ])
  const batches = []
  const blocks = { finalized: header(60), latest: header(70) }
  const mock = {
    eth_chainId: () => hex(chainId),
    eth_getBlockByNumber: (tag) => blocks[tag] ?? header(Number(tag)),
    eth_getCode: (address) => [token, HUB, logic].includes(address) ? '0x610001' : '0x',
    eth_getBalance: () => hex(10n ** 18n),
    eth_getTransactionCount: () => '0x3',
    eth_gasPrice: () => hex(price),
    eth_estimateGas: () => hex(200001),
    eth_call: ({ data, to }) => {
      if (to === oracle && data.startsWith(l1)) return word(457)
      if (to === oracle && data.startsWith(operator)) return word(162)
      return views.get(data)
    },
    eth_getTransactionReceipt: () => null,
    eth_getTransactionByHash: () => null,
  }
  const rpc = async (calls) => {
    batches.push(calls)
    return calls.map(([method, params]) => mock[method](...params))
  }
  const input = {
    rpc, rows, privateKey, treasury, now: () => time, sign: false,
    maxGasPriceWei: String(price), maxFeeWei: String(fee + (chainId === 8453 ? 619n : 0n)),
  }
  return { input, batches, mock, views, blocks, from, data, query, market }
}

export { addr, fee, field, gas, header, hex, l1, logic, operator, oracle, price, time, treasury, word }
