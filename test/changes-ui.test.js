import test from 'node:test'
import assert from 'node:assert/strict'
import { changesPage } from '../public/admin/changes.js'
import { timestamp } from '../public/admin/values.js'
import { Element } from './basket-browser-fixture.js'

const at = Date.UTC(2026, 11, 27, 8, 30, 12)
const target = (prefix) => prefix + '_' + 'e1'.repeat(16)
const login = { id: 9, at, area: 'shop', event: 'login', target: null }
const product = { ...login, area: 'catalog', event: 'product', target: target('p') }
const page = (entries, next = null) => ({ entries, next })

class Control extends Element {
  classList = { add() {}, remove() {} }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  click() {
    return this.events.click({ currentTarget: this })
  }
}

function browser(t, ...responses) {
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ Node: Control, document })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    const response = responses.shift()
    return response instanceof Response ? response : Response.json(response)
  })
  return { calls, draw: (query) => changesPage({ params: new URLSearchParams(query) }) }
}

test('the owner sees all change types, local times and only the approved internal references', async (t) => {
  const rows = [
    ['shop', null, 'login open settings resume pause treasury payment bot_link bot_unlink theme'],
    ['catalog', 'p', 'product publish unpublish price wholesale cost stock_display'],
    ['partners', 's', 'supplier'],
    ['partners', 'd', 'dealer dealer_enable dealer_disable'],
    ['promotion', null, 'coupon coupon_enable coupon_disable loyalty'],
    ['promotion', 'p', 'sale'],
    ['promotion', 'r', 'referral'],
  ].flatMap(([area, prefix, events]) => events.split(' ').map((event) => ({
    at, area, event, target: prefix && target(prefix),
    ip: '192.0.2.1', old: 'secret-before', new: 'secret-after', key: 'private-key',
  })))
  const { calls, draw } = browser(t, page(rows.map((row, i) => ({ ...row, id: rows.length - i }))))
  const view = await draw()
  assert.equal(view.querySelector('h1').textContent, '店铺变更记录')
  assert(view.nodes.some((node) => node.attrs.href === '#team' && node.textContent === '返回员工权限'))
  assert.match(view.textContent, /本版起.*1000 条.*仅店主可见/)
  assert.match(view.textContent, /批量操作.*完整审计.*员工权限/)
  assert.match(view.textContent, /不向外发送.*IP 地址或密钥/)
  assert.match(view.textContent, /店主登录后台.*更改收款地址.*调整零售价.*接入供应商.*启用优惠券.*修改推广渠道/)
  assert.doesNotMatch(view.textContent, /192\.0\.2|secret-|private-key/)
  const items = view.querySelectorAll('li')
  assert.equal(items.length, 27)
  assert.equal(new Set(items.map((item) => item.querySelector('strong').textContent)).size, rows.length)
  for (const [i, item] of items.entries()) {
    assert.equal(item.querySelector('bdi')?.textContent ?? null, rows[i].target)
    assert.equal(item.querySelector('time').attrs.datetime, new Date(at).toISOString())
    assert.equal(item.querySelector('time').textContent, timestamp(at) + ':12')
  }
  assert(!view.querySelector('button'))
  assert(!view.querySelector('form'))
  assert(view.querySelectorAll('a').every((node) => node.attrs.href.startsWith('#team')))
  assert.equal(calls.length, 1)
  const [[url, options]] = calls
  assert.equal(url, '/api/admin/changes')
  assert.equal(options.method, 'GET')
  assert.equal(options.body, undefined)
  assert.equal(options.credentials, 'same-origin')
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.redirect, 'error')
  assert.equal(options.cache, 'no-store')
})

test('category links preserve the chosen filter, drop stale cursors and handle empty results', async (t) => {
  const choices = ['', 'shop', 'catalog', 'partners', 'promotion']
  const { calls, draw } = browser(t, ...choices.map(() => page([])))
  const queries = choices.map((area) => area ? '?area=' + area : '')
  for (const query of queries) {
    const view = await draw((query || '?area=unknown') + '&cursor=147&key=ignored')
    const links = view.querySelector('nav').querySelectorAll('a')
    assert.deepEqual(links.map((a) => a.attrs.href), queries.map((q) => '#team/changes' + q))
    const current = links.filter((a) => a.attrs['aria-current'])
    assert.equal(current.length, 1)
    assert.equal(current[0].attrs.href, '#team/changes' + query)
    assert.match(view.textContent, /暂无变更记录/)
    assert(!view.querySelector('button'))
  }
  assert.deepEqual(calls.map(([url]) => url), queries.map((query) => '/api/admin/changes' + query))
})

test('load more runs once, retains prior rows on errors and retries from the same cursor', async (t) => {
  const older = { ...product, id: 8, event: 'price' }
  const oldest = { ...product, id: 7, event: 'publish' }
  const { calls, draw } = browser(t,
    page([product], '9'),
    new Response(null, { status: 503 }),
    page([older, { ...oldest, target: 'not-a-product' }]),
    page([older], '8'),
    page([oldest]),
  )
  const view = await draw('area=catalog')
  const button = () => view.querySelector('button')
  assert.equal(button().textContent, '加载更多')
  const first = button()
  const pending = first.click()
  assert.equal(first.disabled, true)
  await first.click()
  await pending
  assert.equal(calls.length, 2)
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(view.querySelectorAll('li').length, 1)
    assert.equal(button().textContent, '重试')
    assert.match(view.textContent, /新增商品.*暂时无法读取/)
    assert.doesNotMatch(view.textContent, /调整零售价|not-a-product/)
    await button().click()
  }
  assert.equal(button().textContent, '加载更多')
  await button().click()
  assert(!button())
  assert.match(view.textContent, /新增商品.*调整零售价.*上架商品.*已显示 3 条/)
  assert.doesNotMatch(view.textContent, /暂时无法读取/)
  const url = '/api/admin/changes?area=catalog'
  assert.deepEqual(calls.map(([path]) => path), [url, ...Array(3).fill(url + '&cursor=9'), url + '&cursor=8'])
})

test('demo skips the feed and a failed first page can recover without reloading the dashboard', async (t) => {
  const { calls, draw } = browser(t, new Response('offline'), page([login]))
  const demo = await changesPage({ demo: true })
  assert.match(demo.textContent, /演示店/)
  assert.equal(calls.length, 0)
  const view = await draw()
  assert.equal(view.querySelector('button').textContent, '重试')
  assert(!view.querySelector('li'))
  await view.querySelector('button').click()
  assert.match(view.textContent, /店主登录后台/)
  assert(!view.querySelector('button'))
  assert.deepEqual(calls.map(([path]) => path), ['/api/admin/changes', '/api/admin/changes'])
})

test('a full unfiltered page cannot append a repeated boundary or a cursor that does not advance', async (t) => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...login, id: 32 - i }))
  const earlier = { ...login, id: 2 }
  const { calls, draw } = browser(t, page(rows, '3'), page([rows.at(-1)]), page([earlier], '3'), page([earlier]))
  const view = await draw()
  for (const action of ['加载更多', '重试', '重试']) {
    assert.equal(view.querySelectorAll('li').length, 30)
    const button = view.querySelector('button')
    assert.equal(button.textContent, action)
    await button.click()
  }
  assert.equal(view.querySelectorAll('li').length, 31)
  assert(!view.querySelector('button'))
  assert.deepEqual(calls.slice(1).map(([url]) => url), Array(3).fill('/api/admin/changes?cursor=3'))
})

test('malformed pages cannot inject labels, targets, repeated records or cursor parameters', async (t) => {
  const invalid = [
    page(null), page([], '1'), page([null]), page([login, login]), page([login, { ...login, id: 10 }]),
    page(Array.from({ length: 31 }, (_, i) => ({ ...login, id: 31 - i }))),
    ...[0, 1, '0', '-1', '01', '4&extra=1', '9007199254740992'].map((next) => page([login], next)),
    ...[
      { id: 0 }, { id: 2.5 }, { at: 'yesterday' }, { at: Number.MAX_SAFE_INTEGER },
      { area: 'partners' }, { event: '<img>' }, { event: 'coupon' }, { target: target('p') },
      { ...product, target: target('d') }, { ...product, target: target('p').toUpperCase() },
      { ...product, target: 'private-key' }, { ...product, target: target('p') + '?extra=1' },
    ].map((fields) => page([{ ...login, ...fields }])),
  ]
  const { calls, draw } = browser(t, ...invalid, page([login]))
  for (let i = 0; i <= invalid.length; i++) {
    const view = await draw(i === invalid.length ? 'area=partners' : '')
    assert.equal(view.querySelector('button').textContent, '重试')
    assert(!view.querySelector('li'))
    assert.doesNotMatch(view.textContent, /private-key|<img>|extra=1/)
  }
  assert.equal(calls.length, invalid.length + 1)
})
