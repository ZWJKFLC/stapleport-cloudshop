import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareSigner } from '../scripts/prepare-sweep.mjs'
import { sweepConfiguration } from '../scripts/setup-sweep.mjs'

function fixture(shop = 'small-shop-1') {
  const { vars, ...spec } = sweepConfiguration(['--shop', shop, '--treasury', '0x' + '1a'.repeat(20)])
  spec.build = { command: 'node scripts/prepare-sweep.mjs --check' }
  const { services, ...initial } = spec
  return { spec, initial }
}

test('the private deployment button derives only the matching service and can be rebuilt', () => {
  for (const shop of ['a', 'small-shop-1', 'shop-sweep', 'a'.repeat(57)]) {
    const { spec, initial } = fixture(shop)
    assert.throws(() => prepareSigner(initial, true))
    const { config, configured } = prepareSigner(initial)
    assert.equal(configured, false)
    assert.deepEqual(config, spec)
    assert.deepEqual(config.services, [{ binding: 'SHOP_QUEUE', service: shop, entrypoint: 'MerchantQueue' }])
    assert.deepEqual(prepareSigner(config, true), { config, configured: true })
    assert.deepEqual(prepareSigner(config), { config, configured: true })
    assert.equal(config.workers_dev, false)
    assert.equal(config.preview_urls, false)
    assert.equal(config.observability.enabled, false)
    assert.equal(config.vars, undefined)
  }
})

test('the signer build rejects ambiguous names, extra bindings, public routes and mismatched shops', () => {
  const { spec, initial } = fixture()
  for (const name of ['cloudshop-private', 'shop', '-sweep', 'a--sweep', '-a-sweep',
    'a'.repeat(58) + '-sweep', 'shop-SWEEP', 'shop-sweep\n', 'shop/sweep', 'shop.example-sweep', null]) {
    assert.throws(() => prepareSigner({ ...initial, name }))
  }
  for (const change of [
    { main: 'src/worker.js' }, { workers_dev: true }, { preview_urls: true }, { routes: ['example.test/*'] },
    { services: fixture('other').spec.services }, { services: [] }, { triggers: { crons: [] } },
    { vars: { UNEXPECTED: true } }, { observability: { enabled: true } }, { migrations: [] },
    { durable_objects: undefined }, { build: undefined },
  ]) assert.throws(() => prepareSigner({ ...spec, ...change }))
})
