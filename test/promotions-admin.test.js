import assert from 'node:assert/strict'
import test from 'node:test'
import { couponStatus, disabledTiers, localTime, tierSchedule } from '../public/admin/promotions.js'

test('coupon status uses inclusive start, exclusive end and reserved slots', () => {
  const coupon = { active: true, startsAt: 10, endsAt: 20, used: 1, limit: 2 }
  assert.equal(couponStatus(coupon, 9), '未开始')
  assert.equal(couponStatus(coupon, 10), '已启用')
  assert.equal(couponStatus(coupon, 20), '已结束')
  assert.equal(couponStatus({ ...coupon, used: 2 }, 19), '已用完')
  assert.equal(couponStatus({ ...coupon, active: false }, 19), '已停用')
  assert.equal(couponStatus({ active: true, limit: 1, used: 0 }, 0), '已启用')
})

test('coupon editor preserves local date, seconds and milliseconds', () => {
  assert.equal(localTime(null), '')
  assert.equal(localTime(undefined), '')
  const start = new Date(2031, 2, 14, 7, 30).getTime()
  assert.equal(localTime(start), '2031-03-14T07:30')
  for (const value of [0, start, start + 52000, start + 18010, start + 9])
    assert.equal(new Date(localTime(value)).getTime(), value)
})

test('sparse tier entries become descending prices and only invalidated tiers are retired', () => {
  const slots = ['4', '', '3.000001', '0.2']
  const tiers = tierSchedule('4.000001', slots)
  assert.deepEqual(tiers, [
    { quantity: 2, price: '4' },
    { quantity: 4, price: '3.000001' },
    { quantity: 5, price: '0.2' },
  ])
  assert.deepEqual(disabledTiers(tiers, '4.000001', 5), [])
  assert.deepEqual(disabledTiers(tiers, '4.00', 4), [tiers[0], tiers[2]])
  assert.deepEqual(disabledTiers(undefined, '4', 4), [])
  assert.deepEqual(tierSchedule('2', ['', '']), [])
  for (const values of [['1.0000001'], ['2'], ['0.499999'], ['1', '1'], ['1', '', '1.1'], Array(10).fill('').with(9, '1')])
    assert.throws(() => tierSchedule('2', values))
})
