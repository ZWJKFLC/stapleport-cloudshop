import assert from 'node:assert/strict'
import test from 'node:test'
import { launchChecklist } from '../public/admin/launch.js'
import { overview } from '../public/admin/overview.js'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, proof, purchase, store } from './shop-fixture.js'

function browser(t) {
  const copied = []
  globalThis.Node = Element
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelector: () => null,
  }
  globalThis.location = new URL('https://store.example/admin?token=private#overview')
  navigator.clipboard = { writeText: (text) => copied.push(text) }
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected request'))
  t.after(() => {
    delete globalThis.Node
    delete globalThis.document
    delete globalThis.location
    delete navigator.clipboard
    assert.equal(fetch.mock.callCount(), 0)
  })
  return copied
}

const link = (view, name) => view.querySelectorAll('a').find((node) => node.textContent === name)
const copy = (view) => view.querySelectorAll('button').find((node) => node.textContent === '复制商品链接')
const product = { id: 'p_example', active: true, stock: 2, source: 'local', name: '小册', price: '5' }
const show = (products, options = {}) =>
  launchChecklist({ data: { shop: merchant(), stats: { delivered: 0 }, orders: [], products, ...options } })

test('an empty shop links to settings, explicit checks and three stock routes without claiming success', (t) => {
  browser(t)
  const view = show([])
  assert.match(view.textContent, /BSC 收款地址/)
  const multi = show([], { shop: { ...merchant(), markets: [{ network: 'BSC' }, { network: 'Base' }] } })
  assert.match(multi.textContent, /已启用的收款网络、币种和收款地址.*自检收款通道与定时任务/)
  assert.doesNotMatch(multi.textContent, /BSC 收款地址/)
  assert.deepEqual(view.querySelectorAll('a').map((a) => a.attrs.href), [
    '#settings', '#settings/checks', '#products/new', '#products/migration', '#suppliers',
  ])
  assert.doesNotMatch(view.textContent, /已通过|各项检查正常|已核对|有商品可购|复制商品链接/)
  assert.equal(link(view, '预览商品页'), undefined)
  assert.equal(launchChecklist({ demo: true, data: { shop: merchant() } }), null)
  assert.equal(show([], { shop: null }), null)
})

test('unlisted, sold out, zero capacity and blocked sources lead to the appropriate correction', (t) => {
  browser(t)
  for (const [patch, note, target] of [
    [{ active: false }, /待上架/, '#products/bulk?status=inactive'],
    [{ stock: 0 }, /库存已售罄/, '#products/p_example/stock'],
    [{ stock: 0, fulfillment: 'manual' }, /可接单量为零/, '#products/p_example'],
    [{ source: 'dujiao', stock: 0 }, /上游库存已售罄/, '#products/p_example'],
    [{ source: 'peer', stock: null, stockIssue: 'price_changed' }, /上游异常.*重新导入/, '#products/p_example'],
    [{ source: 'dujiao', stock: 500, stockIssue: 'insufficient_balance' }, /上游异常.*余额不足/, '#products/p_example'],
    [{ source: 'peer', stockIssue: 'PRIVATE-SOURCE' }, /上游异常.*待核查/, '#products/p_example'],
  ]) {
    const view = show([{ ...product, ...patch }])
    assert.match(view.textContent, note)
    assert.doesNotMatch(view.textContent, /PRIVATE-/)
    assert.ok(view.querySelectorAll('a').some((a) => a.attrs.href === target))
    assert.equal(link(view, '预览商品页'), undefined)
    assert.equal(copy(view), undefined)
  }
  const paused = show([product], { shop: merchant({ open: false }) })
  assert.match(paused.textContent, /暂停接单/)
  assert.equal(link(paused, '设置营业状态').attrs.href, '#settings')
  assert.equal(copy(paused), undefined)
  assert.equal(link(paused, '预览商品页'), undefined)
})

test('share the first purchasable variant only and never include private or admin data', async (t) => {
  const copied = browser(t)
  const manual = {
    ...product, id: 'p_art', name: '<script>art</script>', variant: '月版', stock: null, fulfillment: 'manual',
    instructions: 'PRIVATE-GUIDE', codes: ['PRIVATE-CODE'], migrationSku: 'PRIVATE-SKU', prompt: 'PRIVATE-PROMPT',
  }
  const view = show([
    { ...product, id: '../admin' },
    { ...product, active: false },
    { ...product, stock: 0 },
    { ...product, source: 'peer', stockIssue: 'price_changed', cost: 'PRIVATE-COST' },
    manual,
    product,
  ])
  assert.match(view.textContent, /<script>art<\/script> · 月版.*不限接单量/)
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE-|token=private|0x[a-f0-9]{40}/)
  assert.equal(view.querySelectorAll('script').length, 0)
  const preview = link(view, '预览商品页')
  assert.equal(preview.attrs.href, '/p/p_art')
  assert.equal(preview.attrs.target, '_blank')
  assert.equal(preview.attrs.rel, 'noopener noreferrer')
  await copy(view).events.click()
  assert.deepEqual(copied, ['https://store.example/p/p_art'])
  const supplier = show([{ ...product, source: 'dujiao', stock: null }])
  assert.equal(link(supplier, '预览商品页').attrs.href, '/p/p_example')
  assert.match(supplier.textContent, /上游供货/)
  assert.match(show([{ ...manual, stock: 3 }]).textContent, /人工交付 · 可接 3 单/)
})

test('a pending retail order changes the trial instructions while deposits and expired orders do not', (t) => {
  browser(t)
  const orders = [{ source: 'deposit', state: 'pending' }, { source: 'local', state: 'expired' }]
  const trial = show([product], { orders })
  assert.match(trial.textContent, /试单需真实付款/)
  assert.equal(link(trial, '核对首单'), undefined)
  const pending = show([product], { orders: [...orders, { source: 'local', state: 'review' }] })
  assert.doesNotMatch(pending.textContent, /试单需真实付款/)
  assert.equal(link(pending, '核对首单').attrs.href, '#orders')
  assert.equal(link(pending, '预览商品页').attrs.href, '/p/p_example')
})

test('the dashboard follows a real local listing, reservation and simulated first delivery', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  browser(t)
  const open = async () => overview({ data: await s.dash() })
  const empty = await open()
  assert.equal(empty.querySelectorAll('a').filter((a) => a.textContent === '添加商品').length, 1)
  const { id } = await s.admin('product', local())
  const ready = (await open()).querySelector('.launch')
  const path = link(ready, '预览商品页').attrs.href
  assert.equal(path, '/p/' + id)
  assert.equal((await s.request(path)).status, 200)
  assert.equal((await s.dash()).orders.length, 0)
  const pending = await s.order(proof(), purchase(id))
  const reserved = (await open()).querySelector('.launch')
  assert.equal(link(reserved, '核对首单').attrs.href, '#orders')
  assert.equal(copy(reserved), undefined)
  s.sim.step()
  s.sim.fund(pending.address)
  await s.tick()
  const completed = await open()
  assert.equal((await s.dash()).stats.delivered, 1)
  assert.equal(completed.querySelector('.launch'), undefined)
  assert.ok(completed.querySelector('.sales'))
})
