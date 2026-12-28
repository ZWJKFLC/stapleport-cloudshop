import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { api, onUnauthorized } from '../public/admin/api.js'
import { checksPanel } from '../public/admin/checks.js'
import { retailPanel } from '../public/admin/shop.js'
import { quickLogin } from '../public/admin/quick.js'
import { telegramPage } from '../public/admin/telegram.js'
import { message } from '../public/admin/values.js'

const code = 'claim_' + 'a1'.repeat(32)
const key = 'admin_' + 'b2'.repeat(32)
const claim = { stage: 'claim' }
const active = { stage: 'active' }
const activated = { ok: true, key }
const loggedIn = { ok: true }
const pendingShop = { shop: { name: 'CloudShop', paymentMode: null, open: false }, rpcConfigured: false }
const failure = (error, status = 403) => Response.json({ error }, { status })

class Element extends EventTarget {
  attributes = new Map()
  children = []
  classList = { add() {}, remove() {} }
  elements = {
    namedItem: (name) => {
      const controls = this.querySelectorAll('[name=' + name + ']')
      return controls.length > 1 ? { value: controls.find((item) => item.checked)?.value ?? '' } : controls[0]
    },
  }
  dataset = {}
  isConnected = true
  value = ''
  checked = false

  constructor(tag) {
    super()
    this.tagName = tag.toUpperCase()
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value))
    if (name === 'type') this.type = String(value)
    if (name === 'disabled') this.disabled = true
  }
  getAttribute(name) {
    if (this.tagName === 'OPTION' && name === 'value') return this.value
    return this.attributes.get(name)
  }
  removeAttribute(name) {
    this.attributes.delete(name)
  }
  append(...items) {
    this.children.push(
      ...items.map((item) => (item instanceof Element ? item : { textContent: String(item) })),
    )
  }
  replaceChildren(...items) {
    this.children = []
    this.append(...items)
  }
  get lastChild() {
    return this.children.at(-1)
  }
  get textContent() {
    return this.children.map((item) => item.textContent).join('')
  }
  set textContent(value) {
    this.replaceChildren(value)
  }
  querySelectorAll(selector) {
    const attr = /^\[([\w-]+)=([\w-]+)\]$/.exec(selector)
    return this.children.flatMap((item) => {
      if (!(item instanceof Element)) return []
      const found = attr
        ? item.getAttribute(attr[1]) === attr[2]
        : selector.startsWith('#')
          ? item.getAttribute('id') === selector.slice(1)
          : item.tagName === selector.toUpperCase()
      return [...(found ? [item] : []), ...item.querySelectorAll(selector)]
    })
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0]
  }
  async fire(type = this.tagName === 'FORM' ? 'submit' : 'click') {
    this.dispatchEvent(new Event(type, { cancelable: true }))
    await setImmediate()
  }
  after() {}
  focus() {}
  setCustomValidity() {}
  scrollIntoView() {}
}

function environment(t, ...responses) {
  const app = new Element('div')
  const find = (selector) => app.querySelector(selector)
  const button = (name) => app.querySelectorAll('button').find((item) => item.textContent === name)
  const calls = []
  const copied = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, options.method, options.body && JSON.parse(options.body)])
    const response = await responses.shift()
    return response instanceof Response ? response : Response.json(response)
  })
  globalThis.Node = Element
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelector: (selector) => (selector === '#app' ? app : null),
    querySelectorAll: () => [],
  })
  navigator.clipboard = { writeText: (value) => copied.push(value) }
  const env = { app, find, button, calls, copied }
  t.after(() => {
    env.close?.()
    delete globalThis.document
    delete globalThis.Node
    delete navigator.clipboard
  })
  return env
}

async function view(t, ...responses) {
  const env = environment(t, ...responses)
  const routes = []
  const close = quickLogin(env.app, {
    sync(route) {
      routes.push(route)
      close()
    },
    manual() {
      routes.push('manual')
    },
  })
  env.close = close
  await setImmediate()
  return { ...env, routes, close }
}

test('claim uses the named ShopStore in Data Studio and requires backup before the launch checklist', async (t) => {
  const { app, find, button, calls, copied, routes } = await view(t, claim, activated, loggedIn)
  assert.match(
    app.textContent,
    /认领你的店铺.*SQLite.*Cloudflare.*Durable Objects.*ShopStore.*Data Studio.*Name.*store/,
  )
  assert.match(
    app.textContent,
    /store.*使用此名称.*探索.*点击 shop_activation 表，复制 activation_code.*Query/,
  )
  const dashboard = app.querySelectorAll('a').find((n) => n.textContent.includes('打开 Cloudflare'))
  assert.equal(
    dashboard.getAttribute('href'),
    'https://dash.cloudflare.com/?to=/:account/workers/durable-objects',
  )
  assert.equal(dashboard.getAttribute('rel'), 'noopener noreferrer')
  assert.doesNotMatch(app.textContent, /false|undefined/)
  assert.doesNotMatch(app.textContent, /shop-keys\.html|SHOP_KEY|D1|Cron/)
  await button('复制 SQL').fire()
  assert.deepEqual(copied, ['SELECT activation_code FROM shop_activation WHERE id=1;'])
  const input = find('[name=key]')
  assert.equal(input.type, 'password')
  assert.equal(input.getAttribute('autocomplete'), 'off')
  input.value = ' ' + code + ' '
  await find('#login').fire()
  assert.equal(input.value, '')
  const saved = find('[name=backedUp]')
  const output = find('[name=key]')
  const next = find('[type=submit]')
  assert.equal(next.textContent, '登录并查看开店清单')
  assert.match(app.textContent, /稍后可在「店铺设置」连接 Telegram 机器人/)
  assert.equal(output.getAttribute('readonly'), '')
  assert.equal(output.getAttribute('value'), undefined)
  assert.equal(output.value, key)
  assert.equal(output.type, 'password')
  assert.equal(next.disabled, true)
  assert.doesNotMatch(app.textContent, /admin_b2|claim_a1/)
  await find('#activation-backup').fire()
  assert.match(app.textContent, /先备份/)
  assert.equal(calls.length, 2)
  assert.deepEqual(routes, [])
  await button('显示').fire()
  assert.equal(output.type, 'text')
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(output.type, 'password')
  await button('复制管理钥匙').fire()
  assert.equal(copied.at(-1), key)
  saved.checked = true
  await saved.fire('change')
  assert.equal(next.disabled, false)
  await find('#activation-backup').fire()
  assert.equal(output.value, '')
  assert.deepEqual(routes, ['overview'])
  assert.deepEqual(calls, [
    ['/api/admin/activation', 'GET', undefined],
    ['/api/admin/activate', 'POST', { code }],
    ['/api/admin/login', 'POST', { key }],
  ])
})

for (const stage of ['claim', 'active']) {
  test('an existing admin key keeps the current route in stage ' + stage, async (t) => {
    const { find, app, button, calls, routes } = await view(t, { stage }, loggedIn)
    assert.equal(!!button('复制 SQL'), stage === 'claim')
    assert.match(app.textContent, /旧认领码.*管理钥匙保持不变/)
    const input = find('[name=key]')
    input.value = key
    await input.fire('input')
    assert.ok(button('进入商家后台'))
    await find('#login').fire()
    assert.equal(input.value, '')
    assert.deepEqual(routes, [undefined])
    assert.deepEqual(calls.at(-1), ['/api/admin/login', 'POST', { key }])
    assert.equal(calls.length, 2)
  })
}

test('a reissued code works without refreshing and login failure keeps the saved key available', async (t) => {
  const { app, find, button, calls, copied, routes } = await view(
    t,
    active,
    activated,
    failure('unavailable', 503),
    loggedIn,
  )
  assert.match(app.textContent, /Durable Objects.*ShopStore.*Data Studio.*Name.*store.*Query.*重发 SQL/)
  assert.doesNotMatch(app.textContent, /D1|Cron/)
  await button('复制重发 SQL').fire()
  assert.deepEqual(copied, [
    "UPDATE shop_activation SET activation_code='claim_'||lower(hex(randomblob(32))) WHERE id=1 RETURNING activation_code;",
  ])
  const input = find('[name=key]')
  input.value = code
  await input.fire('input')
  assert.ok(button('认领店铺'))
  await find('#login').fire()
  const saved = find('[name=backedUp]')
  saved.checked = true
  await saved.fire('change')
  await find('#activation-backup').fire()
  assert.equal(find('[name=key]').value, key)
  assert.deepEqual(routes, [])
  await find('#activation-backup').fire()
  assert.deepEqual(routes, ['overview'])
  assert.equal(calls.filter(([path]) => path.endsWith('/activate')).length, 1)
})

test('rejects unrelated secrets locally and never replays ambiguous activation responses', async (t) => {
  const { app, find, button, calls, routes } = await view(
    t,
    claim,
    failure('invalid_activation'),
    failure('activation_unavailable', 409),
    { ok: true, key: [key] },
    failure(key, 500),
  )
  const input = find('[name=key]')
  for (const bad of [
    code.slice(0, -1),
    code + 'a',
    code.toUpperCase(),
    'shop_' + key.slice(6),
    'admin_123',
  ]) {
    input.value = bad
    await input.fire('input')
    await find('#login').fire()
    assert.equal(input.value, '')
    assert.ok(button('认领店铺'))
  }
  assert.equal(calls.length, 1)
  for (const expected of [/认领码有误/, /目前无法认领/, /未收到完整/, /操作未完成/]) {
    input.value = code
    await find('#login').fire()
    assert.match(app.textContent, expected)
    assert.doesNotMatch(app.textContent, /admin_b2|claim_a1/)
    assert.equal(find('#activation-backup'), undefined)
  }
  assert.equal(calls.length, 5)
  assert.deepEqual(routes, [])
})

test('setup errors identify the affected binding, retry safely and support manual fallback', async (t) => {
  const expired = t.mock.fn()
  onUnauthorized(expired)
  t.after(() => onUnauthorized(() => {}))
  const { app, find, button, routes } = await view(
    t,
    failure('invalid_address', 400),
    failure('telegram_token', 400),
    failure('setup_required', 503),
    failure('key_mismatch', 503),
    failure('unavailable', 401),
    { stage: 'unexpected', key },
    { stage: 'manual' },
  )
  for (const expected of [
    /SHOP_TREASURY/,
    /TELEGRAM_BOT_TOKEN/,
    /ShopStore.*SQLite/,
    /恢复原部署/,
    /重试/,
    /重试/,
  ]) {
    assert.match(app.textContent, expected)
    assert.equal(find('input'), undefined)
    assert.doesNotMatch(app.textContent, /admin_b2|D1|Cron/)
    await button('重试').fire()
  }
  assert.deepEqual(routes, ['manual'])
  assert.equal(expired.mock.callCount(), 0)
})

test('closing during a claim drops the response and duplicate submissions are ignored', async (t) => {
  const pending = Promise.withResolvers()
  const { find, close, calls } = await view(t, claim, pending.promise)
  find('[name=key]').value = code
  const login = find('#login')
  await login.fire()
  await login.fire()
  close()
  pending.resolve(activated)
  await setImmediate()
  assert.equal(find('input'), undefined)
  assert.equal(calls.length, 2)
})

const admin = (t, quick, ...responses) => adminAt(t, '#orders', quick, ...responses)

async function adminAt(t, hash, quick, ...responses) {
  const env = environment(t, failure('unauthorized', 401), ...responses)
  const navigation = []
  if (quick) env.app.dataset.quick = '1'
  if (quick === 'demo') env.app.dataset.demo = '1'
  globalThis.window = Object.assign(new EventTarget(), { scrollTo() {} })
  globalThis.location = { pathname: '/admin', hash }
  globalThis.history = {
    replaceState(state, title, path) {
      navigation.push([state, title, path])
      location.hash = path
    },
  }
  t.after(() => {
    onUnauthorized(() => {})
    delete globalThis.window
    delete globalThis.location
    delete globalThis.history
  })
  await import('../public/admin/app.js?' + encodeURIComponent(t.name))
  await setImmediate()
  return { ...env, navigation }
}

test('the unmarked admin shell keeps the manual deployment login without querying activation', async (t) => {
  const { app, calls, find } = await admin(t, false)
  assert.match(app.textContent, /商家登录.*shop-keys\.html.*SHOP_KEY/)
  assert.doesNotMatch(app.textContent, /认领码/)
  assert.equal(find('[name=key]').type, 'password')
  assert.deepEqual(calls, [['/api/admin/dashboard', 'GET', undefined]])
})

test('the admin client permits only exact methods and routes for payment setup and merchant sweep', async (t) => {
  const { calls } = environment(t, { ok: true }, { state: 'off' }, { ok: true })
  await api('/payment-mode', { paymentMode: 'direct' })
  await api('/merchant-sweep')
  await api('/merchant-sweep', { mode: 'off' })
  await assert.rejects(api('/payment-mode'), { code: 'bad_request' })
  for (const path of ['/payment-mode/other', '/payment-mode?x', '/merchant-sweep/other', '/merchant-sweep?x']) {
    await assert.rejects(api(path), { code: 'bad_request' })
    await assert.rejects(api(path, {}), { code: 'bad_request' })
  }
  assert.equal(calls.length, 3)
})

async function choose(app, mode) {
  const input = app.querySelectorAll('[name=paymentMode]').find((item) => item.value === mode)
  assert.ok(input && !input.disabled)
  input.checked = true
  await input.fire('change')
  assert.equal(app.querySelector('[type=submit]').disabled, false)
}

test('a saved key, direct links and page restoration all require a fresh, unsubmitted choice', async (t) => {
  const { app, find, calls } = await adminAt(t, '#sweep', true, active, loggedIn, pendingShop, pendingShop)
  find('[name=key]').value = key
  await find('#login').fire()
  assert.ok(find('#payment-mode'))
  await choose(app, 'direct')
  window.dispatchEvent(new Event('pagehide'))
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  await setImmediate()
  assert.ok(find('#payment-mode'))
  assert.ok(app.querySelectorAll('[name=paymentMode]').every((item) => !item.checked))
  assert.equal(find('[type=submit]').disabled, true)
  location.hash = '#settings'
  window.dispatchEvent(new Event('hashchange'))
  await setImmediate()
  assert.ok(find('#payment-mode'))
  assert.equal(find('#settings'), undefined)
  assert.deepEqual(calls.map(([path]) => path), [
    '/api/admin/dashboard', '/api/admin/activation', '/api/admin/login', '/api/admin/dashboard', '/api/admin/dashboard',
  ])
})

test('after backup the owner must choose a mode before the checklist or Telegram', async (t) => {
  const { app, calls, find, navigation } = await admin(
    t,
    true,
    claim,
    activated,
    loggedIn,
    pendingShop,
    { ok: true },
    {
      shop: { name: 'CloudShop', treasury: '0x' + '1'.repeat(40), paymentMode: 'hosted', open: true },
      products: [],
      suppliers: [],
      stats: { sales: '0', unswept: '0', delivered: 0, pending: 0, review: 0, openTickets: 0 },
      orders: [],
    },
    { telegram: { configured: true, stage: 'idle' } },
  )
  find('[name=key]').value = code
  await find('#login').fire()
  const saved = find('[name=backedUp]')
  saved.checked = true
  await saved.fire('change')
  await find('#activation-backup').fire()
  await setImmediate()
  assert.deepEqual(navigation, [[null, '', '#overview']])
  assert.deepEqual(
    calls.map(([path]) => path),
    [
      '/api/admin/dashboard',
      '/api/admin/activation',
      '/api/admin/activate',
      '/api/admin/login',
      '/api/admin/dashboard',
    ],
  )
  assert.match(app.textContent, /钱包直连.*自托管或第三方委托.*SHOP_RPC_URL.*官方托管/)
  assert.match(app.textContent, /Cloudflare Worker.*无需 Stapleport 服务.*默认手动归集.*开店后.*选配自动归集执行器.*延后.*Gas 钱包.*内置执行器.*无需再部署/)
  assert.doesNotMatch(app.textContent, /开店清单|连接我的机器人|admin_b2|claim_a1|SWEEP_PRIVATE_KEY|独立部署/)
  const modes = app.querySelectorAll('[name=paymentMode]')
  assert.deepEqual(modes.map((el) => el.value), ['direct', 'delegated', 'hosted'])
  assert.ok(modes.every((el) => el.type === 'radio' && !el.checked && el.getAttribute('required') === ''))
  assert.equal(modes[1].disabled, true)
  assert.equal(find('[type=submit]').disabled, true)
  await find('#payment-mode').fire()
  assert.equal(calls.length, 5)
  await choose(app, 'hosted')
  await find('#payment-mode').fire()
  assert.deepEqual(calls.at(-2), ['/api/admin/payment-mode', 'POST', { paymentMode: 'hosted' }])
  assert.equal(location.hash, '#overview')
  assert.match(app.textContent, /开店清单.*上架首款商品/)
  assert.doesNotMatch(app.textContent, /连接我的机器人|admin_b2|claim_a1/)
  location.hash = '#telegram'
  window.dispatchEvent(new Event('hashchange'))
  await setImmediate()
  assert.deepEqual(calls.at(-1), ['/api/admin/telegram', 'GET', undefined])
  assert.match(app.textContent, /跳过，先选货源.*连接我的机器人/)
  assert.doesNotMatch(app.textContent, /admin_b2|claim_a1/)
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(app.textContent, '')
})

test('the supplier link keeps setup for a new manual shop and opens suppliers for an existing one', async (t) => {
  const entry = '#setup?source=supplier'
  const { app, find, navigation } = await adminAt(t, entry, false, loggedIn, { shop: null },
    { shop: { name: 'Shop', open: true }, products: [], suppliers: [], stats: { openTickets: 0 } })
  find('[name=key]').value = key
  await find('#login').fire()
  assert.equal(location.hash, entry)
  assert.match(app.textContent, /开店并选择货源/)
  assert.equal(app.querySelectorAll('[name=paymentMode]').length, 3)
  assert.equal(find('[type=submit]').disabled, true)
  assert.deepEqual(navigation, [])
  await import('../public/admin/suppliers.js')
  window.dispatchEvent(new Event('pagehide'))
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  await setImmediate()
  assert.equal(location.hash, '#suppliers')
  assert.match(app.textContent, /尚未连接供应商/)
})

test('the manual D1 form submits the selected mode alongside setup and merchant fields', async (t) => {
  const { app, find, calls } = await adminAt(t, '#setup?source=supplier', false, loggedIn,
    { shop: null, rpcConfigured: true }, { ok: true },
    { shop: { name: 'CloudShop', paymentMode: 'delegated', open: true }, products: [], suppliers: [], stats: { openTickets: 0 } })
  find('[name=key]').value = key
  await find('#login').fire()
  assert.match(app.textContent, /默认手动归集.*开店后.*选配自动归集执行器.*D1 版需独立部署执行器/)
  assert.doesNotMatch(app.textContent, /内置执行器|SWEEP_PRIVATE_KEY/)
  find('[name=name]').value = 'CloudShop'
  find('[name=treasury]').value = '0x' + '1'.repeat(40)
  assert.equal(find('[type=submit]').disabled, true)
  await choose(app, 'delegated')
  await find('#setup').fire()
  assert.deepEqual(calls.at(-2), ['/api/admin/shop', 'POST', {
    name: 'CloudShop', treasury: '0x' + '1'.repeat(40), open: true, setup: true,
    headline: '', notice: '', support: '', paymentMode: 'delegated',
  }])
})

for (const [entry, destination, content] of [
  ['#setup?source=stock', '#products/new', /添加商品.*创建商品/],
  ['#setup?source=supplier', '#suppliers', /尚未连接供应商/],
  ['#telegram', '#telegram', /连接我的机器人/],
  ['#setup?source=stock&extra=1', '#overview', /开店清单/],
]) {
  test('claim and backup resolve the exact wizard entry ' + entry, async (t) => {
    const dashboard = {
      shop: { name: 'CloudShop', paymentMode: 'hosted', open: true },
      products: [], suppliers: [], orders: [],
      stats: { sales: '0', unswept: '0', delivered: 0, pending: 0, review: 0, openTickets: 0 },
    }
    const { app, calls, find } = await adminAt(t, entry, true, claim, activated, loggedIn, pendingShop, { ok: true }, dashboard,
      { telegram: { configured: true, stage: 'idle' } })
    find('[name=key]').value = code
    await find('#login').fire()
    find('[name=backedUp]').checked = true
    await find('#activation-backup').fire()
    assert.ok(find('#payment-mode'))
    assert.equal(calls.some(([path]) => path.endsWith('/telegram')), false)
    await choose(app, 'hosted')
    await find('#payment-mode').fire()
    await setImmediate()
    assert.equal(location.hash, destination)
    assert.match(app.textContent, content)
    assert.equal(calls.filter(([path]) => path.endsWith('/dashboard')).length, 3)
    assert.equal(calls.some(([path]) => path.endsWith('/telegram')), entry === '#telegram')
    window.dispatchEvent(new Event('pagehide'))
  })
}

test('an explicitly marked demo opens the overview and avoids prompting for real Telegram setup', async (t) => {
  const { app, calls, find, button, navigation } = await admin(t, 'demo', claim, activated, loggedIn, {
    shop: { name: 'CloudShop · 部署演示', treasury: '', paymentMode: 'hosted', open: false },
    products: [],
    suppliers: [],
    stats: { sales: '0', unswept: '0', delivered: 0, pending: 0, review: 0, openTickets: 0 },
    orders: [],
  })
  assert.match(app.textContent, /只读演示.*请勿提交真实资料/)
  find('[name=key]').value = code
  await find('#login').fire()
  assert.ok(button('登录只读演示'))
  assert.doesNotMatch(app.textContent, /开店清单|Telegram|更改收款地址/)
  const saved = find('[name=backedUp]')
  saved.checked = true
  await saved.fire('change')
  await find('#activation-backup').fire()
  assert.deepEqual(navigation, [[null, '', '#overview']])
  assert.match(app.textContent, /只读演示.*累计销售额/)
  location.hash = '#telegram'
  window.dispatchEvent(new Event('hashchange'))
  await setImmediate()
  assert.match(app.textContent, /只读演示.*无需填写 Bot Token/)
  assert.doesNotMatch(app.textContent, /连接我的机器人|BotFather|TELEGRAM_BOT_TOKEN/)
  assert.equal(
    calls.some(([path]) => path.includes('telegram')),
    false,
  )
  await import('../public/admin/suppliers.js')
  location.hash = '#suppliers'
  window.dispatchEvent(new Event('hashchange'))
  await setImmediate()
  assert.equal(find('#supplier').querySelector('fieldset').disabled, true)
  assert.equal(calls.length, 5)
  const warning = message({ code: 'demo_only', detail: key })
  assert.match(warning, /只读演示.*无法保存/)
  assert.doesNotMatch(warning, /admin_b2/)
})

test('Telegram onboarding links to stock, suppliers and setup checks without connecting automatically', async (t) => {
  const env = environment(t, { telegram: { configured: true, stage: 'idle' } })
  const { app, calls } = env
  env.close = telegramPage(app, new Element('a'), {
    name: 'CloudShop', paymentMode: 'hosted',
    markets: [{ network: 'BSC', symbol: 'USDT' }, { network: 'Base', symbol: 'USDC' }],
  })
  await setImmediate()
  assert.match(app.textContent, /跳过.*连接我的机器人.*CloudShop.*BSC · USDT、Base · USDC · 官方托管/)
  const links = app.querySelectorAll('a').map((a) => a.getAttribute('href'))
  for (const path of ['#products', '#products/new', '#suppliers', '#settings/checks'])
    assert.ok(links.includes(path))
  assert.deepEqual(calls, [['/api/admin/telegram', 'GET', undefined]])
})

for (const quick of [true, false]) {
  test(
    'shop checks identify storage and scheduling for ' + (quick ? 'ShopStore' : 'manual D1'),
    async (t) => {
      const shop = { treasury: '0x' + '1'.repeat(40), paymentMode: 'hosted' }
      const { app, find } = environment(t, {
        ok: true,
        mode: 'hosted',
        treasury: shop.treasury,
        checkedAt: 1800000000000,
        lastRunAt: null,
        schedule: 'missing',
        chain: { ok: true, block: 14012, time: 1799999999000 },
        service: 'ok',
      })
      app.append(checksPanel(shop, quick))
      await find('#checks').fire()
      if (quick) {
        assert.match(app.textContent, /等约 1 分钟.*检查运行状态.*定时任务.*ShopStore.*SQLite 与店铺密钥/)
        assert.doesNotMatch(app.textContent, /D1|Cron|SHOP_KEY/)
      } else {
        assert.match(app.textContent, /Cron.*D1 与部署密钥/)
        assert.doesNotMatch(app.textContent, /ShopStore|SQLite/)
      }
    },
  )
}

test('retail floor upgrade requires a v2 shop, explicit confirmation and the active admin key', async (t) => {
  const env = environment(t, { ok: true, minimum: '0.1' })
  const synced = []
  const ctx = { data: { retailMinimum: '1' }, sync: (route) => synced.push(route) }
  env.app.append(retailPanel(ctx))
  let allow = false
  document.body = {
    append(dialog) {
      dialog.remove = () => {}
      dialog.showModal = () => {
        dialog.returnValue = allow ? 'allow' : 'cancel'
        dialog.dispatchEvent(new Event('close'))
      }
    },
  }
  const form = env.find('#retail-upgrade')
  const input = form.elements.namedItem('key')
  input.value = key
  await form.fire()
  assert.equal(input.value, '')
  assert.deepEqual(env.calls, [])
  assert.deepEqual(synced, [])
  allow = true
  input.value = key
  await form.fire()
  assert.equal(input.value, '')
  assert.deepEqual(env.calls, [['/api/admin/retail/minimum', 'POST', { key, minimum: '0.1' }]])
  assert.deepEqual(synced, ['settings'])
  ctx.data.retailMinimum = '0.1'
  assert.equal(retailPanel(ctx), null)
})
