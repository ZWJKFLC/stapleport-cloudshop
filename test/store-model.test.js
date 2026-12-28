import test from 'node:test'
import assert from 'node:assert/strict'
import {
  STATES,
  paymentView,
  remainingTime,
  pollDelay,
  subtotal,
  maximum,
  filterProducts,
  safeMessage,
  inTelegram,
} from '../public/store/model.js'

const active = {
  amount: '10.000001',
  received: '0',
  expiresAt: 2000,
  accessUntil: 3000,
  state: 'pending',
  address: '0x' + '1abC'.repeat(10),
  codes: ['secret'],
}

test('the transfer panel requires an unpaid pending order, original deadline and valid address', () => {
  for (const state of STATES) {
    const view = paymentView({ ...active, state }, 1999)
    assert.equal(view.canPay, state === 'pending')
    assert.deepEqual(view.codes, state === 'delivered' ? ['secret'] : [])
  }
  for (const changed of [
    { expiresAt: 1999 },
    { expiresAt: null },
    { accessUntil: 1999 },
    { received: '0.000000000000000001' },
    { received: null },
    { amount: '0' },
    { amount: '0.099999' },
    { amount: undefined },
    { address: null },
    { amount: '5.0000001' },
    { amount: '01.2' },
    { amount: '10000000.000001' },
    { address: '0x' + '0'.repeat(40) },
    { address: '0x1234' },
    { address: 'javascript:invalid' },
  ])
    assert.equal(paymentView({ ...active, ...changed }, 1999).canPay, false)
  assert.equal(paymentView(active, 2000).overdue, true)
  assert.equal(paymentView({ ...active, state: 'procuring' }, 2000).overdue, false)
  assert.deepEqual(paymentView({ ...active, state: 'delivered' }, 3000).codes, [])
})

test('on-chain finality and delivery do not require a sweep transaction', () => {
  for (const tx of [null, undefined, '0x' + 'f'.repeat(64)]) {
    const confirmed = { ...active, state: 'confirming', received: active.amount, tx }
    const awaiting = paymentView(confirmed, 2500)
    assert.equal(awaiting.overdue, false)
    assert.equal(awaiting.canPay, false)
    assert.deepEqual(awaiting.codes, [])
    assert.deepEqual(paymentView({ ...confirmed, state: 'delivered' }, 2500).codes, active.codes)
  }
})

test('USDT math never rounds the last token unit into a completed payment', () => {
  const under = paymentView({ ...active, state: 'partial', received: '10.000000999999999999' }, 1500)
  assert.equal(under.short, '0.000000000000000001')
  assert.equal(under.canPay, false)
  assert.equal(under.excess, null)
  const over = paymentView({ ...active, received: '10.000001000000000001' }, 1500)
  assert.equal(over.excess, '0.000000000000000001')
  assert.equal(over.canPay, false)
  assert.equal(subtotal('4.99', 7), '34.93')
  assert.equal(subtotal('999999.999999', 10), '9999999.99999')
  assert.equal(subtotal('1e3', 1), null)
  assert.equal(subtotal('0.0000000000000000001', 2), null)
  assert.equal(subtotal('4', 1.1), null)
})

test('quantity, filter and search honor supplier, stock, category and Unicode text', () => {
  assert.equal(maximum({ stock: 8, maxQuantity: 10 }), 8)
  assert.equal(maximum({ stock: 200, maxQuantity: 10 }), 10)
  assert.equal(maximum({ stock: null, maxQuantity: 1 }), 1)
  assert.equal(maximum({ stock: 0, maxQuantity: 10 }), 0)
  const products = [
    { category: 'Apps', name: '软件Ａ', description: 'Studio Pro' },
    { category: '', name: 'Studio', description: '移动版' },
  ]
  assert.deepEqual(filterProducts(products, null, '  PRO 软件a '), products.slice(0, 1))
  assert.deepEqual(filterProducts(products, 'Apps', 'studio'), products.slice(0, 1))
  assert.deepEqual(filterProducts(products, '', ''), products.slice(1))
  assert.deepEqual(filterProducts(products, null, '['), [])
})

test('ticket text rejects known codes and proof strings', () => {
  assert.equal(safeMessage(' \n\t'), false)
  assert.equal(safeMessage('1'.repeat(801)), false)
  assert.equal(safeMessage('1'.repeat(800)), true)
  assert.equal(safeMessage('order wc_' + 'a'.repeat(64)), false)
  assert.equal(safeMessage('admin_' + '9'.repeat(64)), false)
  assert.equal(safeMessage('请核对 CODE-1', ['CODE-1']), false)
  assert.equal(safeMessage('请核对到账记录。'), true)
})

test('Telegram checkout is blocked with webview, UA, referrer, launch or session evidence', () => {
  assert.equal(inTelegram({}), false)
  for (const evidence of [
    { TelegramWebviewProxy: {} },
    { Telegram: { WebApp: { initData: 'launch' } } },
    { webkit: { messageHandlers: { TelegramWebviewProxy: {} } } },
    { navigator: { userAgent: 'Telegram-iOS' } },
    { navigator: { userAgent: 'TGWebView' } },
    { document: { referrer: 'https://web.telegram.org/app' } },
    { location: { hash: '#tgWebAppData=value' } },
    { location: { search: '?tgWebAppVersion=1' } },
    { sessionStorage: { getItem: () => '1' } },
  ])
    assert.equal(inTelegram(evidence), true)
})

test('countdown never goes negative, polling uses bounded exponential backoff', () => {
  assert.equal(remainingTime(60_001), '01:01')
  assert.equal(remainingTime(599_300), '10:00')
  assert.equal(remainingTime(-5000), '00:00')
  assert.deepEqual([0, 1, 2, 3, 20].map(pollDelay), [15_000, 30_000, 60_000, 120_000, 120_000])
})
