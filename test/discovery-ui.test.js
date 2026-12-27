import test from 'node:test'
import assert from 'node:assert/strict'
import { discoveryPage } from '../public/admin/discovery.js'
import { Element } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'

function browser(t, respond) {
  globalThis.Node = Element
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
  }
  t.after(() => {
    delete globalThis.document
    delete globalThis.Node
  })
  return t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/admin/discovery')
    assert.equal(options.method, 'GET')
    assert.equal(options.mode, 'same-origin')
    assert.equal(options.cache, 'no-store')
    return respond(path)
  })
}

const params = new URLSearchParams()
const select = (view, value) => {
  const field = view.querySelector('select')
  field.value = value
  field.events.change()
}
const find = (view, text, tag = 'a') => view.querySelectorAll(tag).find((node) => node.textContent === text)
const records = (view) => view.querySelectorAll('article')

test('server previews show local public and exact edit destinations while keeping titles as text', async (t) => {
  const s = await store(t)
  const title = '</bdi><script>Title</script>'
  const { id } = await s.open(merchant({ firstProduct: local({ seoTitle: title }) }))
  await s.admin('articles', {
    slug: 'buy-books', kind: 'guide', title: '如何购买', body: '下单后保留付款记录。', published: true,
  })
  browser(t, (path) => s.request(path, undefined, 'admin'))
  const view = await discoveryPage({ params })
  assert.equal(view.querySelector('h1').textContent, '搜索展示')
  assert.match(view.textContent, /未检查公网抓取、搜索收录或 AI 引用/)
  assert.match(view.textContent, /1 件商品 · 1 篇帮助文章 · 4 条站点地图记录/)
  const [home, product, help, article] = records(view)
  assert.equal(find(home, '店铺设置').attrs.href, '#settings')
  assert.equal(find(home, '添加店标').attrs.href, '#media')
  assert.equal(product.querySelector('h3').textContent, title)
  assert.equal(view.querySelectorAll('script').length, 0)
  assert.equal(find(product, '编辑商品').attrs.href, '#products/' + id)
  assert.equal(find(product, '添加商品封面').attrs.href, '#media?target=' + id)
  assert.equal(find(product, '查看公开页').attrs.href, '/p/' + id)
  assert(product.textContent.includes(s.origin + '/p/' + id))
  assert.equal(JSON.parse(product.querySelector('pre').textContent).offers.priceCurrency, 'USDT')
  assert.equal(find(help, '管理文章').attrs.href, '#articles')
  assert.equal(find(article, '编辑文章').attrs.href, '#articles/buy-books')
  assert.equal(find(article, '查看公开页').attrs.href, '/help/buy-books')
  assert.match(article.textContent, /下单后保留付款记录。/)
  assert.equal(find(view, '抓取规则').attrs.href, '/robots.txt')
  assert.equal(find(view, '站点地图').attrs.href, '/sitemap.xml')
  assert.equal(find(view, 'AI 阅读清单').attrs.href, '/llms.txt')
  for (const node of view.querySelectorAll('a')) {
    if (node.attrs.href.startsWith('#')) continue
    assert.equal(new URL(node.attrs.href, s.origin).origin, s.origin)
    assert.equal(node.attrs.target, '_blank')
    assert.equal(node.attrs.rel, 'noopener noreferrer')
  }
})

test('an indexed directory filters and paginates in memory, with recoverable empty results', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  for (let i = 1; i <= 14; i++) {
    await s.admin('product', local({
      name: '卷册 ' + i, rank: i, codes: [], seoTitle: i <= 2 ? '重名手册' : 'Book ' + i,
      description: i <= 5 ? '适合儿童阅读' : '',
    }))
  }
  const request = browser(t, (path) => s.request(path, undefined, 'admin'))
  const view = await discoveryPage({ params: new URLSearchParams('filter=duplicate_title') })
  const heading = (name) => find(view, name, 'button')
  const duplicates = heading('标题重复 2 页')
  assert.equal(duplicates.attrs['aria-pressed'], 'true')
  assert.equal(records(view).length, 2)
  duplicates.events.click()
  assert.equal(duplicates.attrs['aria-pressed'], 'false')
  assert.equal(records(view).length, 6)
  assert.equal(heading('上一页').disabled, true)
  heading('下一页').events.click()
  assert.match(view.textContent, /7–12 \/ 15 页/)
  heading('下一页').events.click()
  assert.equal(records(view).length, 3)
  assert.equal(heading('下一页').disabled, true)
  heading('上一页').events.click()
  assert.equal(records(view).length, 6)
  heading('说明待补充 9 页').events.click()
  assert.match(view.textContent, /1–6 \/ 9 页/)
  select(view, 'product')
  assert.match(view.textContent, /1–6 \/ 14 页/)
  const input = view.querySelector('input')
  input.input('ＢＯＯＫ 14')
  assert.equal(records(view).length, 1)
  input.input('找不到的标题')
  assert.equal(records(view).length, 0)
  heading('清除筛选').events.click()
  assert.equal(input.value, '')
  assert.equal(document.activeElement, input)
  assert.equal(records(view).length, 6)
  assert.equal(request.mock.callCount(), 1)
})

test('directory restrictions, optional help and demo are distinct, with only valid resources linked', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  browser(t, (path) => s.request(path, undefined, 'admin'))
  const empty = await discoveryPage({ params })
  assert.match(empty.textContent, /当前限制暂无上架商品/)
  assert.equal(find(empty, '管理商品').attrs.href, '#products')
  assert(!find(empty, 'AI 阅读清单'))
  await s.admin('product', local())
  const active = await discoveryPage({ params })
  assert.match(active.textContent, /可选建议暂无公开帮助文章/)
  assert.equal(find(active, '管理文章').attrs.href, '#articles')
  await s.admin('shop', merchant({ open: false }))
  const paused = await discoveryPage({ params })
  assert.match(paused.textContent, /当前限制已暂停接单/)
  assert.equal(find(paused, '店铺设置').attrs.href, '#settings')
  assert.equal(records(paused).length, 2)
  s.options.demo = true
  const demo = await discoveryPage({ params })
  assert.match(demo.textContent, /演示店不生成公开目录/)
  assert.equal(records(demo).length, 0)
  assert(!find(demo, 'AI 阅读清单'))
})

test('public links never use untrusted canonical metadata or off-site media', async (t) => {
  const s = await store(t)
  await s.open(merchant({ firstProduct: local() }))
  const report = await s.admin('discovery')
  const page = report.pages[1]
  page.canonical = 'https://other.example'
  page.image = { url: '//other.example/p.png', alt: 'off-site' }
  browser(t, () => Response.json(report))
  const view = await discoveryPage({ params })
  assert.equal(find(records(view)[1], '查看公开页').attrs.href, page.path)
  assert(!find(view, '查看分享图'))
  page.path = '//other.example'
  await assert.rejects(discoveryPage({ params }), { code: 'unavailable' })
})
