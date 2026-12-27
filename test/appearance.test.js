import test from 'node:test'
import assert from 'node:assert/strict'
import { error, local, merchant, store } from './shop-fixture.js'

test('preset theme persists separately across shop edits and applies before JavaScript on public and private pages', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const view = () => s.admin('appearance')
  assert.deepEqual(await view(), { version: 0, theme: 'night' })
  assert.deepEqual(await s.admin('appearance', { theme: 'paper', version: 0 }), { ok: true, version: 1 })
  await s.admin('shop', merchant({ name: '新书店' }))
  await s.admin('articles', {
    slug: 'first', title: '第一步', kind: 'guide', summary: '确认商品', body: '确认商品数量和规格', published: true,
  })
  for (const path of ['/', '/p/' + id, '/basket', '/orders', '/order/o_example', '/help/', '/help/first']) {
    const res = await s.request(path)
    assert.equal(res.status, 200, path)
    const page = await res.text()
    assert.match(page, /<html lang="zh-Hans" data-theme="paper">/)
    assert.match(page, /<meta name="color-scheme" content="light">/)
    if (path === '/' || path === '/p/' + id) assert.match(page, /"theme":"paper"/)
    if (['/orders', '/basket', '/order/o_example'].includes(path)) {
      assert.match(res.headers.get('x-robots-tag'), /noindex/)
      assert(!page.includes('新书店'))
    }
  }
  for (const p of ['/api/shop', '/api/shop?summary=1']) assert.equal((await s.data(p)).shop.theme, 'paper')
  for (const p of ['/team', '/admin']) assert.doesNotMatch(await (await s.request(p)).text(), /data-theme|新书店/)
  assert.deepEqual(await view(), { version: 1, theme: 'paper' })
  await s.admin('appearance', { theme: 'plum', version: 1 })
  const page = await (await s.request('/')).text()
  assert.match(page, /data-theme="plum"/)
  assert.match(page, /<meta name="color-scheme" content="dark">/)
})

test('theme updates authenticate, guard competing edits and reject arbitrary markup, CSS and URLs', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const route = '/api/admin/appearance'
  await error(s.request(route), 401, 'unauthorized')
  await error(s.request(route, { theme: 'plum', version: 0 }), 401, 'unauthorized')
  for (const theme of ['PAPER', 'light', '#fff', 'url(https://store.example)', '"><main>', false, null]) {
    await error(s.request(route, { theme, version: 0 }, 'admin'), 400, 'bad_request')
  }
  const result = await Promise.all(['plum', 'paper'].map((theme) => s.request(route, { theme, version: 0 }, 'admin')))
  assert.deepEqual(result.map((res) => res.status).sort(), [200, 409])
  assert.equal((await s.admin('appearance')).version, 1)
})
