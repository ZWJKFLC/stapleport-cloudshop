import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { checkManualOrders, merchantRoute } from '../public/admin/merchant-locks.js'
import { fromWei, merchantRequest, merchantState } from '../public/admin/merchant-rules.js'
import { BSC_USDT, marketCatalog } from '../public/admin/sweep-markets.js'
import { selfSweepConfig, sweepPage } from '../public/admin/sweep.js'
import { Element } from './basket-browser-fixture.js'

const treasury = '0x' + 'a'.repeat(40)
const gas = '0x' + 'b'.repeat(40)
const hash = '0x' + 'c'.repeat(64)
const key = 'admin_' + 'd'.repeat(64)
const now = 1800000000000
const base = marketCatalog.find((market) => market.chainId === 8453)
const arb = marketCatalog.find((market) => market.chainId === 42161 && market.symbol === 'USDT')
const endpoint = '/api/admin/merchant-sweep'
const signer = { address: gas, treasury, lastSeen: now - 60000 }
const fields = {
  mode: 'auto', minimum: '0.000001', delayMinutes: '0', intervalMinutes: '43200', dailyLimit: '1440',
  maxGasPrice: '0.000000001', maxFee: '0.000000000000000001', acknowledged: true,
}
const rules = marketCatalog.map((market) => ({
  marketId: market.id, market, mode: 'manual', version: 0, minimum: '1', delayMinutes: 30, intervalMinutes: 5,
  maxGasPriceWei: '100000001', maxFeeWei: '200000000000001', dailyLimit: 12, signer: null,
  reason: 'idle', lastCheck: null, eligible: 0, total: '0', nextAt: null, usedToday: 0,
}))
const data = { treasury, now, signer, rules, jobs: [] }
const fresh = { ...data, signer: null }
const standalone = { embedded: false, configured: false, issue: null, kind: null }
const embedded = { ...standalone, embedded: true }
const quick = { ...fresh, executor: embedded }
const connected = { ...data, executor: { ...embedded, configured: true, kind: 'embedded' } }
const deploy = 'https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/sweep'
const workerOrigin = (name, account = 'owner') => 'https://' + [name, account, 'workers.dev'].join('.')
const deployTitle = '独立部署自动归集执行器'
const deployLink = (view) => view.querySelectorAll('a').find((a) => a.textContent === deployTitle)
const saved = { ok: true, version: 1 }

class Control extends Element {
  elements = { namedItem: (name) => this.nodes.find((node) => node.attrs.name === name) }
  classList = { add() {}, remove() {} }
  isConnected = true
  set value(value) { this.textValue = String(value) }
  get value() { return this.textValue }
  get tagName() { return this.tag.toUpperCase() }
  getAttribute(name) { return this.attrs[name] }
  removeAttribute(name) { delete this.attrs[name] }
  querySelector(selector) {
    const pair = /^\[(\w+)=(\w+)\]$/.exec(selector)
    if (!pair) return super.querySelector(selector)
    return this.nodes.find((node) => node.attrs[pair[1]] === pair[2])
  }
  scrollIntoView() {}
  select() { this.focus() }
  showModal() { document.dialog = this }
  remove() { document.dialog = null }
  close(value) {
    this.returnValue = value
    this.events.close()
  }
  named(name) { return this.elements.namedItem(name) }
  button(text) {
    const found = this.querySelectorAll('button').find((node) => node.textContent === text)
    assert.ok(found, text)
    return found
  }
  click() {
    assert.ok(!this.disabled)
    return this.events.click({ currentTarget: this })
  }
}

function environment(t, ...responses) {
  const calls = [], sync = [], pages = [], copies = []
  const ctx = {
    data: { shop: { treasury, paymentMode: 'direct' } },
    params: new URLSearchParams({ merchant: '1' }),
    sync: (...args) => sync.push(args),
    go: (path) => pages.push(path),
  }
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
    body: new Control('body'),
  }
  const window = { localStorage: { getItem: () => null }, location: new URL(workerOrigin('my-shop')) }
  const navigator = { clipboard: { writeText: async (text) => copies.push(text) } }
  for (const [name, value] of Object.entries({ document, window, navigator, Node: Control })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else delete globalThis[name]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, options.method, options.body && JSON.parse(options.body)])
    const next = await responses.shift()
    return next instanceof Response ? next : Response.json(next)
  })
  return { ctx, calls, sync, pages, document, copies, render: () => sweepPage(ctx) }
}

function acknowledge(form) {
  form.named('acknowledged').checked = true
  form.named('acknowledged').events.change()
  form.named('key').input(key)
}

test('demo, older servers and Hosted without history never offer setup or request a key', async (t) => {
  const ui = environment(t, Response.json({ error: 'not_found' }, { status: 404 }), quick)
  ui.ctx.demo = true
  const demo = await ui.render()
  assert.match(demo.textContent, /只读演示不连接自动归集执行器.*不会发起交易/)
  assert.doesNotMatch(demo.textContent, /SWEEP_PRIVATE_KEY|npm run setup:sweep/)
  assert.equal(demo.querySelector('form'), undefined)
  assert.equal(deployLink(demo), undefined)
  assert.deepEqual(ui.calls, [])
  ui.ctx.demo = false
  const legacy = await ui.render()
  assert.match(legacy.textContent, /返回手动归集.*当前店铺版本未提供自动归集.*重试/)
  assert.equal(deployLink(legacy), undefined)
  ui.ctx.data.shop.paymentMode = 'hosted'
  const offline = await ui.render()
  assert.match(offline.textContent, /官方托管.*无需配置.*原有的直连和委托订单仍可手动归集/)
  assert.doesNotMatch(offline.textContent, /SWEEP_PRIVATE_KEY|npm run setup:sweep|内置执行器|检查连接|待连接/)
  assert.equal(offline.querySelector('form'), undefined)
  assert.equal(offline.querySelector('input'), undefined)
  assert.equal(deployLink(offline), undefined)
  assert.deepEqual(ui.calls, [[endpoint, 'GET', undefined], [endpoint, 'GET', undefined]])
})

test('Hosted stores retain previous Direct and Delegated orders and can still pause previous rules', async (t) => {
  const ui = environment(t,
    { ...quick, rules: [rules[0], { ...rules[1], eligible: 3, total: '9' }] },
    { ...connected, rules: [{ ...rules[1], mode: 'auto', signer: gas, version: 2 }] })
  ui.ctx.data.shop.paymentMode = 'hosted'
  ui.ctx.params.set('marketId', rules[1].marketId)
  const manual = await ui.render()
  assert.match(manual.textContent, /原有的直连和委托订单.*返回手动归集.*候选订单3 笔/)
  assert.doesNotMatch(manual.textContent, /检查连接|添加一个 Secret|独立部署自动归集执行器/)
  assert.equal(manual.querySelector('form'), undefined)
  const active = await ui.render()
  assert.match(active.textContent, /原有的直连和委托订单.*最近已连接.*自动执行.*暂停此规则/)
  assert.ok(active.field('merchant-pause'))
  assert.equal(deployLink(active), undefined)
})

test('quick Direct and Delegated stores show one optional Secret before the collapsed standalone alternative', async (t) => {
  const ui = environment(t, quick, quick)
  for (const mode of ['direct', 'delegated']) {
    ui.ctx.data.shop.paymentMode = mode
    const view = await ui.render()
    const alternative = view.querySelector('details')
    assert.equal(alternative.querySelector('summary').textContent, '备选方案 · 独立部署执行器')
    assert.ok(!alternative.open)
    const visible = view.textContent.split(alternative.textContent)[0]
    assert.match(visible, /自动归集执行器.*内置 · 可选.*默认手动归集.*无需新建 Worker、另设 Cron.*SHOP_TREASURY.*自动去掉 eoa:/)
    assert.match(visible, /Cloudflare.*一个 Secret.*店铺 Worker.*SWEEP_PRIVATE_KEY.*本店专用.*独立低余额 Gas 钱包私钥/)
    assert.match(visible, /店铺代码可读取.*严禁使用收款钱包私钥.*切勿在本页输入私钥/)
    assert.match(visible, /约 1 分钟.*检查连接.*核对收款地址和付费钱包地址.*按网络和代币.*仅观察.*模拟结果.*自动执行/)
    assert.doesNotMatch(visible, /独立部署|SWEEP_TREASURY|npm run setup:sweep|私有 Git 仓库/)
    assert.equal(view.querySelector('form'), undefined)
    assert.deepEqual(view.querySelectorAll('input'), alternative.querySelectorAll('input'))
    assert.equal(deployLink(alternative).getAttribute('href'), deploy)
    assert.equal(alternative.field('sweep-project').value, 'my-shop-sweep')
    assert.equal(alternative.field('sweep-treasury').value, treasury)
    assert.equal(alternative.querySelectorAll('button').some((button) => button.textContent === '检查连接'), false)
    await view.button('检查连接').click()
  }
  assert.deepEqual(ui.calls, [[endpoint, 'GET', undefined], [endpoint, 'GET', undefined]])
  assert.deepEqual(ui.sync, [[], []])
  assert.deepEqual(ui.copies, [])
})

test('D1 and legacy stores copy only the executor project and public treasury to a fixed deployment flow', async (t) => {
  const ui = environment(t, { ...fresh, executor: standalone }, fresh)
  window.location = new URL(workerOrigin('my-shop') + '/admin?source=store#sweep?merchant=1&shopWorker=wrong')
  for (const mode of ['direct', 'delegated']) {
    ui.ctx.data.shop.paymentMode = mode
    const view = await ui.render()
    assert.equal(view.named('shopWorker').value, 'my-shop')
    assert.equal(view.field('sweep-project').value, 'my-shop-sweep')
    assert.equal(view.field('sweep-treasury').value, treasury)
    assert.equal(view.querySelector('form'), undefined)
    assert.equal(view.querySelector('details').open, false)
    assert.match(view.textContent, /店铺所在的 Cloudflare 账号.*私有 Git 仓库.*勿重复部署/)
    assert.match(view.textContent, /项目名.*-sweep.*SWEEP_TREASURY.*不加 eoa:/)
    assert.doesNotMatch(view.textContent, /内置执行器|内置 · 可选|备选方案|SHOP_TREASURY/)
    assert.match(view.textContent, /SWEEP_PRIVATE_KEY.*独立执行器的 Cloudflare Secret.*独立低余额 Gas 钱包.*严禁使用收款钱包私钥、店铺密钥或助记词/)
    assert.match(view.textContent, /按项目名自动绑定.*Cron.*15 分钟.*默认手动归集.*仅观察/)
    const link = deployLink(view)
    assert.equal(link.getAttribute('href'), deploy)
    assert.equal(link.getAttribute('target'), '_blank')
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer')
    assert.match(link.getAttribute('class'), /\bprimary\b/)
    assert.equal(link.events.click, undefined)
    assert.deepEqual(view.querySelectorAll('a').map((a) => a.getAttribute('href')), ['#sweep', deploy])
    for (const line of view.querySelectorAll('.copy-line')) await line.button('复制').click()
    await view.button('检查连接').click()
  }
  assert.deepEqual(ui.copies, ['my-shop-sweep', treasury, 'my-shop-sweep', treasury])
  assert.deepEqual(ui.calls, [[endpoint, 'GET', undefined], [endpoint, 'GET', undefined]])
  assert.deepEqual(ui.sync, [[], []])
  assert.deepEqual(ui.pages, [])
})

test('custom hosts and preview URLs require the production Worker name and never alter the deployment URL', async (t) => {
  const origins = [
    'https://shop.example.com', 'http://localhost:8787', workerOrigin('shop') + '.example.com',
    workerOrigin('shop').replace('https:', 'http:'), workerOrigin('shop') + ':8787',
    workerOrigin('shop', 'sub.owner'), workerOrigin('shop', '-owner'), workerOrigin('bad_name'),
    workerOrigin('7ab931ce-shop'), workerOrigin('preview-shop'), workerOrigin('pr-32-shop'),
    workerOrigin('branch-shop'), workerOrigin('staging-shop'), workerOrigin('dev--shop'),
  ]
  const ui = environment(t, ...origins.map(() => fresh))
  for (const origin of origins) {
    window.location = new URL(origin)
    const view = await ui.render()
    const input = view.named('shopWorker')
    assert.equal(input.value, '', origin)
    assert.equal(view.field('sweep-project'), undefined)
    assert.equal(deployLink(view), undefined)
    assert.equal(view.button(deployTitle).disabled, true)
    input.input('store-99')
    assert.equal(view.field('sweep-project').value, 'store-99-sweep')
    assert.equal(deployLink(view).getAttribute('href'), deploy)
    input.input('revised')
    await view.querySelector('.copy-line').button('复制').click()
    for (const value of ['', '-store', 'store-', 'Store', 'wrong_shop', 'store/name', origin, 'store?x=1', key]) {
      input.input(value)
      assert.equal(view.field('sweep-project'), undefined)
      assert.equal(deployLink(view), undefined)
      if (value.length <= 57) assert.equal(view.button(deployTitle).disabled, true)
      else assert.ok(!view.textContent.includes(deployTitle))
    }
  }
  assert.deepEqual(ui.copies, origins.map(() => 'revised-sweep'))
  assert.deepEqual(ui.calls, origins.map(() => [endpoint, 'GET', undefined]))
})

test('long shop names use local setup without truncating or reusing a stale project name', async (t) => {
  const ui = environment(t, fresh)
  window.location = new URL(workerOrigin('s'.repeat(58)))
  const view = await ui.render()
  const input = view.named('shopWorker')
  assert.equal(input.value, 's'.repeat(58))
  assert.match(view.textContent, /超过 57 个字符.*本机配置.*npm run setup:sweep/)
  assert.equal(view.querySelector('details').open, true)
  assert.doesNotMatch(view.textContent, /私有 Git 仓库|独立部署自动归集执行器|SWEEP_PRIVATE_KEY|按项目名自动绑定/)
  assert.equal(view.field('sweep-treasury').value, treasury)
  assert.equal(deployLink(view), undefined)
  input.input('s'.repeat(57))
  assert.equal(view.querySelector('details').open, false)
  assert.match(view.textContent, /SWEEP_PRIVATE_KEY.*按项目名自动绑定/)
  assert.equal(view.field('sweep-project').value, 's'.repeat(57) + '-sweep')
  assert.equal(deployLink(view).getAttribute('href'), deploy)
  input.input('s'.repeat(63))
  assert.equal(view.field('sweep-project'), undefined)
  assert.equal(deployLink(view), undefined)
  assert.equal(view.querySelector('details').open, true)
})

test('custom Hubs use the same shop source for standalone setup and can still use the built-in executor', async (t) => {
  const custom = [{ selfHub: gas }, { hubUnavailable: true }, { hubChanged: true }]
  const cases = custom.flatMap((patch) => [quick, fresh].map((store) =>
    ({ ...store, rules: [rules[0], { ...rules[1], ...patch }] })))
  const ui = environment(t, ...cases)
  for (const item of cases) {
    const view = await ui.render()
    assert.equal(deployLink(view), undefined)
    assert.equal(view.named('shopWorker'), undefined)
    assert.match(view.textContent, /自管 Hub.*相同的源码和合约表.*npm run setup:sweep/)
    if (item.executor?.embedded) {
      assert.match(view.textContent, /内置 · 可选.*SWEEP_PRIVATE_KEY.*备选方案/)
      assert.equal(view.querySelector('details').open, false)
    } else {
      assert.doesNotMatch(view.textContent, /内置 · 可选|备选方案/)
      assert.equal(view.querySelector('details').open, true)
    }
  }
})

test('existing connections and sweep history never prompt for a second deployment', async (t) => {
  const withRule = (patch) => ({ ...quick, rules: [rules[0], { ...rules[1], ...patch }] })
  const cases = [
    data, { ...data, signer: { ...signer, lastSeen: now - 600001 } },
    { ...data, signer: { ...signer, treasury: gas } }, withRule({ mode: 'observe', signer: gas }),
    withRule({ mode: 'manual', version: 2 }), { ...quick, jobs: [{ marketId: base.id, state: 'confirmed' }] },
    connected, { ...data, executor: { ...embedded, kind: 'standalone' } },
    { ...data, executor: { ...standalone, kind: 'standalone' } },
    { ...connected, signer: { ...signer, lastSeen: now - 600001 } },
  ]
  const ui = environment(t, ...cases, { ...quick, rules: [] })
  for (const item of cases) {
    const view = await ui.render()
    assert.equal(deployLink(view), undefined)
    assert.equal(view.named('shopWorker'), undefined)
    assert.doesNotMatch(view.textContent, /独立部署自动归集执行器|添加一个 Secret|备选方案|npm run setup:sweep/)
    assert.match(view.textContent, /切换执行器前.*所有网络和代币.*手动归集.*在途交易.*待确认和需人工复核.*停用旧执行器.*Cron.*超过 10 分钟.*已过期.*再接入/)
    if (item.executor?.embedded) assert.match(view.textContent, /移除店铺的 SWEEP_PRIVATE_KEY Secret/)
    else assert.doesNotMatch(view.textContent, /SWEEP_PRIVATE_KEY|内置版/)
    if (item.signer) assert.match(view.textContent, item.executor?.kind === 'embedded'
      ? /上次连接方式店铺内置/ : /上次连接方式独立部署/)
  }
  const empty = await ui.render()
  assert.match(empty.textContent, /暂时没有可设置的网络和代币/)
  assert.doesNotMatch(empty.textContent, /SWEEP_PRIVATE_KEY|npm run setup:sweep/)
})

test('pending, removed or malformed executor state cannot reuse an old connection or offer another setup', async (t) => {
  const cases = [
    [quick, { ...embedded, configured: true }, /已配置内置执行器.*约 1 分钟/],
    [data, { ...embedded, kind: 'embedded' }, /已移除内置执行器的 Secret/],
    [data, { ...embedded, kind: 'standalone', configured: true }, /等待首次连接/],
    [data, { ...connected.executor, issue: 'private_error' }, /无法核对自动归集资料/],
    [data, { ...connected.executor, kind: 'unknown' }, /无法核对自动归集资料/],
    [data, { ...connected.executor, configured: 'true' }, /无法核对自动归集资料/],
    [quick, null, /无法核对自动归集资料/],
  ]
  const ui = environment(t, ...cases.map(([store, executor]) => ({ ...store, executor })))
  for (const [, , reason] of cases) {
    const view = await ui.render()
    assert.match(view.textContent, reason)
    assert.match(view.textContent, /勿重复部署/)
    assert.doesNotMatch(view.textContent, /private_error|最近已连接|添加一个 Secret|npm run setup:sweep/)
    assert.equal(deployLink(view), undefined)
    assert.equal(view.querySelector('form'), undefined)
  }
})

test('configuration errors override recent contact and allow pausing without changing the saved API fields', async (t) => {
  const problems = [
    ['gas_key', /Gas 钱包私钥无效.*Cloudflare.*SWEEP_PRIVATE_KEY.*切勿在本页/],
    ['gas_wallet', /Gas 钱包不能与收款钱包相同.*低余额钱包/],
    ['invalid_treasury', /开店收款地址无效.*SHOP_TREASURY/],
    ['treasury_changed', /SHOP_TREASURY 与本店收款地址不一致/],
    ['executor_conflict', /执行器冲突.*请勿同时运行内置和独立执行器/],
  ]
  const cases = problems.map(([issue]) => ({
    ...connected,
    rules: [{ ...rules[0], mode: 'auto', signer: gas, version: 8 }],
    executor: { ...connected.executor, issue, kind: issue === 'executor_conflict' ? 'standalone' : 'embedded' },
  }))
  const ui = environment(t, ...cases, { ok: true, version: 9 })
  for (const [index, [issue, pattern]] of problems.entries()) {
    const view = await ui.render()
    assert.match(view.textContent, pattern)
    assert.doesNotMatch(view.textContent, /最近已连接|添加一个 Secret|备选方案|npm run setup:sweep/)
    assert.equal(view.field('merchant-rule'), undefined)
    assert.equal(deployLink(view), undefined)
    const state = merchantState(cases[index], { treasury })
    assert.throws(() => merchantRequest(state, state.rules[0], key, fields), pattern)
    const pause = view.field('merchant-pause')
    assert.ok(pause)
    if (issue === 'executor_conflict') {
      assert.equal(view.querySelector('details').open, true)
      pause.named('key').input(key)
      pause.submit()
      ui.document.dialog.button('暂停并改为手动归集').click()
      await setImmediate()
      assert.deepEqual(ui.calls.at(-1), [endpoint, 'POST', { key, version: 8, treasury, marketId: BSC_USDT.id, mode: 'manual' }])
    }
  }
})

test('the built-in executor keeps manual mode and defaults the editor to observe until explicit confirmation', async (t) => {
  const ui = environment(t, connected, saved)
  const view = await ui.render()
  assert.match(view.textContent, /最近已连接.*上次连接方式店铺内置.*核对收款地址和付费钱包地址/)
  assert.ok(view.textContent.includes(treasury) && view.textContent.includes(gas))
  assert.match(view.textContent, /手动归集.*暂无归集交易/)
  const selector = view.named('marketId')
  assert.equal(selector.querySelectorAll('option').length, 7)
  selector.value = arb.id
  selector.events.change({ target: selector })
  assert.deepEqual(ui.pages, [merchantRoute(arb.id)])
  assert.equal(selector.value, BSC_USDT.id)
  const form = view.field('merchant-rule')
  assert.equal(form.named('mode').value, 'observe')
  assert.equal(form.named('maxGasPrice').value, '0.100000001')
  assert.equal(form.named('maxFee').value, '0.000200000000000001')
  assert.equal(form.button('核对归集规则').disabled, true)
  acknowledge(form)
  assert.equal(form.button('核对归集规则').disabled, false)
  form.submit()
  const dialog = ui.document.dialog
  assert.match(dialog.textContent, /BSC · USDT.*仅观察.*0\.100000001 Gwei.*0\.000200000000000001 BNB/)
  assert.equal(form.named('key').value, '')
  assert.equal(dialog.textContent.includes(key), false)
  assert.equal(ui.calls.length, 1)
  dialog.button('取消').click()
  await setImmediate()
  assert.equal(ui.calls.length, 1)
  acknowledge(form)
  form.submit()
  ui.document.dialog.button('确认仅观察').click()
  await setImmediate()
  assert.deepEqual(ui.calls[1], [endpoint, 'POST', {
    treasury, key, signer: gas, version: 0, mode: 'observe', marketId: BSC_USDT.id, minimum: '1',
    delayMinutes: 30, intervalMinutes: 5, dailyLimit: 12, maxGasPriceWei: '100000001',
    maxFeeWei: '200000000000001', acknowledged: true,
  }])
  assert.equal(ui.sync[0][0], merchantRoute(BSC_USDT.id))
})

test('fresh installations leave both fee choices blank and require the merchant to supply both', async (t) => {
  const initial = {
    ...rules[0], delayMinutes: 0, intervalMinutes: 0, dailyLimit: 1, maxGasPriceWei: '', maxFeeWei: '',
  }
  const ui = environment(t, { ...data, rules: [initial] })
  const form = (await ui.render()).field('merchant-rule')
  assert.equal(form.named('mode').value, 'observe')
  for (const name of ['minimum', 'delayMinutes', 'intervalMinutes', 'dailyLimit', 'maxGasPrice', 'maxFee']) {
    assert.equal(form.named(name).value, String(initial[name] ?? ''))
  }
  acknowledge(form)
  assert.equal(form.button('核对归集规则').disabled, true)
  form.named('maxGasPrice').input('1.5')
  acknowledge(form)
  assert.equal(form.button('核对归集规则').disabled, true)
  form.named('maxFee').input('0.0005')
  acknowledge(form)
  assert.equal(form.button('核对归集规则').disabled, false)
  assert.equal(ui.calls.length, 1)
})

test('Base rules pin the token, wallet and native fee and a changed limit resets consent', async (t) => {
  const waiting = Promise.withResolvers()
  const ui = environment(t, data, waiting.promise)
  ui.ctx.params.set('marketId', base.id)
  ui.ctx.data.shop.paymentMode = 'delegated'
  const view = await ui.render()
  const form = view.field('merchant-rule')
  assert.match(view.textContent, /Base · USDC · 归集设置.*USDC.*ETH.*L1 数据费和运营费/)
  for (const [name, value] of Object.entries(fields)) if (name !== 'acknowledged') form.named(name).input(value)
  acknowledge(form)
  form.named('delayMinutes').input('21')
  assert.equal(form.named('acknowledged').checked, false)
  form.submit()
  await setImmediate()
  assert.equal(ui.document.dialog, undefined)
  acknowledge(form)
  form.submit()
  const dialog = ui.document.dialog
  for (const value of [treasury, gas, base.token, '链 ID 8453', '0.000001 USDC', '21 分钟', '实际支出 ETH'])
    assert.ok(dialog.textContent.includes(value), value)
  dialog.button('确认自动执行').click()
  await setImmediate()
  form.submit()
  assert.deepEqual(ui.calls, [
    [endpoint, 'GET', undefined],
    [endpoint, 'POST', {
      treasury, key, version: 0, marketId: base.id, signer: gas, mode: 'auto', minimum: '0.000001',
      delayMinutes: 21, intervalMinutes: 43200, maxGasPriceWei: '1', maxFeeWei: '1',
      dailyLimit: 1440, acknowledged: true,
    }],
  ])
  waiting.resolve(saved)
  await setImmediate()
  assert.equal(ui.sync[0][0], merchantRoute(base.id))
})

test('wrong keys, unexpected mode, invalid limits and excess precision are rejected before posting', () => {
  const state = merchantState(data, { treasury })
  const build = (patch, credential = key) => merchantRequest(state, state.rules[0], credential, { ...fields, ...patch })
  for (const value of ['0x' + '9'.repeat(64), 'shop_' + 'a'.repeat(64), 'admin_', gas]) assert.throws(() => build({}, value))
  for (const [name, invalid] of Object.entries({
    mode: ['manual', 'other'], minimum: ['0', '01', '0.0000001', '10000000.000001', 1],
    delayMinutes: ['-1', '43201', '1.5'], intervalMinutes: ['1e3', '43201', ''],
    dailyLimit: ['0', '1441', '-1'], maxGasPrice: ['1000.000000001', '0', '0.0000000001', '1e3'],
    maxFee: ['0.100000000000000001', '0', '-1', '0.0000000000000000001'], acknowledged: [false, 'true', 1],
  })) for (const value of invalid) assert.throws(() => build({ [name]: value }), name + ' ' + value)
  const maximum = build({ minimum: '10000000', maxGasPrice: '1000', maxFee: '0.1' })
  assert.equal(maximum.maxGasPriceWei, '1000000000000')
  assert.equal(maximum.maxFeeWei, '100000000000000000')
  assert.equal(fromWei(maximum.maxFeeWei), '0.1')
  assert.equal(fromWei(maximum.maxGasPriceWei, true), '1000')
})

test('only pausing remains available with stale signer contact and already submitted jobs stay visible', async (t) => {
  const job = {
    marketId: arb.id, state: 'review', hash, from: gas, created: now - 1000, updated: now,
    amount: '1.234567', count: 2, feeWei: '1000000000000000', reason: 'broadcast_unknown',
  }
  const ui = environment(t, {
    ...data, signer: { ...signer, lastSeen: now - 600001 },
    jobs: [job, { ...job, state: 'confirmed', actualFeeWei: '800000000000000', reason: null }],
    rules: [{ ...rules[0], mode: 'auto', signer: gas, reason: 'fee_cap' }],
  }, saved)
  const view = await ui.render()
  assert.match(view.textContent, /最近 10 分钟.*预计网络费高于上限.*Arbitrum One · USD₮0.*需人工复核/)
  assert.match(view.textContent, /1\.234567 USD₮0.*勿重复发送.*预计网络费0\.001 ETH实付网络费—.*实付网络费0\.0008 ETH/)
  assert.ok(view.textContent.includes(hash))
  assert.equal(view.field('merchant-rule'), undefined)
  const form = view.field('merchant-pause')
  form.named('key').input(key)
  form.submit()
  assert.match(ui.document.dialog.textContent, /已经提交的交易无法取消/)
  ui.document.dialog.button('暂停并改为手动归集').click()
  await setImmediate()
  assert.deepEqual(ui.calls[1], [endpoint, 'POST', { key, version: 0, treasury, marketId: BSC_USDT.id, mode: 'manual' }])
})

test('pending jobs keep their original destination, stop edits but permit pausing, and show fee and receipt outcomes', async (t) => {
  const previous = '0x' + '4'.repeat(40)
  const job = {
    marketId: BSC_USDT.id, hash, from: gas, treasury: previous, created: now - 1000, updated: now,
    amount: '2', count: 2, feeWei: '1000000000000000',
  }
  const ui = environment(t, {
    ...data,
    rules: [{ ...rules[0], mode: 'auto', signer: gas, reason: 'minimum' }],
    jobs: [
      { ...job, state: 'pending', reason: 'submitted' },
      { ...job, state: 'reverted', reason: 'reverted', actualFeeWei: '20000000000000' },
      { ...job, state: 'confirmed', reason: 'confirmed' },
      { ...job, state: 'review', reason: 'unsupported_private_text' },
    ],
  })
  const view = await ui.render()
  assert.ok(view.field('merchant-pause'))
  assert.equal(view.field('merchant-rule'), undefined)
  assert.match(view.textContent, /直连和委托分开累计.*还有交易待确认或复核.*待确认.*交易已发出/)
  assert.ok(view.textContent.includes(previous))
  assert.match(view.textContent, /交易执行失败.*实付网络费0\.00002 BNB.*已确认.*需人工复核.*勿重复发送/)
  assert.doesNotMatch(view.textContent, /unsupported_private_text/)
})

test('auto checks again after confirmation for stale contacts and manual payments made in another tab', async (t) => {
  let elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  const ui = environment(t, data, data)
  for (const reason of ['过期', '手动']) {
    const form = (await ui.render()).field('merchant-rule')
    form.named('mode').input('auto')
    acknowledge(form)
    form.submit()
    if (reason === '过期') elapsed += 600001
    else {
      window.localStorage.getItem = () => JSON.stringify({
        from: gas, key: 'f'.repeat(36), at: now, hash, entries: [order(1, false)], marketId: BSC_USDT.id,
      })
    }
    ui.document.dialog.button('确认自动执行').click()
    await setImmediate()
    assert.match(form.querySelector('[role=alert]').textContent, reason === '过期' ? /最近 10 分钟/ : /还有手动归集交易/)
    assert.equal(form.named('key').value, '')
  }
  assert.deepEqual(ui.calls, [[endpoint, 'GET', undefined], [endpoint, 'GET', undefined]])
})

test('market conflicts, wallet mismatch, changed versions and private server errors cannot activate a rule', async (t) => {
  const wrong = { ...rules[0], market: { ...BSC_USDT, token: base.token } }
  const ui = environment(t, { ...data, rules: [wrong] }, { ...data, treasury: gas },
    { ...data, signer: { ...signer, treasury: gas } }, { ...data, signer: { ...signer, address: treasury } },
    data, Response.json({ error: 'merchant_changed', detail: 'private' }, { status: 409 }), { ok: true, version: 0 })
  for (let i = 0; i < 4; i++) assert.equal((await ui.render()).querySelector('form'), undefined)
  ui.ctx.params.set('marketId', arb.id)
  const view = await ui.render()
  assert.match(view.textContent, /已含 L1 数据费/)
  const form = view.field('merchant-rule')
  for (const error of [/已经改变/, /未收到完整结果/]) {
    acknowledge(form)
    form.submit()
    ui.document.dialog.button('确认仅观察').click()
    await setImmediate()
    assert.match(form.querySelector('[role=alert]').textContent, error)
    assert.equal(form.textContent.includes('private'), false)
    assert.equal(form.named('key').value, '')
  }
  assert.deepEqual(ui.sync, [])
})

function order(id, merchantLocked) {
  const digits = String(id)
  return {
    id: 'order_' + id, name: '订单 ' + id, treasury, paymentMode: 'direct', channel: digits.repeat(32),
    address: '0x' + digits.repeat(40), path: '0x' + digits.repeat(64), balance: '1', received: '1', swept: '0',
    merchantLocked,
  }
}

test('locked orders stay in totals but cannot be selected or exported, and stale manual previews recheck the same page', async (t) => {
  const locked = order(1, true)
  const available = order(2, false)
  const rows = [locked, available]
  const changes = [
    [order(2, true)], [], [order(2, undefined)], [available, available],
    [{ ...available, channel: '3'.repeat(32) }],
    [{ ...available, balance: '0.5', swept: '0.5' }],
  ]
  const ui = environment(t, { rows }, { rows }, { rows: [order(2, true)] }, { rows },
    ...changes.map((rows) => ({ rows })))
  ui.ctx.params = new URLSearchParams({ cursor: 'a&b' })
  const view = await ui.render()
  assert.match(view.textContent, /商家自动归集.*2 USDT.*自动归集已锁定 1 笔/)
  const [one, two] = view.querySelectorAll('input')
  view.button('全选本组').click()
  assert.equal(one.disabled, true)
  assert.equal(one.checked, false)
  assert.equal(two.checked, true)
  await view.button('自托管参数').click()
  assert.ok(view.querySelectorAll('input').some((node) => node.value === available.channel))
  await view.button('自托管参数').click()
  assert.match(view.textContent, /状态已变化，请刷新/)
  assert.equal(view.querySelectorAll('input').length, 2)
  assert.throws(() => selfSweepConfig(rows), /不能导出/)
  const path = '/sweep?cursor=a%26b'
  await checkManualOrders([available], path)
  for (let n = 0; n < changes.length; n++) await assert.rejects(checkManualOrders([available], path), /状态已变化/)
  await checkManualOrders([order(2, undefined)], path)
  assert.deepEqual(ui.calls, Array.from({ length: 4 + changes.length }, () => ['/api/admin' + path, 'GET', undefined]))
})
