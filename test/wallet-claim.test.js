import test from 'node:test'
import assert from 'node:assert/strict'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { parseSiweMessage } from 'viem/siwe'
import { one, run } from '../src/basic.js'
import { initialize } from '../src/quick.js'
import { walletClaim } from '../src/wallet-claim.js'
import { handle } from '../src/index.js'
import { error, store } from './shop-fixture.js'
import { fakeTelegram } from './telegram-fixture.js'

function account() {
  return privateKeyToAccount(generatePrivateKey())
}

async function setup(t, mode = 'wallet') {
  const owner = account()
  const address = owner.address
  const env = {
    TELEGRAM_BOT_TOKEN: fakeTelegram().token,
    SHOP_TREASURY: mode === 'wallet' ? 'eoa:' + address : address,
  }
  const shop = await store(t, { env, options: { quick: true, walletClaim } })
  const db = shop.env.DB
  const ctx = { db, env: shop.env, clock: shop.sim.clock }
  await initialize(ctx)
  const record = () => one(db, 'SELECT * FROM shop_activation')
  const challenge = async (forAddress = address) => {
    const response = await shop.request('/api/admin/wallet/challenge', { address: forAddress })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /no-store/)
    const header = response.headers.get('set-cookie')
    assert.match(header, /^__Host-shop-wallet=\d{13}\.[a-f0-9]{32}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=300$/)
    const { message, expires } = await response.json()
    return { message, expires, cookie: header.split(';')[0] }
  }
  const claim = (signature, cookie, forAddress = address) =>
    shop.request('/api/admin/wallet/claim', { address: forAddress, signature }, null, { cookie })
  return { shop, db, ctx, owner, address, record, challenge, claim }
}

test('a new store can explicitly elect one self-managed EOA to claim once without a transaction', async (t) => {
  const { shop, owner, address, record, challenge, claim } = await setup(t)
  const state = await shop.admin('activation')
  assert.deepEqual(state, { stage: 'claim', wallet: true })
  const first = await record()
  assert.ok(first.wallet_tag)
  const { message, cookie, expires } = await challenge()
  const parsed = parseSiweMessage(message)
  assert.equal(parsed.domain, new URL(shop.origin).host)
  assert.equal(parsed.uri, shop.origin + '/admin')
  assert.equal(parsed.chainId, 56)
  assert.equal(parsed.address, address)
  assert.equal(parsed.version, '1')
  assert.match(parsed.statement, /Claim administrator access/)
  assert.equal(parsed.issuedAt.getTime(), shop.sim.clock())
  assert.equal(parsed.expirationTime.getTime(), expires)
  assert.equal(expires - shop.sim.clock(), 300000)
  assert.match(parsed.nonce, /^[a-f0-9]{64}$/)
  for (const value of [shop.key, first.activation_code, shop.env.SHOP_KEY, shop.env.TELEGRAM_BOT_TOKEN, cookie]) {
    assert.ok(!message.includes(value))
  }
  const signature = await owner.signMessage({ message })
  const response = await claim(signature, cookie)
  assert.deepEqual(await response.json(), { ok: true, key: shop.key })
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal((await record()).activation_code, null)
  assert.equal((await record()).wallet_tag, null)
  assert.deepEqual(await shop.admin('activation'), { stage: 'active' })
  await error(claim(signature, cookie), 409, 'activation_unavailable')
  await error(shop.request('/api/admin/activate', { code: first.activation_code }), 403, 'invalid_activation')
  await shop.login()
  assert.equal((await shop.dash()).shop.treasury, address.toLowerCase())
  assert.equal((await shop.dash()).shop.paymentMode, null)
  await shop.admin('payment-mode', { paymentMode: 'direct' })
  assert.equal((await shop.dash()).shop.paymentMode, 'direct')
})

test('the wallet and Data Studio share exactly one claim, also under concurrency', async (t) => {
  const { shop, owner, record, challenge, claim } = await setup(t)
  const { message, cookie } = await challenge()
  const signature = await owner.signMessage({ message })
  const { activation_code: code } = await record()
  const requests = await Promise.all([
    claim(signature, cookie), shop.request('/api/admin/activate', { code }), claim(signature, cookie),
  ])
  assert.equal(requests.filter((r) => r.ok).length, 1)
  assert.deepEqual(await requests.find((r) => r.ok).json(), { ok: true, key: shop.key })
  assert.deepEqual({ ...await record() }, { id: 1, activation_code: null, wallet_tag: null, demo: 0 })
})

test('plain wallets and upgrades retain Cloudflare-only claims, including legacy tables without wallet_tag', async (t) => {
  const { shop, db, ctx, record, address } = await setup(t, 'plain')
  const request = () => shop.request('/api/admin/wallet/challenge', { address })
  assert.deepEqual(await shop.admin('activation'), { stage: 'claim' })
  await error(request(), 409, 'activation_unavailable')
  await run(db, 'DROP TRIGGER end_wallet_claim')
  await run(db, 'ALTER TABLE shop_activation DROP COLUMN wallet_tag')
  ctx.env.SHOP_TREASURY = 'eoa:' + address
  await initialize(ctx)
  assert.deepEqual(await shop.admin('activation'), { stage: 'claim' })
  await error(request(), 409, 'activation_unavailable')
  const { activation_code: code } = await record()
  assert.equal((await shop.admin('activate', { code })).key, shop.key)
})

test('a pending wallet request does not survive a Cloudflare recovery code, a payout change or a new store', async (t) => {
  const { shop, db, owner, record, challenge, claim } = await setup(t)
  const { message, cookie } = await challenge()
  const signature = await owner.signMessage({ message })
  const second = await setup(t)
  await error(second.claim(signature, cookie), 403, 'wallet_mismatch')
  const initial = await record()
  await run(db, 'UPDATE shop SET treasury=? WHERE id=1', account().address.toLowerCase())
  await error(claim(signature, cookie), 409, 'activation_unavailable')
  await run(db, 'UPDATE shop SET treasury=? WHERE id=1', owner.address.toLowerCase())
  await run(db, "UPDATE shop_activation SET activation_code='claim_'||lower(hex(randomblob(32))) WHERE id=1")
  const newState = await record()
  assert.equal(newState.wallet_tag, null)
  assert.notEqual(initial.activation_code, newState.activation_code)
  await error(claim(signature, cookie), 409, 'activation_unavailable')
  assert.deepEqual(await shop.admin('activation'), { stage: 'claim' })
  assert.equal((await shop.admin('activate', { code: newState.activation_code })).key, shop.key)
})

test('a challenge is bound to the browser cookie, shop origin, owner, and a five minute time window', async (t) => {
  const { shop, owner, address, challenge, claim } = await setup(t)
  const other = account()
  const guest = await challenge(other.address)
  assert.ok(!guest.message.toLowerCase().includes(address.toLowerCase()))
  await error(claim(await other.signMessage({ message: guest.message }), guest.cookie, other.address), 403, 'wallet_mismatch')
  const { message, cookie } = await challenge()
  const signature = await owner.signMessage({ message })
  await error(claim(signature, ''), 403, 'wallet_expired')
  await error(claim(signature, (await challenge()).cookie), 403, 'wallet_mismatch')
  await error(claim('0x' + '0'.repeat(130), cookie), 403, 'wallet_mismatch')
  await error(claim(signature, cookie, other.address), 403, 'wallet_mismatch')
  await error(claim(await other.signMessage({ message }), cookie), 403, 'wallet_mismatch')
  const origin = 'https://other.example'
  await error(shop.request('/api/admin/wallet/challenge', { address }, null, { origin }), 403, 'forbidden')
  await error(shop.send(new Request(origin + '/api/admin/wallet/claim', {
    method: 'POST', headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ address, signature }),
  })), 403, 'wallet_mismatch')
  shop.sim.step(300000)
  await error(claim(signature, cookie), 403, 'wallet_expired')
  assert.deepEqual(await shop.admin('activation'), { stage: 'claim', wallet: true })
  for (const opts of [{ quick: false }, { quick: true }, { quick: true, demo: true, walletClaim }]) {
    const req = new Request(shop.origin + '/api/admin/wallet/challenge', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: shop.origin },
      body: JSON.stringify({ address }),
    })
    const response = await handle(req, shop.env, opts)
    assert.equal(response.status, opts.demo ? 403 : 409)
  }
})
