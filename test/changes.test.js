import assert from 'node:assert/strict'
import test from 'node:test'
import { all, one } from '../src/basic.js'
import { error, local, merchant, proof, purchase, store, treasury } from './shop-fixture.js'
import { fakeTelegram, linkBot } from './telegram-fixture.js'

const events = async (s, query = '') => (await s.admin('changes' + query)).entries
const names = (rows) => rows.map((e) => e.event)
const route = '/api/admin/changes'

test('store history is for owners only and never stores private payloads, payment addresses or session ids', async (t) => {
  const s = await store(t)
  await s.open(merchant({ firstProduct: local() }))
  await error(s.request(route), 401, 'unauthorized')
  await error(s.request(route, {}, 'admin'), 405, 'method_not_allowed')
  for (const suffix of ['?area=', '?area=staff', '?area=shop&area=shop', '?other=x', '?cursor=00', '?cursor=-2',
    '?cursor=1&cursor=2', '?cursor=9007199254740992', '?cursor=1.5', '?area=shop&cursor=3&more=1']) {
    await error(s.request(route + suffix, undefined, 'admin'), 400, 'bad_request')
  }
  const before = await events(s)
  assert.deepEqual(names(before), ['product', 'open', 'login'])
  await error(s.request('/api/admin/login', { key: 'wrong' }), 403, 'invalid_key')
  const changed = '0x' + '2'.repeat(40)
  await error(s.request('/api/admin/treasury', { treasury: changed, key: 'wrong' }, 'admin'), 403, 'invalid_key')
  await s.admin('shop', merchant())
  assert.deepEqual(await events(s), before)
  await s.admin('treasury', { treasury: changed, key: s.key })
  await s.admin('shop', merchant({ treasury: changed, open: false, paymentMode: 'direct', name: 'New name' }))
  await s.admin('shop', merchant({ treasury: changed, open: true, paymentMode: 'direct', name: 'New name' }))
  await s.admin('appearance', { theme: 'paper', version: 0 })
  await error(s.request('/api/admin/appearance', { theme: 'night', version: 0 }, 'admin'), 409, 'conflict')
  const history = await events(s, '?area=shop')
  assert.deepEqual(names(history).sort(), ['login', 'open', 'pause', 'payment', 'resume', 'settings', 'theme', 'treasury'])
  assert(history.every((e) => Number.isSafeInteger(e.at) && e.at > 0 && e.target === null))
  const stored = JSON.stringify(await all(s.env.DB, 'SELECT * FROM shop_changes'))
  for (const value of [treasury, changed, s.key, s.cookie(), '192.0.2.1', local().codes[0], 'New name', merchant().support])
    assert(!stored.includes(value))
  s.options.demo = true
  await error(s.request(route, undefined, 'admin'), 403, 'demo_only')
})

test('changes are atomic with the writes and bulk stock display records first configuration and subsequent edits', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const db = s.env.DB
  const mutations = [db.prepare('UPDATE products SET price=1000000,active=0'),
    db.prepare('UPDATE products SET stock=-1')]
  await assert.rejects(db.batch(mutations))
  const list = () => events(s, '?area=catalog')
  assert.deepEqual(names(await list()), ['product'])
  assert.equal((await s.dash()).products[0].price, '5.25')
  for (const stockDisplay of ['hidden', 'hidden', 'range']) {
    const { version } = (await s.dash()).products[0]
    const body = { action: 'stockDisplay', stockDisplay, items: [{ id, version }] }
    await s.admin('products/bulk', body)
    await error(s.request('/api/admin/products/bulk', body, 'admin'), 409, 'conflict')
  }
  const { version } = (await s.dash()).products[0]
  await s.admin('products/bulk', { action: 'price', items: [{ id, version, price: '8' }] })
  await s.admin('product', local({ id, codes: [], active: false, price: '8', wholesale: '2' }))
  const list1 = await list()
  assert.deepEqual(names(list1).sort(), ['price', 'product', 'stock_display', 'stock_display', 'unpublish', 'wholesale'])
  assert(list1.every((entry) => entry.target === id && entry.area === 'catalog'))
})

test('promotion and partner logs contain internal identifiers only and buyer actions leave them unchanged', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const partner = await s.admin('dealer', { name: 'DealerAlpha', kind: 'dujiao' })
  for (const active of [false, true]) await s.admin('dealers/' + partner.id + '/status', { active })
  const ds = await events(s, '?area=partners')
  assert.deepEqual(names(ds), ['dealer_enable', 'dealer_disable', 'dealer'])
  assert(ds.every((e) => e.target === partner.id))
  const terms = { code: 'PROMOTEST', discount: '0.5', limit: 2 }
  for (const active of [true, false, true]) await s.admin('coupon', { ...terms, active })
  const { id: referral } = await s.admin('referrals', { name: 'AlphaLink', percent: '3', active: true })
  const promos = await events(s, '?area=promotion')
  assert.deepEqual(names(promos), ['referral', 'coupon_enable', 'coupon_disable', 'coupon'])
  assert.equal(promos[0].target, referral)
  const before = await events(s)
  const buyer = proof()
  await s.order(buyer, purchase(id, { coupon: terms.code, referral }))
  assert.deepEqual(await events(s), before)
  const log = JSON.stringify(await all(s.env.DB, 'SELECT * FROM shop_changes'))
  for (const value of [partner.key, partner.secret, terms.code, 'DealerAlpha', 'AlphaLink', buyer]) assert(!log.includes(value))
})

test('pairing and disconnect record no chat or bot identity', async (t) => {
  const tg = fakeTelegram()
  const s = await store(t, { env: { TELEGRAM_BOT_TOKEN: tg.token }, options: { telegramFetch: tg.fetch } })
  await s.login()
  await linkBot(s, tg)
  await s.admin('telegram/disconnect', { key: s.key })
  const entries = await events(s)
  assert.deepEqual(names(entries), ['bot_unlink', 'bot_link', 'login'])
  assert(entries.every((e) => e.target === null))
})

test('the latest thousand changes are retained and cursor navigation tolerates new writes', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const db = s.env.DB
  const toggle = db.prepare('UPDATE shop SET open=1-open')
  for (let i = 0; i < 11; i++) await db.batch(Array(100).fill(toggle))
  assert.equal((await one(db, 'SELECT COUNT(*) AS n FROM shop_changes')).n, 1000)
  const first = await s.admin('changes?area=shop')
  assert.equal(first.entries.length, 30)
  assert.equal(first.next, String(first.entries.at(-1).id))
  await toggle.run()
  const second = await s.admin('changes?area=shop&cursor=' + first.next)
  assert.equal(second.entries[0].id, first.entries.at(-1).id - 1)
  const last = await s.admin('changes?cursor=110')
  assert.equal(last.next, null)
  assert.equal(last.entries.at(-1).id, 104)
  assert.deepEqual(await s.admin('changes?area=catalog'), { entries: [], next: null })
})
