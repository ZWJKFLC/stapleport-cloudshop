import test from 'node:test'
import assert from 'node:assert/strict'
import { browser, documentFor, Element } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'
import { getShop } from '../public/store/api.js'
import { catalogRoute } from '../public/store/ui.js'
import { referralId } from '../public/store/referral.js'

const language = 'cloudshop:language'
const source = 'cloudshop:referral:v1'
let visit = 0

async function stock(t) {
  const shop = await store(t)
  const group = 'Desk'
  const firstProduct = local({ group, variant: '标准', rank: 3 })
  const { id } = await shop.open(merchant({ firstProduct }))
  const second = await shop.admin('product', local({ group, variant: '专业', rank: 2, codes: ['PRO'] }))
  const third = await shop.admin('product', local({ group, variant: '其他', codes: ['OTHER'] }))
  const { products } = await shop.dash()
  for (const [pid, variant] of [[id, 'Standard'], [second.id, 'Pro']]) {
    await shop.admin('english', {
      id: pid,
      version: 0,
      productVersion: products.find((p) => p.id === pid).version,
      enabled: true,
      name: 'Workbook',
      category: 'Licences',
      variant,
      description: 'One activation code for ' + variant,
      seoTitle: '',
      seoDescription: '',
    })
  }
  return { shop, id, second: second.id, third: third.id }
}

function storefront(t, shop) {
  const env = browser(t, shop)
  const session = new Map()
  const tab = window
  const updates = []
  const globals = {
    history: {
      state: null,
      replaceState(state, _, address) {
        this.state = state
        if (address) {
          updates.push(String(address))
          location.hash = ''
        }
      },
    },
    sessionStorage: {
      getItem: (key) => session.get(key) ?? null,
      setItem: (key, value) => session.set(key, value),
      removeItem: (key) => session.delete(key),
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  t.after(() => tab.dispatchEvent(new Event('pagehide')))
  async function open(address, alter) {
    tab.dispatchEvent(new Event('pagehide'))
    const url = new URL(address, shop.origin)
    const path = url.pathname
    const response = await shop.request(path)
    assert.equal(response.status, 200, path)
    const html = await response.clone().text()
    const doc = await documentFor({ request: () => response }, path)
    alter?.(doc)
    const app = new Element('div')
    app.dataset = /<div id="app"[^>]* data-bilingual="1"/.test(html) ? { bilingual: '1' } : {}
    app.textContent = 'Server content'
    const mounted = Promise.withResolvers()
    app.replaceChildren = (...nodes) => {
      app.children = nodes
      mounted.resolve()
    }
    document.documentElement = new Element('html')
    document.getElementById = (key) => key === 'app' ? app : doc.getElementById(key)
    Object.assign(location, { origin: url.origin, pathname: path, hash: url.hash, toString: () => url.href })
    await import('../public/store/app.js?english=' + ++visit)
    await mounted.promise
    return app
  }
  return { ...env, open, session, updates }
}

test('bilingual URLs override cached UI language and link only to published English products and options', async (t) => {
  const { shop, id, second, third } = await stock(t)
  const { open, storage, calls } = storefront(t, shop)
  storage.set(language, 'en')
  history.state = { locale: 'en' }
  const home = await open('/')
  assert.equal(document.documentElement.lang, 'zh-CN')
  assert.equal(storage.get(language), 'zh-CN')
  assert.equal(home.querySelector('.language').tag, 'a')
  assert.equal(home.querySelector('.language').attrs.href, '/en/')
  assert.equal(home.querySelector('.language').attrs.hreflang, 'en')
  assert.deepEqual(home.matching('store-product').map((p) => p.attrs.href), [id, second, third].map((pid) => '/p/' + pid))
  history.state = { locale: 'zh-CN' }
  const english = await open('/en/')
  assert.equal(document.documentElement.lang, 'en')
  assert.equal(storage.get(language), 'en')
  assert.equal(english.querySelector('.language').attrs.href, '/')
  assert.equal(english.querySelector('.language').attrs.hreflang, 'zh-Hans')
  assert.equal(english.querySelector('.brand').attrs.href, '/en/')
  assert.equal(english.querySelector('footer').querySelector('a').attrs.href, '/en/')
  assert.equal(english.querySelector('.orders-btn').attrs.href, '/orders')
  assert.equal(english.querySelector('.basket-link').attrs.href, '/basket')
  assert.deepEqual(english.matching('store-product').map((p) => p.attrs.href), [id, second].map((pid) => '/en/p/' + pid))
  assert.doesNotMatch(english.textContent, /工作手册|标准|专业|其他/)
  assert.match(english.textContent, /Merchant support/)
  english.field('search').input('Pro')
  assert.deepEqual(english.matching('store-product').map((p) => p.attrs.href), ['/en/p/' + second])
  const product = await open('/en/p/' + second)
  assert.equal(product.querySelector('.language').attrs.href, '/p/' + second)
  assert.equal(product.querySelector('.back').attrs.href, '/en/')
  assert.equal(product.querySelector('h1').textContent, 'Workbook')
  assert.match(product.textContent, /Choose an option.*Standard.*Pro.*original product name/)
  assert.deepEqual(product.matching('product-variant').map((v) => v.attrs.href), [id, second].map((pid) => '/en/p/' + pid))
  assert.equal(product.matching('product-variant')[1].attrs['aria-current'], 'page')
  const original = await open('/p/' + second)
  assert.equal(original.querySelector('.language').attrs.href, '/en/p/' + second)
  assert.equal(original.querySelector('.back').attrs.href, '/')
  assert.equal(original.matching('product-variant').length, 3)
  assert.doesNotMatch(original.textContent, /original product name/)
  assert.deepEqual(calls, [])
})

test('an English deep link passes the same SKU, amount, revision and referral to checkout and keeps private routes unprefixed', async (t) => {
  const { shop, id } = await stock(t)
  const ref = await shop.admin('referrals', { name: 'Store', percent: '10', active: true })
  const { open, session, storage, calls, pages, updates } = storefront(t, shop)
  const path = '/en/p/' + id
  const product = await open(path + '?campaign=store#ref=' + ref.id)
  assert.deepEqual(updates, [shop.origin + path + '?campaign=store'])
  assert.equal(referralId(), ref.id)
  assert.equal(location.hash, '')
  assert.equal(storage.get(language), 'en')
  assert.equal(product.matching('referral-clear')[0].textContent, 'Clear referral')
  assert.equal(product.matching('web-code-buy')[0].textContent, 'Create order')
  const expiry = session.get(source)
  const version = (await shop.dash()).products.find((p) => p.id === id).version
  await product.submit()
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [
    ['/api/orders', { productId: id, quantity: 1, price: '5.25', expectedAmount: '5.25', version, referral: ref.id }],
  ])
  const order = await shop.lookup(calls[0].proof)
  assert.equal(order.name, local().name)
  assert.deepEqual(pages, ['/order/' + order.id])
  const orders = await open('/orders')
  assert.equal(document.title, 'My orders')
  assert.equal(orders.querySelector('h1').textContent, 'Orders on this browser')
  assert.equal(orders.querySelector('.order-link').attrs.href, pages[0])
  assert.ok(orders.textContent.includes(local().name))
  assert.equal(orders.querySelector('.language').tag, 'button')
  const cart = await open('/basket')
  assert.equal(document.title, 'Cart')
  assert.equal(cart.querySelector('h1').textContent, 'Cart')
  assert.equal(cart.querySelector('.language').tag, 'button')
  assert.equal(session.get(source), expiry)
  assert.deepEqual(calls.map((c) => c.path), ['/api/orders', '/api/shop', '/api/shop'])
})

test('English home referrals survive language switches while untranslated products retain the original locale button', async (t) => {
  const { shop, third } = await stock(t)
  const { open, session, storage, calls } = storefront(t, shop)
  const ref = 'r_' + '1'.repeat(32)
  const home = await open('/en/#ref=' + ref)
  assert.equal(referralId(), ref)
  const expiry = session.get(source)
  const chinese = await open(home.querySelector('.language').attrs.href)
  assert.equal(session.get(source), expiry)
  assert.equal(chinese.matching('referral-clear')[0].textContent, '清除来源')
  storage.set(language, 'en')
  let reloaded = false
  location.reload = () => { reloaded = true }
  const page = await open('/p/' + third)
  const button = page.querySelector('.language')
  assert.equal(button.tag, 'button')
  assert.equal(button.attrs.href, undefined)
  assert.equal(page.querySelector('.back').attrs.href, '/')
  assert.equal(page.matching('web-code-buy')[0].textContent, 'Create order')
  assert.ok(page.matching('product-variant').every((v) => v.attrs.href.startsWith('/p/')))
  button.events.click()
  assert.equal(history.state.locale, 'zh-CN')
  assert.equal(storage.get(language), 'zh-CN')
  assert.equal(reloaded, true)
  assert.deepEqual(calls, [])
})

test('replacing a published translation invalidates an open checkout even when the price stays the same', async (t) => {
  const { shop, id } = await stock(t)
  const { open, calls, pages } = storefront(t, shop)
  const product = await open('/en/p/' + id)
  const { stale, ...entry } = (await shop.admin('english')).items.find((p) => p.id === id)
  assert.equal(stale, false)
  await shop.admin('english', { ...entry, description: 'Updated activation conditions' })
  await product.submit()
  assert.deepEqual(calls.map((c) => c.path), ['/api/orders'])
  assert.equal(calls[0].body.version, entry.productVersion)
  assert.match(product.textContent, /product, price or discount changed.*Reload/)
  assert.equal(product.matching('web-code-buy')[0].disabled, true)
  assert.equal(shop.sim.records.size, 0)
  assert.deepEqual(pages, [])
})

test('the URL still determines the language of bilingual pages if storage is unavailable', async (t) => {
  const { shop } = await stock(t)
  const { open, calls } = storefront(t, shop)
  const blocked = () => { throw new Error('disabled') }
  localStorage.getItem = blocked
  localStorage.setItem = blocked
  const english = await open('/en/')
  assert.equal(document.documentElement.lang, 'en')
  assert.equal(english.querySelector('.language').attrs.lang, 'zh-Hans')
  assert.equal(english.querySelector('.language').attrs.href, '/')
  const original = await open('/')
  assert.equal(document.documentElement.lang, 'zh-CN')
  assert.equal(original.querySelector('.language').attrs.lang, 'en')
  assert.equal(original.querySelector('.language').attrs.href, '/en/')
  assert.deepEqual(calls, [])
})

test('broken English data cannot fall back to a Chinese catalogue or enable checkout', async (t) => {
  const { shop, id, second } = await stock(t)
  const { open, calls } = storefront(t, shop)
  const path = '/en/p/' + id
  const page = await open(path, (doc) => { doc.getElementById('store-data').textContent = '{' })
  assert.match(page.textContent, /verify the English listing.*Reload/)
  assert.equal(page.matching('web-code-buy').length, 0)
  assert.doesNotMatch(page.textContent, /工作手册/)
  const doc = await documentFor(shop, path)
  for (const [key, change] of [
    ['store-schema', (p) => { p.url = shop.origin + '/p/' + id }],
    ['store-schema', (p) => { p.isVariantOf.hasVariant[0].url = shop.origin + '/p/' + second }],
    ['store-schema', (p) => { p.offers.price = '5e5' }],
    ['store-schema', (p) => { p.sku = second }],
    ['store-data', (p) => { p.path = '/p/' + id }],
    ['store-data', (p) => { p.products[0].fulfillment = 'manual' }],
    ['store-data', (p) => { delete p.products[0].version }],
  ]) {
    const script = doc.getElementById(key)
    const original = script.textContent
    const parsed = JSON.parse(original)
    change(parsed)
    script.textContent = JSON.stringify(parsed)
    await assert.rejects(getShop(path, doc), { code: 'translation' })
    script.textContent = original
  }
  await assert.rejects(getShop('/en/', null), { code: 'translation' })
  await assert.rejects(getShop('/en/', await documentFor(shop, '/')), { code: 'translation' })
  assert.deepEqual(calls, [])
})

test('malformed paths and prefixed private pages are never treated as store pages', async (t) => {
  const { calls } = browser(t)
  const id = 'p_' + 'a'.repeat(32)
  for (const path of [
    '/en', '/EN/', '/en//', '/en/orders', '/en/order/o_1', '/en/basket', '/en/admin', '/en/help/',
    '/en/p/', '/en/p/p_basket', '/en/p/other', '/en/p/' + id.slice(0, -1), '/en/p/' + id.toUpperCase(),
    '/en/p/' + id + '/', '/en/p/' + id + '0', '/en/p/' + id + '?extra', '/en/p/' + id + '#extra',
  ]) {
    assert.equal(catalogRoute(path), null, path)
    await assert.rejects(getShop(path), { code: 'not_found' })
  }
  assert.deepEqual(calls, [])
})
