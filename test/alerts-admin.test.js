import assert from 'node:assert/strict'
import test from 'node:test'
import { alertChoices, alertSettings } from '../public/admin/alerts.js'
import { telegramStatus } from '../public/admin/telegram.js'

const revision = 'a'.repeat(32)
const choices = { revision, stock: false, threshold: 5, paid: false, delivered: false, tickets: false }
const initial = { ...choices, lastSentAt: null, retryAt: null }

function form(values) {
  const namedItem = (key) => ({ value: String(values[key]), checked: !!values[key] })
  return { elements: { namedItem } }
}

test('the admin accepts only well-formed alert settings and discards unrecognized fields', () => {
  const alerts = { ...initial, token: 'private', chat_id: '123', url: 'https://other.example/' }
  assert.deepEqual(alertSettings(alerts), initial)
  const state = telegramStatus({ stage: 'bound', configured: true, ownerId: '123', alerts })
  assert.equal(state.alerts, undefined)
  const valid = { ...initial, threshold: 0, lastSentAt: 1800000000, retryAt: 1800000900 }
  assert.deepEqual(alertSettings(valid), valid)
  for (const invalid of [
    { revision: revision + '?' }, { revision: undefined }, { stock: 1 }, { paid: null },
    { tickets: 'false' }, { delivered: undefined }, { threshold: '9' }, { threshold: -1 },
    { threshold: 1000 }, { threshold: 2.5 }, { lastSentAt: 0 }, { retryAt: 1800000900000 },
  ]) assert.throws(() => alertSettings({ ...initial, ...invalid }), { code: 'unavailable' })
  assert.throws(() => alertSettings(null), { code: 'unavailable' })
})

test('the form submits explicit choices, ignores disabled input and cannot override its revision', () => {
  const values = { ...choices, threshold: 'invalid', revision: 'changed', chat_id: '123', url: '/admin' }
  assert.deepEqual(alertChoices(form(values), initial), choices)
  const on = { ...values, stock: true, paid: true, tickets: true }
  for (const threshold of ['0', '1', '999']) {
    assert.deepEqual(alertChoices(form({ ...on, threshold }), initial), {
      ...choices, stock: true, paid: true, tickets: true, threshold: Number(threshold),
    })
  }
  for (const threshold of ['', ' ', '-1', '1000', '1e2', '1.5', '0x0']) {
    assert.throws(() => alertChoices(form({ ...on, threshold }), initial), { code: 'bad_request' })
  }
})
