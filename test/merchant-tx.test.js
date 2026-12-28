import assert from 'node:assert/strict'
import test from 'node:test'
import { serializeTransaction, size } from 'viem'
import { BSC_USDT, marketCatalog } from '../public/admin/sweep-markets.js'
import { HUB } from '../src/payment/evm.js'
import { gasAddress, prepareSweep, receiptSweep } from '../src/merchant/tx.js'
import {
  addr, fee, field, fixture, gas, header, hex, l1, logic, operator, oracle, price, time, treasury, word,
} from './merchant-tx-fixture.js'

const base = marketCatalog.find((market) => market.chainId === 8453)

const fails = (input, code) => assert.rejects(prepareSweep(input), { code, message: code })

test('private key failures are sanitized and no key is needed to reconcile a stored hash', async () => {
  const { input, from, batches } = fixture()
  assert.equal(gasAddress(input.privateKey), from)
  for (const key of [null, '', 'sensitive input', word(0), '0x' + 'f'.repeat(64)]) {
    assert.throws(() => gasAddress(key), { code: 'gas_key', message: 'gas_key' })
    await fails({ ...input, privateKey: key }, 'gas_key')
  }
  assert.equal(batches.length, 0)
  const preview = await prepareSweep(input)
  const { now, rpc, treasury, rows } = input
  const record = { now, rpc, treasury, rows, ...preview, hash: word(700) }
  assert.deepEqual(await receiptSweep(record), { state: 'pending' })
  for (const field of ['hash', 'nonce', 'from', 'gas', 'feeWei', 'gasPriceWei', 'extraWei'])
    await assert.rejects(receiptSweep({ ...record, [field]: undefined }), { code: 'invalid_record' })
  await assert.rejects(receiptSweep({ ...record, feeWei: String(fee + 1n) }), { code: 'invalid_record' })
})

test('seven markets and legacy BSC only simulate fixed zero-advance calls for either local mode', async () => {
  for (const selection of [undefined, ...marketCatalog]) {
    for (const mode of ['direct', 'delegated']) {
      const { input, market, from, batches, data, query } = fixture(selection, 2, mode)
      const preview = await prepareSweep(input)
      const extra = market.chainId === 8453 ? 619n : 0n
      assert.deepEqual(preview, {
        from, nonce: '3', gas: String(gas), gasPriceWei: String(price),
        feeWei: String(fee + extra), extraWei: String(extra),
      })
      assert(!JSON.stringify(batches).includes(input.privateKey))
      const calls = batches.flat()
      const estimates = calls.filter(([method]) => method === 'eth_estimateGas')
      const tx = { from, to: HUB, data, value: '0x0', gasPrice: hex(price) }
      assert.deepEqual(estimates, [['eth_estimateGas', [tx, hex(70)]]])
      const reads = calls.filter(([method]) => method === 'eth_call').map(([, params]) => params)
      assert.deepEqual(reads.filter(([arg]) => arg.data === data), [[{ ...tx, gas: hex(gas) }, hex(70)]])
      assert.deepEqual(reads.filter(([arg]) => arg.data === query).map(([, tag]) => tag),
        [hex(60), hex(70), 'latest'])
      assert(!calls.some(([method]) => method.startsWith('eth_send')))
      const baseReads = reads.filter(([arg]) => arg.to === oracle)
      if (market.chainId === 8453) {
        const bytes = size(serializeTransaction({
          type: 'legacy', chainId: 8453, to: HUB, gas, gasPrice: price, nonce: 3, value: 0n, data,
        }))
        assert.deepEqual(baseReads, [
          [{ to: oracle, data: l1 + field(bytes) }, hex(70)],
          [{ to: oracle, data: operator + field(gas) }, hex(70)],
        ])
      } else assert.equal(baseReads.length, 0)
    }
  }
})

test('largest batch checks every original height and wallet within a bounded number of requests', async () => {
  const { input, batches } = fixture(base, 10)
  await prepareSweep(input)
  assert(batches.every((calls) => calls.length <= 10))
  assert(batches.length < 18)
  const calls = batches.flat()
  for (const row of input.rows) {
    assert(calls.some(([method, [tag]]) => method === 'eth_getBlockByNumber' && tag === hex(row.block)))
    assert(calls.some(([method, [arg, tag]]) => method === 'eth_call' && tag === hex(60) &&
      arg.to === base.token && arg.data === '0x70a08231' + field(row.address)))
  }
})

test('rejects untrusted destinations, malformed local orders and mixed groups before RPC', async () => {
  const { input, from, batches } = fixture(base, 2)
  const [first, second] = input.rows
  for (const changes of [
    { paymentMode: 'hosted' }, { paymentMode: 'delegated' }, { channel: 'bad' },
    { path: word(1) }, { market: BSC_USDT }, { market: { ...base, decimals: 18 } },
    { market: { ...base, token: BSC_USDT.token } }, { token: BSC_USDT.token },
    { market: null }, { treasury: addr(111) }, { address: second.address }, { balance: '0.11' },
    { id: second.id }, { blockHash: word(0) }, { block: '20' }, { createdAt: 0 },
  ]) await fails({ ...input, rows: [{ ...first, ...changes }, second] }, 'invalid_rows')
  await fails({ ...input, rows: input.rows.map((row) => ({ ...row, paymentMode: 'hosted' })) }, 'invalid_rows')
  await fails({ ...input, treasury: addr(123) }, 'invalid_treasury')
  await fails({ ...input, treasury: from, rows: input.rows.map((row) => ({ ...row, treasury: from })) }, 'gas_wallet')
  for (const invalid of ['0', '-1', '01', '1e2', 1, '', null, String(1n << 256n)]) {
    await fails({ ...input, maxGasPriceWei: invalid }, 'invalid_limits')
    await fails({ ...input, maxFeeWei: invalid }, 'invalid_limits')
  }
  await fails({ ...input, sign: 'true' }, 'invalid_limits')
  assert.equal(batches.length, 0)
})

test('a queue cannot select another Hub or override the contract used for simulation and receipts', async () => {
  const { input, batches, mock, from, data } = fixture(BSC_USDT, 2, 'delegated')
  const { rows, rpc, now, treasury } = input
  const other = addr(999)
  for (const selfHub of [undefined, null, other, treasury, from, rows[0].address, BSC_USDT.token]) {
    await fails({ ...input, rows: rows.map((row) => ({ ...row, selfHub })) }, 'invalid_rows')
  }
  await fails({ ...input, rows: [{ ...rows[0], selfHub: other }, rows[1]] }, 'invalid_rows')
  await fails({ ...input, rows: rows.map((row) => ({ ...row, hub: other })) }, 'invalid_rows')
  assert.equal(batches.length, 0)
  const preview = await prepareSweep({ ...input, hub: other, selfHub: other, to: other, data: '0xabcd' })
  const calls = batches.flat()
  assert(calls.some(([method, [arg]]) => method === 'eth_estimateGas' && arg.to === HUB && arg.data === data))
  assert(!JSON.stringify(calls).includes(other))
  const record = { rows, rpc, now, treasury, ...preview, hash: word(700) }
  mock.eth_getTransactionReceipt = () => ({
    from, to: other, transactionHash: record.hash, blockNumber: hex(65),
  })
  assert.deepEqual(await receiptSweep({ ...record, hub: other }), { state: 'review' })
  await assert.rejects(receiptSweep({ ...record, rows: rows.map((row) => ({ ...row, selfHub: other })) }),
    { code: 'invalid_rows' })
})

test('a stale head, changed finalized proof or reorg during simulation prevents signing', async () => {
  const { input, mock, blocks } = fixture(BSC_USDT)
  const row = input.rows[0]
  await fails({ ...input, rows: [{ ...row, block: 61 }] }, 'chain_stale')
  await fails({ ...input, rows: [{ ...row, blockHash: word(999) }] }, 'chain_changed')
  await fails({ ...input, rows: [{ ...row, createdAt: time }] }, 'chain_changed')
  await fails({ ...input, now: () => time + 51000 }, 'chain_stale')
  blocks[hex(60)] = { ...header(60), hash: word(400) }
  await fails(input, 'chain_changed')
  blocks[hex(60)] = header(60)
  blocks[hex(70)] = { ...header(70), hash: word(401) }
  await fails(input, 'chain_changed')
  blocks[hex(70)] = header(70)
  let queries = 0
  mock.eth_chainId = () => ++queries === 1 ? hex(56) : hex(1)
  await fails(input, 'chain_changed')
  const eth = fixture(marketCatalog.find((market) => market.chainId === 1))
  eth.blocks.finalized.timestamp = hex(time / 1000 - 1801)
  await fails(eth.input, 'chain_stale')
})

test('rejects absent code, wrong version, missing permission and mismatched token, wallet or totals', async () => {
  const { input, mock, views, query } = fixture(base)
  const [row] = input.rows
  const original = mock.eth_call
  for (const [selector, response, reason] of [
    ['0xe51a9fea', word(0), 'contract'],
    ['0x313ce567', word(18), 'contract'],
    ['0x9ccfa66f', word(0), 'contract'],
    ['0x4b1dcfeb', '0x' + field(0).repeat(4) + field(treasury), 'permission'],
    ['0x4b1dcfeb', '0x', 'contract'],
    [query, '0x', 'balance_changed'],
  ]) {
    for (const tag of [hex(60), hex(70)]) {
      mock.eth_call = (arg, block) => block === tag && arg.data.startsWith(selector) ? response : original(arg)
      await fails(input, reason)
    }
  }
  mock.eth_call = original
  for (const [data, value] of [
    ['0xe79bd9dd' + field(treasury) + row.path.slice(2), word(888)],
    ['0x70a08231' + field(row.address), word(0)],
  ]) {
    const expected = views.get(data)
    views.set(data, value)
    await fails(input, 'balance_changed')
    views.set(data, expected)
  }
  for (const target of [HUB, base.token, logic]) {
    mock.eth_getCode = (address) => address === target ? '0x' : '0x1234'
    await fails(input, 'contract')
  }
})

test('fee caps include both Base extras and tolerate valid zero operator fees', async () => {
  const { input, mock } = fixture(base)
  await fails({ ...input, maxFeeWei: String(fee + 618n) }, 'fee_cap')
  await fails({ ...input, maxGasPriceWei: String(price - 1n) }, 'gas_price')
  mock.eth_getBalance = () => hex(fee + 618n)
  await fails(input, 'insufficient_gas')
  const view = mock.eth_call
  mock.eth_call = (arg) => arg.data.startsWith(operator) ? word(0) : view(arg)
  assert.equal((await prepareSweep(input)).extraWei, '457')
  for (const invalid of ['0x', '0x1', word(0)]) {
    mock.eth_call = (arg) => arg.data.startsWith(l1) ? invalid : view(arg)
    await fails(input, 'base_fee')
  }
})

test('a competing sweep or revoked permission following simulation stops the final wallet check', async () => {
  const { input, query, mock } = fixture(BSC_USDT)
  const view = mock.eth_call
  for (const [data, changed, code] of [
    [query, '0x', 'balance_changed'],
    ['0x4b1dcfeb' + field(treasury), '0x' + field(0).repeat(4) + field(treasury), 'permission'],
  ]) {
    mock.eth_call = (arg, tag) => tag === 'latest' && arg.data === data ? changed : view(arg)
    await fails(input, code)
  }
})

test('simulation and estimate failures, pending nonces and last-moment wallet changes stop the plan', async () => {
  for (const [method, answer, issue] of [
    ['eth_estimateGas', () => hex(20000), 'simulation'],
    ['eth_estimateGas', () => hex(30000000), 'simulation'],
    ['eth_estimateGas', () => { throw Error('private rpc response') }, 'simulation'],
    ['eth_getTransactionCount', (_, tag) => tag === 'pending' ? '0x4' : '0x3', 'pending_nonce'],
    ['eth_getTransactionCount', () => hex(2n ** 60n), 'pending_nonce'],
    ['eth_getBalance', () => '0x0', 'insufficient_gas'],
    ['eth_gasPrice', () => '0x0', 'gas_price'],
    ['eth_gasPrice', () => '0x01', 'rpc'],
  ]) {
    const { input, mock } = fixture()
    mock[method] = answer
    await fails(input, issue)
  }
  const { input, views, data } = fixture()
  views.set(data, word(1))
  await fails(input, 'simulation')
  for (const [method, value, reason] of [
    ['eth_getTransactionCount', '0x4', 'pending_nonce'],
    ['eth_getBalance', hex(fee - 1n), 'insufficient_gas'],
    ['eth_gasPrice', hex(price + 1n), 'gas_price'],
  ]) {
    const target = fixture()
    const original = target.mock[method]
    let reads = 0
    target.mock[method] = () => ++reads <= (method === 'eth_gasPrice' ? 1 : 2) ? original() : value
    await fails(target.input, reason)
  }
  await fails({ ...input, rpc: async () => { throw Error(input.privateKey) } }, 'rpc')
})

test('an unfinalized receipt waits and a conflicting receipt or transaction always enters review', async () => {
  const { input, mock } = fixture()
  const { now, rpc, rows, treasury } = input
  const record = { now, rpc, rows, treasury, ...await prepareSweep(input), hash: word(900) }
  const receipt = {
    transactionHash: record.hash, from: record.from, to: HUB, status: '0x1', blockNumber: hex(65),
    blockHash: word(65), transactionIndex: '0x0',
  }
  mock.eth_getTransactionReceipt = () => receipt
  assert.deepEqual(await receiptSweep(record), { state: 'pending' })
  for (const fields of [
    { transactionHash: word(800) }, { to: treasury }, { from: treasury }, { type: '0x2' },
    { chainId: '0x1' }, { blockNumber: '0x0' }, { blockNumber: hex(20) }, { blockNumber: hex(55) },
    { blockNumber: hex(55), blockHash: word(55) },
  ]) {
    mock.eth_getTransactionReceipt = () => ({ ...receipt, ...fields })
    assert.deepEqual(await receiptSweep(record), { state: 'review' })
  }
  mock.eth_getTransactionReceipt = () => { throw Error('private rpc message') }
  await assert.rejects(receiptSweep(record), { code: 'rpc', message: 'rpc' })
})
