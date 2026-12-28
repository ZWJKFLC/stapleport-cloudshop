import assert from 'node:assert/strict'
import { keccak256, parseTransaction } from 'viem'
import { DAY, id } from '../src/basic.js'
import { HUB, USDT } from '../src/payment/market.js'
import { directRpc } from '../src/payment/transport.js'
import { field, hex, price, word } from './merchant-tx-fixture.js'

const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const lean = '0x4bf753ba1e2b7d53317c850c30ecfa0a61ff19f4ded1f7c838a05dd9efbd3092'
const encode = (...args) => '0x' + args.map(field).join('')
const amount = 10n ** 18n
const account = (path) => '0x' + path.slice(-40)
const url = (signing) => signing ? 'https://signer.example.org/' : 'https://shop.example.org/'
export const randomAddress = () => '0x' + id() + id().slice(0, 8)

export function chain(from, treasury) {
  const hub = randomAddress()
  const token = randomAddress()
  const logic = randomAddress()
  const epoch = (Math.ceil(Date.now() / DAY) + 0.5) * DAY / 1000
  const funded = new Map()
  let height = 10000
  let broadcasts = 0
  let polls = 0
  let tx, receipt, mined, channel
  function block(tag) {
    const n = tag === 'latest' ? height : tag === 'finalized' ? height - 2 : Number(tag)
    return {
      number: hex(n), timestamp: hex(epoch + n), hash: word(n),
      gasLimit: hex(30000000), baseFeePerGas: hex(price), transactions: n === mined ? [tx.hash] : [],
    }
  }
  function totals(path, tag) {
    const wallet = account(path)
    const at = Number(block(tag).number)
    const received = funded.get(wallet) <= at ? amount : 0n
    const swept = channel === path && mined <= at ? amount : 0n
    return encode(32, 1, 32, 64, received, 1, path, token, wallet, received - swept, swept, received)
  }
  function validate({ to, data }) {
    assert.equal(to, hub)
    const path = '0x' + data.slice(-64)
    assert.ok(funded.has(account(path)))
    assert.ok(data === '0xd8af2e8f' + encode(treasury, token, 192, 0, 0, 0, 1, path).slice(2))
    return path
  }
  function view({ to, data }, tag) {
    assert.ok([hub, token].includes(to))
    const path = '0x' + data.slice(-64)
    if (data === '0xe51a9fea') return word(1)
    if (data === '0x313ce567') return word(18)
    if (data === '0x4b1dcfeb' + field(treasury)) return encode(0, 0, 0, 0, from)
    if (data === '0x9ccfa66f' + 'd8af2e8f'.padEnd(64, '0')) return word(logic)
    if (data === '0xe79bd9dd' + field(treasury) + field(path)) return word(account(path))
    if (data === '0x25b9516b' + encode(treasury, 64, 1, 32, token, 64, 1, path).slice(2)) return totals(path, tag)
    if (data.startsWith('0x70a08231') && funded.has(account(path))) return word(amount)
    validate({ to, data })
    return '0x'
  }
  function mine() {
    assert.ok(tx && !mined)
    mined = height + 1
    const at = { blockHash: word(mined), blockNumber: hex(mined), transactionIndex: '0x0' }
    Object.assign(tx, at)
    const log = (index, address, topics, data) => ({
      ...at, transactionHash: tx.hash, logIndex: hex(index), address, topics, data,
    })
    receipt = {
      ...at, from, to: hub, transactionHash: tx.hash, status: '0x1', gasUsed: hex(200000),
      effectiveGasPrice: hex(price),
      logs: [
        log(0, token, [transfer, word(account(channel)), word(hub)], word(amount)),
        log(1, token, [transfer, word(hub), word(treasury)], word(amount)),
        log(2, hub, [lean, word(treasury), word(token)], encode(amount, amount, 0, 128, 1, channel)),
      ],
    }
  }
  const calls = {
    eth_chainId: () => '0x38',
    eth_getBlockByNumber: block,
    eth_getCode: (address) => [hub, token, logic].includes(address) ? '0x610001' : '0x',
    eth_call: view,
    eth_getTransactionCount: () => '0x3',
    eth_getBalance: () => hex(amount),
    eth_gasPrice: () => hex(price),
    eth_estimateGas(input) {
      assert.equal(input.from, from)
      validate(input)
      return hex(200001)
    },
    eth_getTransactionReceipt(hash) {
      polls++
      assert.equal(hash, tx.hash)
      return receipt ?? null
    },
    eth_getTransactionByHash(hash) {
      assert.equal(hash, tx.hash)
      return tx
    },
  }
  async function rpc(request, signing, beforeSend) {
    assert.ok(request.url === url(signing) && request.method === 'POST')
    const batch = await request.json()
    const results = []
    for (const { id, method, params } of batch) {
      let result
      if (method === 'eth_sendRawTransaction') {
        broadcasts++
        assert.ok(signing && batch.length === 1 && broadcasts === 1)
        const parsed = parseTransaction(params[0])
        channel = validate(parsed)
        assert.equal(parsed.chainId, 56)
        const hash = keccak256(params[0])
        await beforeSend(hash)
        const { nonce, gas, gasPrice, v, r, s, data } = parsed
        tx = {
          from, to: hub, hash, nonce: hex(nonce), gas: hex(gas), gasPrice: hex(gasPrice),
          v: hex(v), r, s, value: '0x0', input: data,
        }
        result = hash
      } else {
        if (!signing) assert.ok(['eth_chainId', 'eth_getCode', 'eth_getBlockByNumber', 'eth_call'].includes(method))
        assert.ok(Object.hasOwn(calls, method))
        result = calls[method](...params)
      }
      results.push({ jsonrpc: '2.0', id, result })
    }
    return Response.json(results)
  }
  return {
    rpc, mine, marketId: '56/' + token, sweepUrl: url(true),
    fund(wallet) { funded.set(wallet, height + 1) },
    advance(seconds) { height += seconds },
    hash: () => tx?.hash,
    counts: () => ({ broadcasts, polls }),
    source(script, signing) {
      assert.ok(script.includes(HUB) && script.includes(USDT) && script.includes(directRpc(56)))
      return 'const fixtureNow = () => ' + (epoch + height) * 1000 + ';\n' +
        script.replaceAll(HUB, hub).replaceAll(USDT, token).replaceAll(directRpc(56), url(signing))
    },
  }
}
