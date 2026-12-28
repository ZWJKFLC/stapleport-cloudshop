import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Problem,
  message,
  adminKey,
  amount,
  batchPricing,
  belowCost,
  money,
  newReference,
  offerPayload,
  parseCodes,
  payable,
  paymentMode,
  safeOrigin,
  sendBatches,
  supplierCredentials,
  validId,
  validateCodes,
  wallet,
} from '../public/admin/values.js'
import { autoTopup, rememberTopup, storedTopup } from '../public/admin/topup.js'
import { checkReport } from '../public/admin/checks.js'
import { upstreamStatus } from '../public/admin/products.js'
import { inventorySummary } from '../public/admin/overview.js'
import { catalogueMatches, importOffer } from '../public/admin/suppliers.js'

const address = '0x' + '1'.repeat(40)
const secret = 'admin_' + 'a'.repeat(64)
const invalid = (fn, code) => assert.throws(fn, (error) => error instanceof Problem && error.code === code)

test('merchant page modules load without opening a session or requiring a browser', async () => {
  const screens = {
    shop: ['loginPage', 'setupPage', 'settingsPage'],
    checks: ['checksPanel'],
    products: ['productsPage', 'couponsPage'],
    overview: ['overview'],
    orders: ['ordersPage'],
    dealers: ['dealersPage'],
    suppliers: ['suppliersPage'],
    sweep: ['sweepPage'],
  }
  for (const [name, pages] of Object.entries(screens)) {
    const module = await import('../public/admin/' + name + '.js')
    for (const page of pages) assert.equal(typeof module[page], 'function', page)
  }
})

test('merchant login and collection address use separate credentials', () => {
  assert.equal(adminKey(secret), secret)
  assert.equal(wallet(address), address)
  for (const key of ['a'.repeat(64), 'shop_' + 'a'.repeat(64), address, [secret]])
    invalid(() => adminKey(key), 'invalid_key')
  for (const address of [secret, '0x' + '0'.repeat(40), '0xdeadbeef'])
    invalid(() => wallet(address), 'invalid_address')
  for (const id of ['../login', 'o_x?key=1', '/dashboard', 'a'.repeat(65)])
    invalid(() => validId(id), 'not_found')
})

test('a configured read-only endpoint is required for delegated mode only', () => {
  for (const mode of ['hosted', 'direct']) assert.equal(paymentMode(mode), mode)
  assert.equal(paymentMode('delegated', true), 'delegated')
  for (const flag of [false, undefined, 'true', 1])
    invalid(() => paymentMode('delegated', flag), 'rpc_required')
  invalid(() => paymentMode('unsupported', true), 'invalid_payment_mode')
})

const healthyCheck = {
  ok: true,
  mode: 'hosted',
  treasury: address,
  checkedAt: 1800000000000,
  lastRunAt: 1799999700000,
  schedule: 'recent',
  chain: { ok: true, block: 14012, time: 1799999999000 },
  service: 'ok',
}

test('merchant checks reflect the saved mode and never expose credentials or network addresses', () => {
  for (const [mode, plan] of [
    ['hosted', '官方托管'],
    ['direct', '钱包直连'],
    ['delegated', '自托管或第三方委托'],
  ]) {
    const service = mode === 'hosted' ? 'ok' : 'unused'
    const check = checkReport(
      {
        ...healthyCheck,
        mode,
        service,
        key: secret,
        chain: { ...healthyCheck.chain, url: 'https://example.test/private' },
      },
      { paymentMode: mode, treasury: address },
    )
    assert.deepEqual(
      [check.plan, check.block, check.service, check.recent, check.notes],
      [plan, '#14012', service, true, []],
    )
    assert.doesNotMatch(JSON.stringify(check), /admin_|example\.test|private/)
  }
})

test('a completed check separates chain, hosted service, outdated settings and Cron failures', () => {
  const shop = { treasury: address, paymentMode: 'hosted' }
  const missing = checkReport(
    { ...healthyCheck, chain: { ok: false }, service: 'failed', schedule: 'missing', lastRunAt: null },
    shop,
  )
  assert.deepEqual(
    [missing.block, missing.service, missing.recent, missing.lastRun],
    [null, 'failed', false, '暂无记录'],
  )
  assert.match(missing.notes.join(' '), /BSC.*官方收款服务.*\* \* \* \* \*.*15 分钟/)
  const stale = checkReport({ ...healthyCheck, schedule: 'stale', lastRunAt: 1799999000000 }, shop)
  assert.equal(stale.recent, false)
  assert.match(stale.schedule, /10 分钟/)
  assert.notEqual(stale.lastRun, '暂无记录')
  const independent = checkReport(
    { ...healthyCheck, mode: 'delegated', service: 'unused', chain: { ok: false } },
    shop,
  )
  assert.match(independent.notes.join(' '), /刷新.*独立 RPC/)
  const changed = checkReport(healthyCheck, { ...shop, treasury: '0x' + '2'.repeat(40) })
  assert.match(changed.notes[0], /刷新/)
})

test('incomplete or unrecognized self-check results cannot be presented as healthy', () => {
  for (const invalidField of [
    { ok: false },
    { mode: 'other' },
    { service: 'unused' },
    { schedule: 'unknown' },
    { lastRunAt: null },
    { checkedAt: 'bad' },
    { chain: { ok: true } },
    { chain: { ok: 'true' } },
    { chain: { ok: true, block: 'private', time: 1 } },
    { chain: { ok: true, block: 1, time: Infinity } },
    { mode: 'direct', service: 'ok' },
  ])
    invalid(() => checkReport({ ...healthyCheck, ...invalidField }, { treasury: address }), 'unavailable')
  invalid(() => checkReport({ ...healthyCheck, treasury: secret }, { treasury: address }), 'invalid_address')
})

test('retail, coupon and wholesale fields use precise USDT limits', () => {
  for (const value of ['1', '4.000001', '1000000.000000']) assert.equal(amount(value), value)
  for (const value of [1, '-5', '1e3', '.5', '0.099999', '1.0000001', '1000000.000001', '01', ' 1', '1 ']) {
    invalid(() => amount(value), 'invalid_amount')
  }
  for (const kind of ['discount', 'wholesale']) {
    assert.equal(amount('0.000001', kind), '0.000001')
    invalid(() => amount('0', kind), 'invalid_' + kind)
  }
  assert.equal(money('1234567890.000000000000000001'), '1,234,567,890.000000000000000001 USDT')
  assert.equal(money('1000.01', 'CNY'), '1,000.01 CNY')
  assert.equal(money(null), '—')
})

test('USDT pricing applies markup and fixed additions once, with no currency conversion', () => {
  const items = ['2', '14.9', '0.5'].map((price) => ({ price, currency: 'USDT' }))
  const before = structuredClone(items)
  assert.deepEqual(batchPricing(items, 'USDT', { percent: '25', flat: '2.75', rate: '9' }), {
    prices: ['5.25', '21.375', '3.375'],
    raised: 0,
  })
  assert.deepEqual(batchPricing(items, 'USDT', { flat: '0.012345' }), {
    prices: ['2.012345', '14.912345', '0.512345'],
    raised: 0,
  })
  assert.deepEqual(items, before)
})

test('batch prices use exact decimals, rounding up only on the last step', () => {
  const items = [
    '1.000000000000000001',
    '3.25000',
    '4.000004',
    '4.000004000000000001',
    '999999.999999999999999999',
  ].map((price) => ({ price, currency: 'USDT' }))
  assert.deepEqual(batchPricing(items, 'USDT', { percent: '0' }), {
    prices: ['1.000001', '3.25', '4.000004', '4.000005', '1000000'],
    raised: 0,
  })
  assert.deepEqual(
    batchPricing([{ price: '1.0101', currency: 'USDT' }], 'USDT', { percent: '0.01' }).prices,
    ['1.010202'],
  )
  assert.deepEqual(batchPricing([{ price: '1.01', currency: 'USDT' }], 'USDT', { percent: '0.01' }).prices, [
    '1.010101',
  ])
  assert.deepEqual(batchPricing([{ price: '2', currency: 'CNY' }], 'CNY', { rate: '3', percent: '50' }), {
    prices: ['1'],
    raised: 0,
  })
})

test('foreign cost pricing needs a rate entered by the merchant and leaves the source prices unchanged', () => {
  const items = ['3.25', '65', '0.00000000000001'].map((price) => ({ price, currency: 'CNY' }))
  const before = structuredClone(items)
  assert.deepEqual(batchPricing(items, 'CNY', { percent: '50', rate: '6.5', flat: '4.50' }), {
    prices: ['5.25', '19.5', '4.500001'],
    raised: 0,
  })
  for (const rate of ['', undefined, 0, '0', '0.000000', '-1', '12e-2', '1,000', '1.2345678901234']) {
    invalid(() => batchPricing(items, 'CNY', { percent: '17', rate }), 'invalid_cost_rate')
  }
  assert.deepEqual(items, before)
})

test('inconsistent costs, markup mistakes and out-of-range prices reject the entire selection', () => {
  const items = [{ price: '2', currency: 'USDT' }]
  invalid(() => batchPricing([], 'USDT', {}), 'no_selection')
  for (const bad of [
    {},
    { percent: '1.111' },
    { percent: '-1' },
    { flat: '1e3' },
    { flat: '-0.1' },
    { flat: '0.0000001' },
    { flat: 1 },
  ]) {
    invalid(() => batchPricing(items, 'USDT', bad), 'invalid_markup')
  }
  for (const bad of [
    { price: '1', currency: 'CNY' },
    { price: 1, currency: 'USDT' },
    { price: '1e-6', currency: 'USDT' },
  ]) {
    invalid(() => batchPricing([...items, bad], 'USDT', { flat: '1' }), 'invalid_cost')
  }
  invalid(
    () => batchPricing([...items, { price: '1000000', currency: 'USDT' }], 'USDT', { flat: '0.000001' }),
    'markup_limit',
  )
})

test('catalogue preserves cost, currency and both upstream IDs without inferring an exchange rate', () => {
  const item = { productId: '128', skuId: '32', currency: 'CNY', price: '49.9', stock: 5, name: 'test' }
  const expected = {
    productId: '128',
    skuId: '32',
    currency: 'CNY',
    expectedCost: '49.9',
    price: '7',
    active: true,
  }
  assert.deepEqual(offerPayload(item, '7', { active: true, category: '', description: '' }), expected)
  const fields = { active: false, category: '分类', description: '使用说明' }
  assert.deepEqual(offerPayload(item, '7', fields), { ...expected, ...fields })
  assert.equal(belowCost('7', item), false)
  assert.equal(belowCost('7', { currency: 'USDT', price: '7.000000000000000001' }), true)
  assert.equal(belowCost('7', { currency: 'USDT', price: '7.000000000000000000' }), false)
  invalid(() => offerPayload(item, '0.07', fields), 'invalid_amount')
})

test('only supplier items show stock checks and actionable issue messages', () => {
  const stamp = 1780000000000
  assert.equal(
    upstreamStatus({ source: 'local', stockIssue: 'supplier_unavailable', stockCheckedAt: stamp }),
    null,
  )
  assert.deepEqual(upstreamStatus({ source: 'peer' }), { when: '尚未核查', issue: null, detail: null })
  for (const [stockIssue, issue, action] of [
    ['price_changed', '报价已变', /重新导入/],
    ['supplier_unavailable', '上游不可用', /供应商授权/],
    ['insufficient_balance', '采购余额不足', /补足余额/],
  ]) {
    const result = upstreamStatus({ source: 'dujiao', stockCheckedAt: stamp, stockIssue })
    assert.match(result.when, /2026/)
    assert.equal(result.issue, issue)
    assert.match(result.detail, action)
  }
})

test('inventory summary excludes blocked supplier snapshots even when supply was unlimited', () => {
  const local = { source: 'local', active: true, stock: 3 }
  const healthy = { source: 'peer', active: true, stock: null }
  const blocked = { ...healthy, stockIssue: 'insufficient_balance' }
  const stale = { ...healthy, stock: 500, stockIssue: 'price_changed' }
  const sold = { ...local, stock: 0 }
  const hidden = { ...blocked, active: false }
  assert.deepEqual(inventorySummary([local, healthy, blocked, stale, sold, hidden]), {
    total: 5,
    available: 2,
    scarce: [blocked, stale, sold, local],
  })
})

test('catalogue updates require matching supplier, product and SKU while preserving existing visibility and details', () => {
  const current = {
    id: 'p_2',
    source: 'peer',
    supplierId: 's_x',
    upstreamId: '2',
    skuId: '3',
    active: false,
    updatedAt: 1000,
  }
  const products = [
    current,
    { ...current, id: 'p_3', supplierId: 's_y' },
    { ...current, id: 'p_4', source: 'local' },
  ]
  const item = { productId: '2', skuId: '3', price: '4.25', currency: 'USDT' }
  const fields = { active: true, category: '新分类', description: '说明' }
  const [old, added, other] = catalogueMatches('s_x', products, [
    item,
    { ...item, skuId: '4' },
    { ...item, productId: '3' },
  ])
  assert.equal(old.current, current)
  assert.equal(added.current, undefined)
  assert.equal(other.current, undefined)
  assert.deepEqual(importOffer(old, '7.99', fields), {
    ...offerPayload(item, '7.99', { active: false }),
    existingId: 'p_2',
    expectedUpdated: 1000,
  })
  assert.deepEqual(importOffer(added, '8', fields), {
    ...offerPayload(added.item, '8', fields),
    existingId: null,
  })
  invalid(() => importOffer({ item, current: { id: 'p_2' } }, '8', fields), 'conflict')
  for (const match of catalogueMatches('s_y', products, [item, { ...item, price: '5' }])) {
    assert.equal(match.duplicate, true)
    invalid(() => importOffer(match, '8', fields), 'conflict')
  }
})

test('supplier setup validates HTTPS origins and keeps deployment and login keys out of upstream forms', () => {
  assert.equal(safeOrigin('https://supply.example.com:443/'), 'https://supply.example.com')
  for (const host of [
    'http://supply.example.com',
    'https://user@example.com',
    'https://example.com/peer',
    'https://example.com?token=key',
    'https://127.0.0.1',
    'https://example.com:8080',
  ]) {
    invalid(() => safeOrigin(host), 'invalid_supplier_origin')
  }
  const key = 'd_' + '1'.repeat(32)
  const token = 'dealer_' + '2'.repeat(64)
  assert.deepEqual(supplierCredentials('peer', key, token), { key, secret: token })
  invalid(() => supplierCredentials('peer', key, 'third-party'), 'invalid_supplier_secret')
  invalid(() => supplierCredentials('dujiao', secret, token), 'invalid_supplier_key')
  invalid(
    () => supplierCredentials('dujiao', key, secret.replace('admin_', 'shop_')),
    'invalid_supplier_secret',
  )
})

test('stock paste accepts multiple line endings, removes blanks and deduplicates exact trimmed lines', () => {
  const raw = '\ufeff ABC  \r\n\nABC\rabc\r\n卡 密,1\n'
  assert.deepEqual(parseCodes(raw), { codes: ['ABC', 'abc', '卡 密,1'], blank: 2, duplicates: 1, invalid: 0 })
  assert.deepEqual(validateCodes('').codes, [])
  invalid(() => validateCodes(' \n ', true), 'empty_codes')
  for (const code of ['a\tb', 'x\u202ey', 'x\u0000', 'x\ud800', 'a'.repeat(501)]) {
    invalid(() => validateCodes('ok\n' + code), 'invalid_codes')
  }
  assert.equal(validateCodes('a'.repeat(500), true).codes.length, 1)
})

test('first product and subsequent batches report accepted quantities using the ID from creation', async () => {
  const codes = Array.from({ length: 61 }, (_, i) => 'item-' + i)
  const calls = []
  const reports = []
  const result = await sendBatches({
    codes,
    create: (batch) => {
      calls.push(batch)
      return { id: 'p_new', added: batch.length - 1 }
    },
    stock: (id, batch) => {
      assert.equal(id, 'p_new')
      calls.push(batch)
      return { added: batch.length - 2 }
    },
    report: (row) => reports.push([row.id, row.added, row.processed, row.total]),
  })
  assert.deepEqual(
    calls.map((batch) => batch.length),
    [25, 25, 11],
  )
  assert.deepEqual(calls.flat(), codes)
  assert.deepEqual(reports, [
    ['p_new', 24, 25, 61],
    ['p_new', 47, 50, 61],
    ['p_new', 56, 61, 61],
  ])
  assert.deepEqual(result, { id: 'p_new', added: 56, processed: 61 })
  assert.deepEqual(await sendBatches({ codes: [], create: () => ({ id: 'p_empty', added: 0 }) }), {
    id: 'p_empty',
    added: 0,
    processed: 0,
  })
})

test('batch imports stop on partial failure and never switch products on inconsistent responses', async () => {
  let calls = 0
  const progress = []
  await assert.rejects(
    sendBatches({
      id: 'p_a',
      codes: Array.from({ length: 80 }, (_, i) => String(i)),
      stock: () => {
        if (++calls > 1) throw new Problem('rate_limited')
        return { added: 23 }
      },
      report: (row) => progress.push(row.processed),
    }),
    { code: 'rate_limited' },
  )
  assert.equal(calls, 2)
  assert.deepEqual(progress, [25])
  for (const response of [null, { added: 2 }, { added: -1 }, { id: 'p_wrong', added: 1 }]) {
    await assert.rejects(sendBatches({ id: 'p_a', codes: ['x'], stock: () => response }), {
      code: 'uncertain',
    })
  }
  await assert.rejects(sendBatches({ codes: ['x'], create: () => ({ added: 1 }) }), { code: 'uncertain' })
})

test('only a currently payable, completely unpaid top-up can expose an address', () => {
  const mock = { address, amount: '10.5', state: 'pending', received: '0.000000', expiresAt: 2000 }
  assert.equal(payable(mock, 1999), true)
  assert.equal(payable(mock, 2000), false)
  for (const state of ['partial', 'paid', 'confirming', 'expired', 'review', 'delivered']) {
    assert.equal(payable({ ...mock, state }, 1000), false)
  }
  for (const change of [
    { received: '0.000000000000000001' },
    { address: '0x' + '0'.repeat(40) },
    { amount: '1000001' },
    { amount: '1e3' },
    { received: null },
    { expiresAt: Infinity },
  ]) {
    assert.equal(payable({ ...mock, ...change }, 1000), false)
  }
})

test('only a live top-up or one in its final two minutes of reconciliation can poll', () => {
  const now = 2000000
  for (const state of ['creating', 'pending', 'partial', 'confirming']) {
    for (const expiresAt of [now + 1800000, now, now - 119999]) {
      assert.equal(autoTopup({ state, expiresAt }, now), true)
    }
    for (const expiresAt of [now - 120000, now + 3600001, null, undefined, Infinity, '2000123']) {
      assert.equal(autoTopup({ state, expiresAt }, now), false)
    }
  }
  for (const state of ['review', 'expired', 'delivered', 'credited', 'paid', null]) {
    assert.equal(autoTopup({ state, expiresAt: now + 1 }, now), false)
  }
})

test('top-up retries recover the same local reference without persisting addresses, supplier secrets or card codes', () => {
  const data = new Map()
  const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) }
  const value = rememberTopup(storage, 's_1', '10')
  assert.match(value.reference, /^[a-f0-9]{32}$/)
  assert.notEqual(newReference(), value.reference)
  assert.deepEqual(storedTopup(storage, 's_1'), value)
  assert.deepEqual(JSON.parse(data.get('cloudshop.topup.s_1')), { reference: value.reference, amount: '10' })
  assert.equal(storedTopup(storage, 's_2'), null)
  data.set('cloudshop.topup.s_1', '{"reference":"broken"}')
  invalid(() => storedTopup(storage, 's_1'), 'invalid_reference')
  invalid(() => rememberTopup({ getItem: () => null, setItem() {} }, 's_2', '10'), 'storage_unavailable')
})

test('unknown failures and key binding failures have safe merchant messages', () => {
  assert.equal(message(new Error(secret)), message({ code: 'other', stack: secret }))
  assert.equal(message({ status: 429 }), message(new Problem('rate_limited')))
  assert.match(message(new Problem('key_mismatch')), /找回原 SHOP_KEY/)
})
