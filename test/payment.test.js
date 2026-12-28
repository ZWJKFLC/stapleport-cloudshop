import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPayment, issuePayment, payoutAddress, validateRpcUrl } from '../src/payment/index.js'

const orders = 'https://api.stapleport.com/v1/orders'
const rpc = 'https://bsc-dataseed.bnbchain.org/'
const usdt = '0x55d398326f99059ff775485246999027b3197955'
const hub = '0x16c171e909c29d86267150f004bdd26a6b0d2743'
const treasury = '0x' + '1'.repeat(40)
const address = '0x' + '3'.repeat(40)
const other = '0x' + '4'.repeat(40)
const channel = '0123456789abcdef0123456789abcdef'
const path = '0x9a57067ee21cfc99ac55dbc3bc5e6f9461dbd7ffc60b79a12f3e93c9c987f0cf'
const collectId = 'TKWAC9ZJYP'
const tx = '0x' + 'a'.repeat(64)
const headHash = '0x' + 'b'.repeat(64)
const blockHash = '0x' + 'c'.repeat(64)
const createdAt = 1798358400123
const expiresAt = createdAt + 1800000
const amount = '5.250001'
const due = '5250001000000000000'
const net = '5241001000000000000'
const create = { treasury, channel, amount, createdAt }
const issued = { address, collectId, expiresAt }
const saved = { ...create, ...issued }
const token = { address: usdt, decimals: 18, is_native: false, symbol: 'USDT' }
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const lean = '0x4bf753ba1e2b7d53317c850c30ecfa0a61ff19f4ded1f7c838a05dd9efbd3092'
const word = (x) => BigInt(x).toString(16).padStart(64, '0')
const topic = (value) => '0x' + word(value)
const encode = (...values) => '0x' + values.map(word).join('')
const timestamp = (ms) => '0x' + Math.floor(ms / 1000).toString(16)
const rounded = (ms) => Math.floor(ms / 1000) * 1000
const head = (f) => ({ block: 98, blockHash: headHash, time: rounded(f.headTime ?? f.now) })
const collected = (f) => ({ state: 'collected', received: due, swept: due, ...head(f) })
const localSaved = { ...saved, collectId: 'local_' + channel, mode: 'direct' }

function receipt({ paths = [path], inbound = due, total = due, payout = net } = {}) {
  const log = (address, topics, data) => ({
    address,
    topics,
    data,
    transactionHash: tx,
    blockHash,
    removed: false,
  })
  return {
    status: '0x1',
    to: hub,
    transactionHash: tx,
    blockHash,
    blockNumber: '0x61',
    logs: [
      log(usdt, [transfer, topic(address), topic(hub)], encode(inbound)),
      log(usdt, [transfer, topic(hub), topic(treasury)], encode(payout)),
      log(
        hub,
        [lean, topic(treasury), topic(usdt)],
        encode(total, payout, 1234, 128, paths.length, ...paths),
      ),
    ],
  }
}

function fixture(price = amount, expected = due, payout = net) {
  const f = {
    calls: [],
    now: createdAt + 20000,
    order: {
      kind: 'order',
      id: collectId,
      chain_id: 56,
      channel,
      path,
      treasury,
      token,
      wallet_address: address,
      created_at: { ms: createdAt },
      expires_at: { ms: expiresAt },
      expect_amount: expected,
      received_base: '0',
      status: 'pending',
      executed: null,
      actual_amount: null,
      live_received: '0',
    },
    received: 0n,
    swept: 0n,
    receipt: receipt({ inbound: expected, total: expected, payout }),
    at: createdAt + 9000,
    requests: [],
    settle() {
      Object.assign(f.order, { status: 'executed', actual_amount: expected, live_received: expected, executed: { tx } })
      f.received = f.swept = BigInt(expected)
      return f
    },
  }
  const snapshots = (received, swept) =>
    encode(32, 1, 32, 64, received, 1, path, usdt, address, received - swept, swept, received)
  function serve(method, params) {
    const tag = '0x' + (f.height ?? 98).toString(16)
    switch (method) {
      case 'eth_chainId':
        return '0x38'
      case 'eth_getTransactionReceipt':
        assert.deepEqual(params, [tx])
        return f.receipt
      case 'eth_getBlockByNumber': {
        assert.equal(params[1], false)
        if (f.history && params[0] !== 'finalized' && params[0] !== tag) {
          const height = Number(params[0])
          return { number: params[0], hash: topic(height), timestamp: timestamp(f.history(height).time) }
        }
        if (params[0] === '0x61') return { number: '0x61', hash: blockHash, timestamp: timestamp(f.at) }
        assert.ok(params[0] === 'finalized' || params[0] === tag)
        return { number: tag, hash: headHash, timestamp: timestamp(f.headTime ?? f.now) }
      }
      case 'eth_getCode':
        assert.ok([hub, usdt].includes(params[0]))
        assert.equal(params[1], tag)
        return '0x60cafe'
      case 'eth_call': {
        const [{ to, data }, block] = params
        assert.ok(f.history || ['0x61', tag].includes(block))
        if (to === usdt && data === '0x313ce567') return encode(18)
        assert.equal(to, hub)
        if (data === '0xe51a9fea') return encode(1)
        if (data === '0xe79bd9dd' + word(treasury) + word(path)) return encode(address)
        assert.equal(data, '0x25b9516b' + encode(treasury, 64, 1, 32, usdt, 64, 1, path).slice(2))
        if (f.history && block !== tag) {
          const { received, swept } = f.history(Number(block))
          return snapshots(received, swept)
        }
        if (block === '0x61' && f.prior !== undefined) return snapshots(f.prior, f.prior)
        return snapshots(f.received, f.swept)
      }
      default:
        assert.fail('unexpected RPC method')
    }
  }
  f.options = {
    now: () => f.now,
    async fetch(url, init) {
      f.calls.push(url)
      assert.equal(init.redirect, 'manual')
      assert.equal(init.credentials, 'omit')
      assert.equal(new Headers(init.headers).get('authorization'), null)
      assert.equal(new Headers(init.headers).get('cookie'), null)
      if (url === orders) {
        assert.equal(init.method, 'POST')
        assert.deepEqual(JSON.parse(init.body), {
          chain_id: 56,
          kind: 'order',
          treasury,
          token: usdt,
          channel,
          expect_amount: price,
        })
        return Response.json({ success: true, order: f.order }, { status: f.reused ? 200 : 201 })
      }
      if (url === orders + '/' + collectId + '?chain_id=56&fresh=1') {
        assert.equal(init.method, 'GET')
        return Response.json({ success: true, order: f.order })
      }
      assert.equal(url, f.endpoint ?? rpc)
      assert.equal(init.method, 'POST')
      const body = JSON.parse(init.body)
      const envelope = url.endsWith('/api/rpc')
      if (envelope) {
        assert.equal(body.chainId, 56)
        assert.equal(body.request.id, 0)
      }
      const batch = envelope ? [body.request] : body
      f.requests.push(batch)
      const response = batch
        .map(({ method, id, params, jsonrpc }) => {
          assert.equal(jsonrpc, '2.0')
          const value = serve(method, params)
          return { id, jsonrpc, result: f.rewrite ? f.rewrite(method, params, value) : value }
        })
        .reverse()
      const data = envelope ? { success: true, result: response[0].result } : response
      return Response.json(f.batch ? f.batch(data) : data)
    },
  }
  return f
}

test('payout addresses preserve EIP-55 integrity and reject invalid destinations', () => {
  const correct = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
  assert.equal(payoutAddress(' ' + correct + ' '), correct.toLowerCase())
  assert.equal(payoutAddress('0x' + 'A'.repeat(40)), '0x' + 'a'.repeat(40))
  for (const invalid of [
    null,
    '0x0',
    '0x' + '0'.repeat(40),
    correct.replace('aA', 'AA'),
    usdt,
    hub,
    tx,
    {},
  ]) {
    assert.throws(() => payoutAddress(invalid), { code: 'invalid_address' })
  }
})

test('anonymous issue validates the exact Collect order, replays the channel and verifies the finalized zero baseline', async () => {
  const f = fixture()
  delete f.order.live_received
  assert.deepEqual(await issuePayment(create, f.options), issued)
  f.reused = true
  assert.deepEqual(await issuePayment(create, f.options), issued)
  assert.deepEqual(f.calls, [orders, rpc, rpc, rpc, orders, rpc, rpc, rpc])
  f.received = 1n
  await assert.rejects(issuePayment(create, f.options), { code: 'channel_conflict' })
})

test('reject input before network and never forward endpoint or service credentials', async () => {
  const f = fixture()
  for (const value of ['0.099999', '01', '.5', '1e5', '5.1234567', 7, '5.', '-1', '9'.repeat(60)]) {
    await assert.rejects(issuePayment({ ...create, amount: value }, f.options), { code: 'invalid_payment' })
  }
  await assert.rejects(issuePayment({ ...create, channel: channel.toUpperCase() }, f.options))
  await assert.rejects(checkPayment({ ...saved, collectId: '../trick/x' }, f.options))
  await assert.rejects(issuePayment(create, { testHub: other }), { code: 'invalid_options' })
  assert.deepEqual(f.calls, [])
  assert.deepEqual(
    await issuePayment(create, { ...f.options, rpcUrl: 'https://example.invalid/', serviceToken: 'ignore' }),
    issued,
  )
})

test('API order and immutable local payment data must agree, even if a matching transaction is supplied', async () => {
  for (const patch of [
    { kind: 'channel' },
    { id: 'OTHER_ID' },
    { chain_id: 1 },
    { channel: 'a'.repeat(32) },
    { treasury: other },
    { path: tx },
    { wallet_address: other },
    { token: { ...token, address: other } },
    { token: { ...token, is_native: true } },
    { token: { ...token, decimals: 6 } },
    { token: { ...token, symbol: 'USDC' } },
    { expires_at: { ms: expiresAt - 1 } },
    { created_at: { ms: createdAt - 20000 } },
    { expect_amount: '1' },
    { received_base: '1' },
    { status: 'paid' },
  ]) {
    const f = fixture().settle()
    Object.assign(f.order, patch)
    assert.equal((await checkPayment(saved, f.options)).state, 'review', JSON.stringify(patch))
    assert.equal(f.calls.length, 1)
  }
})

test('one unit short stays partial, finalized exact amount is funded even with no sweep', async () => {
  const f = fixture()
  assert.deepEqual(await checkPayment(saved, f.options), {
    state: 'pending',
    received: '0',
    swept: '0',
    ...head(f),
  })
  f.order.live_received = String(BigInt(due) - 1n)
  assert.equal((await checkPayment(saved, f.options)).state, 'confirming')
  f.received = BigInt(due) - 1n
  assert.equal((await checkPayment(saved, f.options)).state, 'partial')
  f.order.live_received = due
  f.order.status = 'funded'
  assert.equal((await checkPayment(saved, f.options)).state, 'confirming')
  f.received++
  assert.deepEqual(await checkPayment(saved, f.options), {
    state: 'funded',
    received: due,
    swept: '0',
    ...head(f),
  })
  f.swept = 1n
  assert.deepEqual(await checkPayment(saved, f.options), {
    state: 'funded',
    received: due,
    swept: '1',
    ...head(f),
  })
  f.order.live_received = String(BigInt(due) + 1n)
  assert.equal((await checkPayment(saved, f.options)).reason, 'overpaid')
  f.received++
  f.order.live_received = due
  assert.equal((await checkPayment(saved, f.options)).reason, 'overpaid')
  assert.ok(!f.requests.flat().some((r) => r.method === 'eth_getTransactionReceipt'))
})

test('cannot reopen a payment if the API reports conflicting positive evidence', async () => {
  for (const update of [{ live_balance: '100' }, { arrived: true }, { funded_at: { ms: createdAt } }]) {
    const f = fixture()
    Object.assign(f.order, update)
    await assert.rejects(issuePayment(create, f.options), { code: 'channel_conflict' })
    assert.equal((await checkPayment(saved, f.options)).state, 'review')
    assert.equal(f.requests.length, 0)
  }
})

test('the first poll may already be collected, and exact merchant net requires a single sweep', async () => {
  const f = fixture().settle()
  assert.deepEqual(await checkPayment(saved, f.options), { ...collected(f), tx, net })
  f.receipt = receipt({ paths: [path, headHash], total: BigInt(due) * 2n, payout: BigInt(net) * 2n })
  assert.deepEqual(await checkPayment(saved, f.options), { ...collected(f), tx })
  const last = BigInt(due) - 1n
  f.receipt = receipt({ total: last, inbound: last })
  assert.deepEqual(await checkPayment(saved, f.options), { ...collected(f), tx })
  f.prior = last
  assert.deepEqual(await checkPayment(saved, f.options), collected(f))
})

test('incorrect receipt cannot supply a tx or net and never overrides cumulative chain state', async () => {
  for (const mutate of [
    (r) => {
      r.to = other
    },
    (r) => {
      r.status = '0x0'
    },
    (r) => {
      r.blockHash = headHash
    },
    (r) => {
      r.transactionHash = headHash
    },
    (r) => {
      r.logs[0].removed = true
    },
    (r) => {
      r.logs[0].address = other
    },
    (r) => {
      r.logs[0].topics[1] = topic(other)
    },
    (r) => {
      r.logs[1].topics[2] = topic(other)
    },
    (r) => {
      r.logs[1].data = topic(1)
    },
    (r) => {
      r.logs[2].address = other
    },
    (r) => {
      r.logs[2].data = r.logs[2].data.replace(word(path), word(tx))
    },
    (r) => {
      r.logs[2].topics[2] = topic(other)
    },
    (r) => {
      r.logs.pop()
    },
  ]) {
    const f = fixture().settle()
    mutate(f.receipt)
    assert.deepEqual(await checkPayment(saved, f.options), collected(f), mutate.toString())
  }
  const f = fixture().settle()
  f.receipt.blockNumber = '0x63'
  assert.deepEqual(await checkPayment(saved, f.options), collected(f))
  f.receipt = null
  assert.deepEqual(await checkPayment(saved, f.options), collected(f))
  f.order.executed.tx = 'invalid'
  assert.deepEqual(await checkPayment(saved, f.options), collected(f))
  f.order.executed = null
  assert.deepEqual(await checkPayment(saved, f.options), collected(f))
})

test('expired requires independent zero evidence at or past expiry, late and partial payments go to review', async () => {
  const f = fixture()
  f.order.status = 'expired'
  delete f.order.live_received
  f.now = expiresAt + 3000
  f.headTime = expiresAt - 5000
  assert.equal((await checkPayment(saved, f.options)).state, 'confirming')
  f.headTime = f.now
  assert.deepEqual(await checkPayment(saved, f.options), {
    state: 'expired',
    received: '0',
    swept: '0',
    ...head(f),
  })
  f.received = 1n
  assert.equal((await checkPayment(saved, f.options)).state, 'review')
  f.settle()
  assert.deepEqual(await checkPayment(saved, f.options), {
    state: 'collected',
    received: due,
    swept: due,
    tx,
    net,
    block: 97,
    blockHash,
    time: rounded(f.at),
  })
  f.prior = 0n
  assert.equal((await checkPayment(saved, f.options)).reason, 'late_payment')
  f.prior = BigInt(due) - 1n
  assert.equal((await checkPayment(saved, f.options)).reason, 'late_payment')
  f.history = () => ({ time: expiresAt + 1000 })
  assert.equal((await checkPayment(saved, f.options)).reason, 'deadline_unverified')
})

test('wrong chain, token, wallet, baseline and reverted readings block issuance or delivery', async () => {
  for (const rewrite of [
    (m, p, v) => (m === 'eth_chainId' ? '0x1' : v),
    (m, p, v) => (m === 'eth_getCode' ? '0x' : v),
    (m, p, v) => (m === 'eth_call' && p[0].to === usdt ? topic(6) : v),
    (m, p, v) => (m === 'eth_call' && p[0].data.startsWith('0xe79bd9dd') ? topic(other) : v),
    (m, p, v) =>
      m === 'eth_call' && p[0].data.startsWith('0x25b9516b') ? v.replace(word(path), word(tx)) : v,
  ]) {
    const f = fixture()
    f.rewrite = rewrite
    await assert.rejects(issuePayment(create, f.options), { code: 'invalid_evidence' })
    f.settle()
    assert.equal((await checkPayment(saved, f.options)).state, 'review')
  }
  const f = fixture().settle()
  f.swept = 0n
  assert.deepEqual(await checkPayment(saved, f.options), {
    state: 'funded',
    received: due,
    swept: '0',
    ...head(f),
  })
})

test('RPC uncertainty, stale heads, block changes, duplicates, API limits and HTTP errors fail closed', async () => {
  const f = fixture().settle()
  f.rewrite = (m, p, v) => (m === 'eth_getBlockByNumber' && p[0] === '0x62' ? { ...v, hash: tx } : v)
  await assert.rejects(checkPayment(saved, f.options), { code: 'chain_unavailable' })
  delete f.rewrite
  f.headTime = f.now - 92000
  await assert.rejects(checkPayment(saved, f.options), { code: 'chain_unavailable' })
  delete f.headTime
  f.batch = (entries) => entries.map(() => entries[0])
  await assert.rejects(checkPayment(saved, f.options), { code: 'chain_unavailable' })
  const fetch = async () =>
    new Response('do not expose me', { status: 429, headers: { 'Retry-After': '17' } })
  await assert.rejects(issuePayment(create, { ...f.options, fetch }), {
    code: 'collect_rate_limited',
    retryAfter: 17,
  })
  f.options.fetch = async () => {
    throw new Error('private detail')
  }
  await assert.rejects(checkPayment(saved, f.options), {
    code: 'collect_unavailable',
    message: 'collect_unavailable',
  })
})

test('direct, delegated JSON-RPC and delegated gateway issue and verify without any Collect API', async () => {
  for (const endpoint of [rpc, 'https://rpc.vendor.org/evm', 'https://rpc.vendor.org/api/rpc']) {
    const f = fixture()
    const mode = endpoint === rpc ? 'direct' : 'delegated'
    f.endpoint = endpoint
    f.options.rpcUrl = mode === 'direct' ? 'https://unused.vendor.org/' : endpoint
    const request = { ...create, mode, amount: '1' }
    const invoice = { ...request, ...(await issuePayment(request, f.options)) }
    assert.deepEqual(invoice, { ...localSaved, ...request })
    const check = () => checkPayment(invoice, f.options)
    assert.equal((await check()).state, 'pending')
    f.received = 10n ** 18n
    assert.deepEqual(await check(), { state: 'funded', received: String(f.received), swept: '0', ...head(f) })
    await assert.rejects(issuePayment(request, f.options), { code: 'channel_conflict' })
    f.swept = f.received
    assert.deepEqual(await check(), {
      state: 'collected',
      received: String(f.received),
      swept: String(f.swept),
      ...head(f),
    })
    await assert.rejects(issuePayment(request, f.options), { code: 'channel_conflict' })
    assert.ok(f.calls.every((url) => url === endpoint))
    assert.equal(f.calls.length, endpoint.endsWith('/api/rpc') ? 54 : 18)
    assert.ok(
      f.requests
        .flat()
        .every((r) => ['eth_call', 'eth_getCode', 'eth_chainId', 'eth_getBlockByNumber'].includes(r.method)),
    )
  }
})

test('a local channel is unique, bound to saved mode, address and expiry and cannot be looked up as a hosted order', async () => {
  const f = fixture()
  f.received = BigInt(due)
  for (const patch of [
    { mode: 'hosted' },
    { collectId },
    { expiresAt: expiresAt + 1 },
    { channel: 'a'.repeat(32) },
  ]) {
    assert.equal((await checkPayment({ ...localSaved, ...patch }, f.options)).reason, 'order_mismatch')
  }
  await assert.rejects(checkPayment({ ...localSaved, mode: 'unexpected' }, f.options), {
    code: 'invalid_payment',
  })
  await assert.rejects(checkPayment({ ...localSaved, verified: 'true' }, f.options), {
    code: 'invalid_payment',
  })
  assert.equal(f.calls.length, 0)
  assert.equal((await checkPayment({ ...localSaved, address: other }, f.options)).state, 'review')
})

test('delegated endpoints require a trusted public HTTPS host and never fall back or follow redirects', async () => {
  const f = fixture()
  const request = { ...create, mode: 'delegated', rpcUrl: 'https://rpc.vendor.org/api/rpc' }
  const invalid = { code: 'invalid_rpc_url' }
  assert.equal(validateRpcUrl(' HTTPS://RPC.VENDOR.ORG:443/api/rpc '), 'https://rpc.vendor.org/api/rpc')
  assert.equal(validateRpcUrl('https://rpc.vendor.org'), 'https://rpc.vendor.org/')
  for (const rpcUrl of [
    undefined,
    '',
    'http://rpc.vendor.org',
    'https://localhost',
    'https://foo.localhost',
    'https://rpc.local',
    'https://rpc.internal',
    'https://rpc.home.arpa',
    'https://corpintranet',
    'https://127.0.0.1',
    'https://2130706433',
    'https://0177.0.0.1',
    'https://0x7f.1',
    'https://[::1]',
    'https://[::ffff:127.0.0.1]',
    'https://10.100.0.1',
    'https://169.254.169.254',
    'https://127.0.0.1.nip.io',
    'https://10.1.1.1.sslip.io',
    'https://lvh.me',
    'https://user:pass@rpc.vendor.org',
    'https://rpc.vendor.org:8080',
    'https://rpc.vendor.org/?key=bad',
    'https://rpc.vendor.org/#secret',
    'https://rpc.vendor.org\\@localhost',
    'https://rpc.vendor.org./',
  ]) {
    assert.throws(() => validateRpcUrl(rpcUrl), invalid)
    await assert.rejects(issuePayment(request, { ...f.options, rpcUrl }), invalid)
  }
  assert.equal(f.calls.length, 0)
  const rpcUrl = 'https://rpc.vendor.org/api/rpc'
  f.endpoint = rpcUrl
  f.batch = (value) => ({ ...value, success: false })
  await assert.rejects(issuePayment(request, { ...f.options, rpcUrl }), { code: 'chain_unavailable' })
  assert.ok(f.calls.every((url) => url === rpcUrl))
  const fetch = async (url, init) => {
    assert.equal(url, rpcUrl)
    assert.equal(init.redirect, 'manual')
    return Response.redirect('https://127.0.0.1')
  }
  await assert.rejects(issuePayment(request, { ...f.options, rpcUrl, fetch }), { code: 'chain_unavailable' })
})

test('after expiry, prove the last pre-deadline cumulative amount, independent of later settlement time', async () => {
  const f = fixture()
  const raw = BigInt(due)
  const last = 71
  f.now = expiresAt + (98 - last) * 1000
  f.history = (height) => ({
    time: expiresAt + (height - last) * 1000,
    received: height < last ? 1n : raw,
    swept: height <= last ? 1n : raw,
  })
  f.received = raw
  f.swept = 1n
  const proof = { block: last, blockHash: topic(last), time: rounded(expiresAt) }
  assert.ok(proof.time + 999 >= createdAt && proof.time < expiresAt)
  assert.deepEqual(await checkPayment(localSaved, f.options), {
    state: 'funded',
    received: due,
    swept: '1',
    ...proof,
  })
  f.swept = raw
  const invoice = { ...localSaved, mode: 'delegated' }
  f.options.rpcUrl = f.endpoint = 'https://rpc.vendor.org/api/rpc'
  const before = f.calls.length
  assert.deepEqual(await checkPayment(invoice, f.options), {
    state: 'collected',
    received: due,
    swept: due,
    ...proof,
  })
  assert.ok(f.calls.length - before <= 37)
  f.history = (height) => ({ time: expiresAt + (height - last) * 1000, received: raw - 1n, swept: 0n })
  assert.equal((await checkPayment(invoice, f.options)).reason, 'late_payment')
})

test('historical evidence must bind the correct height, time, wallet, amounts and stable hashes', async () => {
  for (const rewrite of [
    (m, p, v) => (m === 'eth_getBlockByNumber' && p[0] === '0x61' ? null : v),
    (m, p, v) => (m === 'eth_getBlockByNumber' && p[0] === '0x61' ? { ...v, number: '0x60' } : v),
    (m, p, v) =>
      m === 'eth_getBlockByNumber' && p[0] === '0x61' ? { ...v, timestamp: timestamp(createdAt - 1000) } : v,
    (m, p, v) =>
      m === 'eth_call' && p[1] === '0x61' && p[0].data.startsWith('0xe79bd9dd') ? topic(other) : v,
    (m, p, v) => (m === 'eth_call' && p[1] === '0x61' ? v.replace(word(path), word(tx)) : v),
  ]) {
    const f = fixture().settle()
    f.now = expiresAt + 10000
    f.rewrite = rewrite
    const actual = await checkPayment(localSaved, f.options)
    assert.equal(actual.state, 'review')
    assert.equal(actual.reason, 'deadline_unverified')
  }
  const f = fixture().settle()
  f.now = expiresAt + 10000
  let reads = 0
  f.rewrite = (m, p, v) =>
    m === 'eth_getBlockByNumber' && p[0] === '0x61' && reads++ ? { ...v, hash: tx } : v
  await assert.rejects(checkPayment(localSaved, f.options), { code: 'chain_unavailable' })
  delete f.rewrite
  assert.equal((await checkPayment(localSaved, f.options)).state, 'collected')
})

test('transient history failures escape for retry, including the first historical HTTP 429 after three successful RPC rounds', async () => {
  for (const [round, interrupt, error] of [
    [
      4,
      () => new Response(null, { status: 429, headers: { 'Retry-After': '27' } }),
      { code: 'chain_rate_limited', retryAfter: 27 },
    ],
    [5, () => new Response(null, { status: 503 }), { code: 'chain_unavailable' }],
    [
      6,
      () => {
        throw new Error('upstream timeout')
      },
      { code: 'chain_unavailable' },
    ],
    [
      4,
      () =>
        Response.json([
          {
            id: 0,
            jsonrpc: '2.0',
            error: { code: -32000, message: 'historical state temporarily unavailable' },
          },
        ]),
      { code: 'chain_unavailable' },
    ],
  ]) {
    const f = fixture().settle()
    f.now = expiresAt + 3000
    const send = f.options.fetch
    let attempts = 0
    f.options.fetch = (url, init) => (++attempts === round ? interrupt() : send(url, init))
    await assert.rejects(checkPayment(localSaved, f.options), error)
    assert.equal(attempts, round)
    const recovered = await checkPayment(localSaved, f.options)
    assert.equal(recovered.state, 'collected')
    assert.ok(recovered.time < expiresAt)
  }
})

test('an explicit missing history or pruned state requires review on both RPC protocols', async () => {
  for (const gateway of [false, true]) {
    const f = fixture().settle()
    f.now = expiresAt + 3000
    const invoice = gateway ? { ...localSaved, mode: 'delegated' } : localSaved
    if (gateway) f.options.rpcUrl = f.endpoint = 'https://rpc.vendor.org/api/rpc'
    const send = f.options.fetch
    for (const message of [
      null,
      'missing trie node',
      'historical state is not available',
      'state has been pruned',
    ]) {
      f.options.fetch = (url, init) => {
        const body = JSON.parse(init.body)
        const batch = gateway ? [body.request] : body
        if (!batch.some((r) => r.method === 'eth_call' && r.params[1] === '0x61')) return send(url, init)
        const missing = message ? { error: { code: -32000, message } } : { result: null }
        return Response.json(
          gateway
            ? { success: !message, ...missing }
            : batch.map(({ id, jsonrpc, method }) => ({
                id,
                jsonrpc,
                ...(method === 'eth_chainId' ? { result: '0x38' } : missing),
              })),
        )
      }
      const payment = await checkPayment(invoice, f.options)
      assert.equal(payment.state, 'review')
      assert.equal(payment.reason, 'deadline_unverified')
      assert.equal(payment.received, due)
    }
  }
})

test('a delegated history retry proves exact payment before a one-unit late deposit', async () => {
  const f = fixture()
  f.now = expiresAt + 3000
  f.received = BigInt(due)
  f.options.rpcUrl = f.endpoint = 'https://rpc.vendor.org/api/rpc'
  const invoice = { ...localSaved, mode: 'delegated' }
  const check = () => checkPayment(invoice, f.options)
  const send = f.options.fetch
  f.options.fetch = (url, init) => {
    const { method, params } = JSON.parse(init.body).request
    if (method === 'eth_getBlockByNumber' && params[0] === '0x61') {
      return new Response(null, { status: 429, headers: { 'Retry-After': '31' } })
    }
    return send(url, init)
  }
  await assert.rejects(check(), { code: 'chain_rate_limited', retryAfter: 31 })
  f.options.fetch = send
  f.history = () => ({ time: f.at, received: BigInt(due), swept: 0n })
  f.received++
  const recorded = f.calls.length
  const response = await check()
  assert.deepEqual(response, {
    state: 'funded',
    reason: 'additional_payment',
    deadlineReceived: due,
    received: String(f.received),
    swept: '0',
    block: 97,
    blockHash: topic(97),
    time: rounded(f.at),
  })
  assert.equal(f.calls.length - recorded, 16)
})

test('a delayed first check credits only the amount due and retains the entire latest balance and swept total', async () => {
  const original = BigInt(due)
  const last = 71
  for (const mode of ['hosted', 'direct', 'delegated']) {
    for (const [extra, swept] of [
      [1n, 0n],
      [1n, original],
      [10n ** 18n, 123n],
      [10n ** 18n, original + 10n ** 18n],
    ]) {
      const f = fixture().settle()
      if (mode === 'delegated') f.options.rpcUrl = f.endpoint = 'https://rpc.vendor.org/evm'
      const invoice = mode === 'hosted' ? saved : { ...localSaved, mode }
      f.now = expiresAt + (98 - last) * 1000
      f.received = original + extra
      f.swept = swept
      f.order.live_received = String(f.received)
      f.order.live_balance = String(f.received - swept)
      f.history = (height) => ({
        time: expiresAt + (height - last) * 1000,
        received: height <= last ? original : f.received,
        swept: height <= last ? 0n : swept,
      })
      const actual = await checkPayment(invoice, f.options)
      assert.deepEqual(actual, {
        state: swept >= original ? 'collected' : 'funded',
        deadlineReceived: due,
        received: String(f.received),
        swept: String(swept),
        block: last,
        blockHash: topic(last),
        time: rounded(expiresAt),
        reason: 'additional_payment',
      })
      assert.equal(BigInt(actual.received) - BigInt(actual.deadlineReceived), extra)
      assert.ok(!f.requests.flat().some((r) => r.method === 'eth_getTransactionReceipt'))
    }
  }
})

test('late excess never covers a shortfall or an overpayment at the deadline, or absent historical evidence', async () => {
  for (const [prior, reason] of [
    [BigInt(due) + 1n, 'overpaid'],
    [BigInt(due) - 1n, 'late_payment'],
    [0n, 'late_payment'],
    [null, 'deadline_unverified'],
  ]) {
    const f = fixture().settle()
    f.now = expiresAt + 5000
    f.received += 2n
    f.swept = f.received
    f.order.live_received = String(f.received)
    if (prior == null) f.rewrite = (m, p, v) => (m === 'eth_getBlockByNumber' && p[0] === '0x61' ? null : v)
    else f.prior = prior
    const actual = await checkPayment(saved, f.options)
    assert.deepEqual(actual, {
      state: 'review',
      reason,
      received: String(f.received),
      swept: String(f.swept),
      ...head(f),
    })
  }
})

test('the first check after expiry waits for the final block to cross the cutoff and for positive API hints', async () => {
  const f = fixture().settle()
  f.now = expiresAt + 10000
  f.headTime = expiresAt - 2000
  assert.equal((await checkPayment(saved, f.options)).state, 'confirming')
  f.order.live_received = String(BigInt(due) + 1n)
  assert.equal((await checkPayment(saved, f.options)).state, 'confirming')
  f.headTime = f.now
  assert.equal((await checkPayment(saved, f.options)).state, 'confirming')
  f.prior = BigInt(due)
  f.received++
  const actual = await checkPayment(saved, f.options)
  assert.equal(actual.state, 'collected')
  assert.equal(actual.deadlineReceived, due)
  assert.equal(actual.reason, 'additional_payment')
  assert.equal(actual.received, String(f.received))
})

test('verified orders never lose their payment after delayed, partial, manual or additional sweeps', async () => {
  const f = fixture()
  f.received = BigInt(due)
  assert.equal((await checkPayment(saved, f.options)).state, 'funded')
  const check = () => checkPayment({ ...saved, verified: true }, f.options)
  f.now = expiresAt + 3600000
  f.swept = 1234n
  f.calls.length = 0
  assert.deepEqual(await check(), { state: 'funded', received: due, swept: '1234', ...head(f) })
  assert.ok(f.calls.every((url) => url === rpc))
  f.settle()
  f.at = f.now - 5000
  assert.deepEqual(await check(), { ...collected(f), tx, net })
  const send = f.options.fetch
  f.options.fetch = (url, init) =>
    url === rpc ? send(url, init) : Response.json({ error: 'temporary' }, { status: 503 })
  assert.deepEqual(await check(), collected(f))
  f.received++
  assert.deepEqual(await check(), {
    ...collected(f),
    reason: 'additional_payment',
    received: String(f.received),
  })
  f.swept++
  assert.deepEqual(await check(), {
    ...collected(f),
    reason: 'additional_payment',
    received: String(f.received),
    swept: String(f.swept),
  })
  f.received = f.swept = 0n
  await assert.rejects(check(), { code: 'chain_unavailable' })
})

test('partial API data cannot release a reservation after a positive signal', async () => {
  const f = fixture()
  delete f.order.live_received
  f.order.status = 'funded'
  assert.equal((await checkPayment(saved, f.options)).state, 'confirming')
  f.now = expiresAt + 10000
  assert.equal((await checkPayment(saved, f.options)).state, 'review')
  f.received = BigInt(due)
  assert.equal((await checkPayment(saved, f.options)).state, 'funded')
  f.order.status = 'expired'
  assert.equal((await checkPayment(saved, f.options)).state, 'funded')
})

test('deadline search has a hard request ceiling even when the invoice was ignored for weeks', async () => {
  const f = fixture().settle()
  f.height = 10_000_000
  f.now = expiresAt + 2_000_000 * 1000
  f.history = (height) => ({ time: f.now - (f.height - height) * 1000 })
  const actual = await checkPayment(localSaved, f.options)
  assert.equal(actual.state, 'review')
  assert.equal(actual.reason, 'deadline_unverified')
  assert.equal(f.calls.length, 3 + 22)
})

test('the opening second counts but the exact deadline is excluded from proof of payment', async () => {
  const f = fixture()
  f.received = BigInt(due)
  const invoice = { ...localSaved, createdAt: rounded(createdAt), expiresAt: rounded(expiresAt) }
  f.now = invoice.createdAt
  assert.equal((await checkPayment(invoice, f.options)).state, 'funded')
  f.headTime = invoice.createdAt - 1000
  assert.equal((await checkPayment(invoice, f.options)).state, 'review')
  f.headTime = f.now = invoice.expiresAt
  f.prior = 0n
  assert.equal((await checkPayment(invoice, f.options)).reason, 'late_payment')
  f.prior = f.received
  f.swept = f.received
  const paid = await checkPayment(invoice, f.options)
  assert.equal(paid.state, 'collected')
  assert.equal(paid.time, rounded(f.at))
})

for(const mode of ['hosted','direct','delegated']){
  test(mode+' 0.1 payment adapter per-mode checks', async()=>{
    const due = '100000000000000000'
    const f = fixture('0.1', due, '91000000000000000')
    if(mode==='delegated') f.endpoint=f.options.rpcUrl='https://rpc.vendor.org/api/rpc'
    for(const amount of ['0','0.099999','0.1000001','.1','00.1','01.0','1e-1']){
      await assert.rejects(issuePayment({...create,mode,amount},f.options),{code:'invalid_payment'})
    }
    assert.deepEqual(f.calls,[])
    const input = { ...create, mode, amount: '0.1' }
    const invoice = { ...input, ...await issuePayment(input, f.options) }
    assert.equal(invoice.collectId,mode==='hosted'?collectId:'local_'+channel)
    assert.equal((await checkPayment(invoice,f.options)).state,'pending')
    f.received=BigInt(due)-1n
    assert.equal((await checkPayment(invoice,f.options)).state,'partial')
    f.received++
    assert.equal((await checkPayment(invoice,f.options)).state,'funded')
    f.received++
    assert.equal((await checkPayment(invoice,f.options)).state,'review')
    f.settle()
    assert.equal((await checkPayment(invoice,f.options)).state,'collected')
    assert.equal(f.calls.some(url=>url.startsWith(orders)),mode==='hosted')
  })
}

test('public networks reject private fork authorizations before any order or chain request', async () => {
  for (const market of [undefined, { chainId: 56, token: usdt, decimals: 18 },
    { chainId: 8453, token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6 }]) {
    let calls = 0
    await assert.rejects(issuePayment(market ? { ...create, market } : create, {
      now: () => createdAt, policyDigest: tx, fetch: async () => { calls++ },
    }), { code: 'invalid_options' })
    assert.equal(calls, 0)
  }
})
