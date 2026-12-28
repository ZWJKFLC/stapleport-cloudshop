import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, webcrypto } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { adminKey, shopSecret } from '../src/basic.js'
import { setupSource } from '../public/admin/shop.js'

const html = readFileSync(new URL('../shop-keys.html', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const fixture = 'shop_' + '0123456789abcdef'.repeat(4)

test('the public deployment prompts for a payout address and an optional bot', () => {
  const secrets = readFileSync(new URL('../.dev.vars.example', import.meta.url), 'utf8')
  const fields = ['SHOP_TREASURY', 'TELEGRAM_BOT_TOKEN']
  const prompts = secrets.replaceAll('\r\n', '\n')
  assert.ok(['SHOP_TREASURY=\n', 'SHOP_TREASURY=\nTELEGRAM_BOT_TOKEN=\n'].includes(prompts))
  const { bindings } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).cloudflare
  assert.deepEqual(Object.keys(bindings), fields)
  for (const k of fields) assert.ok(bindings[k].description)
})
const botFixture = '123456789:' + 'Test_'.repeat(7)
const digest = (text, encoding) => createHash('sha256').update(text).digest(encoding)
const expected = 'admin_' + digest('cloud-shop:admin:v1:' + fixture, 'hex')

function openWizard({ crypto = webcrypto, secure = true, clipboard, template = html } = {}) {
  const handlers = {},
    links = [],
    fields = {}
  for (const [tag, id] of template.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    fields[id] = {
      id,
      disabled: /\bdisabled\b/.test(tag),
      hidden: /\bhidden\b/.test(tag),
      dataset: {},
      value: '',
      textContent: '',
      setAttribute(name, value) {
        this[name] = value
      },
      getAttribute(name) {
        return this[name] ?? null
      },
      removeAttribute(name) {
        delete this[name]
      },
      focus() {
        handlers.focus = id
      },
      select() {
        handlers.selected = id
      },
    }
  }
  if (fields.source)
    fields.source.content = { textContent: template.match(/<template id="source">([^<]+)<\/template>/)[1] }
  const listen = (type, fn) => {
    handlers[type] = fn
  }
  const env = {
    isSecureContext: secure,
    crypto,
    TextEncoder,
    TextDecoder,
    atob,
    navigator: { clipboard },
    window: { addEventListener: listen },
    document: {
      addEventListener: listen,
      hidden: false,
      getElementById: (id) => fields[id],
      createElement(tag) {
        assert.equal(tag, 'a')
        return {
          click() {
            links.push(this)
          },
        }
      },
    },
  }
  runInNewContext(template.match(/<script>([\s\S]*?)<\/script>/)[1], env, {
    filename: 'shop-keys.html',
    timeout: 2000,
  })
  return { fields, links, handlers, env }
}

function verifyPolicy(html) {
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1].split('; ')
  for (const rule of ["default-src 'none'", "base-uri 'none'", "connect-src 'none'", "form-action 'none'"]) {
    assert.ok(policy.includes(rule))
  }
  for (const tag of ['style', 'script']) {
    const blocks = [...html.matchAll(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g'))]
    assert.equal(blocks.length, 1)
    assert.ok(policy.includes(tag + "-src 'sha256-" + digest(blocks[0][1], 'base64') + "'"))
  }
  assert.match(html, /<meta name="referrer" content="no-referrer">/)
  assert.match(html, /<meta http-equiv="x-dns-prefetch-control" content="off">/)
  assert.doesNotMatch(
    html.match(/<script>([\s\S]*?)<\/script>/)[1],
    /\b(?:fetch|WebSocket|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|indexedDB|cookie|console|location|innerHTML|eval)\b|Math\.random/,
  )
}

test('the single file pins its executable code and styles and has no background requests or persistence', () => {
  verifyPolicy(html)
  assert.doesNotMatch(html, /\b(?:src|href|style|on\w+)=["']|<form\b|unsafe-inline|unsafe-eval/i)
})

test('a new pair uses 32 random bytes and agrees with the actual Worker, including the masked copy actions', async () => {
  const copied = [],
    sizes = []
  const { fields: f } = openWizard({
    clipboard: {
      async writeText(value) {
        copied.push(value)
      },
    },
    crypto: {
      subtle: webcrypto.subtle,
      getRandomValues(bytes) {
        sizes.push(bytes.byteLength)
        return webcrypto.getRandomValues(bytes)
      },
    },
  })
  assert.ok(f.copyShop.disabled && f.copyAdmin.disabled)
  await f.generate.onclick()
  assert.deepEqual(sizes, [32])
  assert.ok(!f.ready.hidden && f.start.hidden)
  assert.match(f.shop.value, /^shop_•+$/)
  assert.match(f.admin.value, /^admin_•+$/)
  await f.copyShop.onclick()
  await f.copyAdmin.onclick()
  assert.equal(copied[0], shopSecret({ SHOP_KEY: copied[0] }))
  assert.equal(copied[1], await adminKey({ SHOP_KEY: copied[0] }))
  assert.ok(!f.shop.value.includes(copied[0]) && !f.admin.value.includes(copied[1]))
  f.showShop.onclick()
  assert.equal(f.shop.value, copied[0])
  f.showShop.onclick()
  assert.match(f.shop.value, /•/)
  f.clear.onclick()
  assert.ok(!f.confirm.hidden)
  f.cancel.onclick()
  assert.ok(f.confirm.hidden && !f.copyAdmin.disabled)
  f.clear.onclick()
  f.confirm.onclick()
  assert.ok(f.ready.hidden && f.copyShop.disabled && f.copyAdmin.disabled)
  assert.equal(f.shop.value + f.admin.value, '')
})

test('recovery accepts only the same format as the Worker and reproduces the admin credential', async () => {
  const { fields: f, env, handlers } = openWizard()
  f.recover.onclick()
  for (const bad of [
    '',
    '0x' + fixture.slice(5),
    fixture.toUpperCase(),
    fixture + '1',
    fixture.slice(0, -1),
    expected,
    'shop_' + 'a'.repeat(64),
    'shop_' + '0123456'.repeat(9) + '1',
  ]) {
    assert.throws(() => shopSecret({ SHOP_KEY: bad }))
    f.original.value = bad
    await f.derive.onclick()
    assert.ok(f.ready.hidden && f.copyAdmin.disabled)
    assert.equal(f.status.dataset.error, 'true')
  }
  f.original.value = fixture
  await f.derive.onclick()
  assert.equal(f.original.value, '')
  assert.match(f.admin.value, /•/)
  f.showAdmin.onclick()
  assert.equal(f.admin.value, expected)
  assert.equal(expected, await adminKey({ SHOP_KEY: fixture }))
  env.document.hidden = true
  handlers.visibilitychange()
  assert.match(f.admin.value, /•/)
  handlers.pagehide()
  assert.equal(f.admin.value + f.shop.value + f.original.value, '')
  assert.ok(f.copyAdmin.disabled)
})

test('when clipboard access fails the requested value alone is selected for manual copying', async () => {
  for (const clipboard of [
    undefined,
    {
      writeText: async () => {
        throw Error('denied')
      },
    },
  ]) {
    const { fields: f, handlers } = openWizard({ clipboard })
    f.recover.onclick()
    f.original.value = fixture
    await f.derive.onclick()
    await f.copyAdmin.onclick()
    assert.equal(f.admin.value, expected)
    assert.equal(handlers.selected, 'admin')
    assert.equal(handlers.focus, 'admin')
    assert.match(f.shop.value, /•/)
    assert.match(f.status.textContent, /手动复制/)
  }
})

test('missing secure Web Crypto and failed random generation never produce a fallback secret', async () => {
  for (const config of [
    { secure: false },
    { crypto: {} },
    { crypto: { subtle: webcrypto.subtle, getRandomValues: (bytes) => bytes.fill(0) } },
  ]) {
    const { fields: f } = openWizard(config)
    await f.generate.onclick()
    assert.equal(f.shop.value + f.admin.value, '')
    assert.ok(f.copyShop.disabled && f.copyAdmin.disabled)
    assert.equal(f.status.dataset.error, 'true')
  }
})

test('leaving during a pending digest cannot repopulate cleared credentials', async () => {
  const pending = Promise.withResolvers()
  const { fields: f, handlers } = openWizard({
    crypto: {
      subtle: { digest: () => pending.promise },
      getRandomValues: (bytes) => webcrypto.getRandomValues(bytes),
    },
  })
  const job = f.generate.onclick()
  handlers.pagehide()
  pending.resolve(new Uint8Array(32).buffer)
  await job
  assert.ok(f.ready.hidden && f.copyAdmin.disabled)
  assert.equal(f.shop.value + f.admin.value, '')
})

test('deployment is opt-in, validates the original URL again on click, and sends just the canonical repository', async () => {
  const { fields: f, links } = openWizard()
  f.recover.onclick()
  f.original.value = fixture
  await f.derive.onclick()
  const root = 'https://github.com/owner-1/shop_template.v2-release'
  const input = (value) => {
    f.repository.value = value
    f.repository.oninput()
  }
  for (const url of [
    '',
    fixture,
    expected,
    'javascript:void(0)',
    'http://github.com/a/b',
    'https://github.com@others.org/a/b',
    'https://github.com.example.org/a/b',
    'https://example.org@github.com/a/b',
    'https://github.com:443/a/b',
    'https://github.com/-a/b',
    'https://github.com/a--b/c',
    'https://github.com/a/..',
    root + '/tree/main',
    root + '#link',
    root + '?key=' + fixture,
    root + '.git',
    root + '%2f',
    root + '\\x',
    root + '\n',
    root + expected,
    root + fixture,
    root + fixture.slice(5),
    root + 'github_pat_secret',
  ]) {
    input(url)
    assert.ok(f.deploy.disabled)
    f.deploy.onclick()
  }
  input(root)
  f.repository.value = root + '?other'
  f.deploy.onclick()
  input(root + '/')
  assert.equal(links.length, 0)
  assert.ok(!f.deploy.disabled)
  f.deploy.onclick()
  assert.equal(links.length, 1)
  const link = links[0]
  assert.equal(link.href, 'https://deploy.workers.cloudflare.com/?url=' + encodeURIComponent(root))
  assert.equal(link.target, '_blank')
  assert.equal(link.rel, 'noopener noreferrer')
  assert.equal(link.referrerPolicy, 'no-referrer')
})

async function checkMerchantLinks(template) {
  const { fields: f, links } = openWizard({ template })
  const telegram = template.match(/<details class="ks-telegram">([\s\S]*?)<\/details>/)[1]
  assert.doesNotMatch(telegram, /<(?:input|textarea|form)\b|\bhref=/)
  assert.doesNotMatch(template, /StapleportPayBot|https?:\/\/(?:t\.me|(?:api\.)?telegram\.org)\b/i)
  for (const text of ['（可选）', '@BotFather', '/newbot', 'TELEGRAM_BOT_TOKEN', 'Secret', '连接我的机器人',
    'Webhook', '10 分钟', 'Start', 'Telegram 用户 ID', '6 位配对码', '/openstore', '/stock', '/orders', '/tickets']) {
    assert(telegram.includes(text), text)
  }
  const field = f.storeDomain
  const enter = (value) => {
    field.value = value
    field.oninput()
  }
  const options = [
    [f.openStock, 'setup?source=stock', 'stock'],
    [f.openSupplier, 'setup?source=supplier', 'supplier'],
    [f.openTelegram, 'telegram', null],
  ]
  const host = 'my-shop.owner.workers.dev'
  const target = 'https://' + host
  const wallet = '0x' + '1'.repeat(40)
  assert.equal(field.value, '')
  f.recover.onclick()
  f.original.value = fixture
  await f.derive.onclick()
  f.showAdmin.onclick()
  assert.equal(f.admin.value, expected)
  for (const [link] of options) {
    const tag = template.match(new RegExp('<a [^>]*id="' + link.id + '"[^>]*>'))[0]
    assert.match(tag, /target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"/)
    assert.doesNotMatch(tag, /\bhref=/)
    assert.equal(link.href, undefined)
  }
  for (const value of [host, target, target.toUpperCase() + '/']) {
    enter(value)
    assert.equal(f.destination.textContent, '将打开 ' + target + '/admin')
    for (const [link, fragment, source] of options) {
      assert.equal(link.href, target + '/admin#' + fragment)
      assert.equal(link['aria-disabled'], 'false')
      link.onclick({ preventDefault: assert.fail })
      assert.equal(setupSource(new URL(link.href).hash), source)
    }
  }
  for (const bad of [
    '', 'localhost', 'test', 'localhost.com', 'store.localhost', 'store.home.arpa', 'shop.lan',
    'shop.LOCAL', 'shop.localdomain', 'shop.internal', 'shop.test', 'shop.invalid', 'shop.example',
    '127.0.0.1', '192.168.1.2', 'http://localhost', 'https://[::1]/', 'https://127.0.0.1/',
    '127.0.0.1.nip.io', '10-2-1-10.sslip.io', 'shop.lvh.me', 'https://0177.1', '0x7f000001',
    'javascript:alert(1)', 'data:text/html,shop.com', 'http://' + host, '//' + host, 'https:///' + host,
    'https://a:b@' + host, 'https://@' + host, host + ':443', target + ':443/', target + '/admin',
    target + '/..', target + '#setup', target + '?source=supplier', target + '%2F', target + '\\path',
    host + '\n', 'sh\top.org', 'sh\r\nop.org', '\x00' + host, ' ' + host, host + ' ', 'shop。org',
    'xn--tst-6la.org', 's\u202ehop.org', 's\u200bhop.org', 'shop..org', 'shop.org.', 'shop-.org',
    '-shop.org', 'shop_org', 'z'.repeat(64) + '.com', 'www.'.repeat(64) + 'org',
    fixture, expected, wallet, wallet + '.org', target + '?key=' + fixture, target + '#code=DEMO',
    botFixture, target + '?token=' + botFixture, target + '/admin#telegram', target + '#telegram',
  ]) {
    enter(host)
    enter(bad)
    for (const [link] of options) {
      assert.equal(link.href, undefined)
      assert.equal(link['aria-disabled'], 'true')
    }
    if ([fixture, expected, wallet, botFixture].some(secret => bad.includes(secret))) assert.equal(field.value, '')
    assert.ok(!f.destination.textContent.includes(host))
  }
  enter('shop.example.org')
  assert.equal(f.openSupplier.href, 'https://shop.example.org/admin#setup?source=supplier')
  field.value = target + '?key=' + fixture
  let stopped = false
  f.openSupplier.onclick({ preventDefault: () => (stopped = true) })
  assert.ok(stopped)
  assert.equal(f.openSupplier.href, undefined)
  enter(host)
  assert.equal(f.openTelegram.href, target + '/admin#telegram')
  field.value = botFixture
  stopped = false
  f.openTelegram.onauxclick({ preventDefault: () => (stopped = true) })
  assert.ok(stopped)
  assert.equal(f.openTelegram.href, undefined)
  assert.equal(field.value, '')
  enter(host)
  f.openTelegram.href = target + '/admin#telegram?key=' + fixture
  stopped = false
  f.openTelegram.onclick({ preventDefault: () => (stopped = true) })
  assert.ok(stopped)
  assert.equal(f.openTelegram.href, target + '/admin#telegram')
  assert.equal(links.length, 0)
}

test('offline wizard opens only hand-entered HTTPS store hosts for stock, suppliers or optional Telegram', () =>
  checkMerchantLinks(html))

test('accidentally pasted bot credentials are cleared without activating external links', () => {
  const { fields: f, links } = openWizard()
  f.recover.onclick()
  for (const field of [f.original, f.repository, f.storeDomain]) {
    field.value = botFixture
    field.oninput()
    assert.equal(field.value, '')
  }
  assert.equal(f.openTelegram.href, undefined)
  assert.ok(f.deploy.disabled)
  assert.ok(!JSON.stringify(f).includes(botFixture))
  assert.equal(links.length, 0)
})

test('the generated installer keeps the same offline choices, pins the embedded program and excludes shop secrets', async () => {
  const output = mkdtempSync(join(tmpdir(), 'cloudshop-installer-'))
  const gasFixture = 'test-only-gas-key'
  execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/installer.mjs'), output], {
    cwd: tmpdir(),
    env: { ...process.env, SHOP_KEY: fixture, TELEGRAM_BOT_TOKEN: botFixture, ['SWEEP_PRIVATE_KEY']: gasFixture },
  })
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const installer = readFileSync(join(output, 'CloudShop.html'), 'utf8')
  const program = readFileSync(join(output, 'cloud-shop.mjs'), 'utf8')
  assert.ok(!installer.includes(fixture) && !program.includes(fixture))
  assert.ok(!installer.includes(botFixture) && !program.includes(botFixture))
  assert.ok(!installer.includes(gasFixture) && !program.includes(gasFixture))
  assert.ok(installer.includes(Buffer.from(program).toString('base64')))
  assert.equal(readFileSync(join(output, 'SHA256SUMS'), 'utf8'),
    digest(installer, 'hex') + '  CloudShop.html\n' + digest(program, 'hex') + '  cloud-shop.mjs\n')
  for (const wizard of [html, installer]) {
    assert.match(wizard, /手动 D1 版和快捷版都可以稍后连接 Telegram/)
    assert.match(wizard, /钱包直连、自托管或第三方委托、官方托管三种方案之一.*SHOP_RPC_URL/)
    assert.match(wizard, /网页店入口.*web.*只需.*SHOP_TREASURY.*EVM 公开地址.*开店无需钱包私钥/)
    assert.match(wizard, /双栏入口.*TELEGRAM_BOT_TOKEN.*skip/)
    assert.match(wizard, /独立低余额 Gas 钱包.*严禁使用收款钱包私钥或助记词.*切勿在本页或店铺后台输入私钥/)
    assert.match(wizard, /快捷版内置自动归集执行器.*店铺 Worker.*只新增一个 Secret.*SWEEP_PRIVATE_KEY.*SHOP_TREASURY.*eoa:.*同一部署/)
    assert.match(wizard, /手动 D1 版或需要隔离密钥的快捷版.*独立归集执行器.*同一 Cloudflare 账号.*私有仓库.*后台项目名.*SWEEP_TREASURY.*eoa:.*SWEEP_PRIVATE_KEY/)
    assert.match(wizard, /先停旧执行器.*待确认交易.*merchant-sweep\.md.*仅观察/)
    assert.doesNotMatch(wizard, /<(?:input|textarea)\b[^>]*SWEEP_PRIVATE_KEY/i)
    assert.match(wizard, /skip[\s\S]+0x…[\s\S]+Data Studio[\s\S]+eoa:0x…/)
    assert.ok(wizard.includes(`<b>${version}</b> 新店默认只收 BSC USDT，零售底价为 0.1 USDT`))
    assert.match(wizard, /没有预选项.*SHOP_RPC_URL.*升级保留原方案和历史订单/)
    assert.match(wizard, /直连和委托默认手动归集.*官方托管单不进入商家自动归集队列/)
    assert.doesNotMatch(wizard, /开发预览|本预览版/)
    assert.match(wizard, /Base USDC.*v2 旧店保留 1 USDT.*试算费用不会授权扣款/)
    assert.match(wizard, /去私聊配对[\s\S]+Start/)
  }
  assert.ok(installer.includes(`内置 CloudShop ${version} 手动 D1 版。`))
  assert.match(installer, /已有 D1 店铺请先备份.*原 Worker.*保留数据库绑定、密钥和定时任务/)
  assert.ok(installer.includes('从公开分支一键部署'))
  assert.ok(installer.includes('固定版本请使用本页内置的 D1 程序或随包源码'))
  const template = 'https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop'
  const targets = [...installer.matchAll(/href="(https:\/\/deploy\.workers\.cloudflare\.com\/[^"]+)"/g)]
  assert.deepEqual(targets.map(m => m[1]), [template + '/tree/web', template])
  assert.match(installer, /只填收款地址开店 ↗.*接入 Telegram 或自建演示店 ↗/)
  verifyPolicy(installer)
  await checkMerchantLinks(installer)
})

test('legacy setup and malformed or extra fields leave first-product selection at its original default', () => {
  for (const hash of [
    undefined, '', '#setup', '#overview', '#settings?source=supplier', '#setup?source=unknown',
    '#setup?source=Supplier', '#setup?source=%73upplier', '#setup?source=supplier&source=stock',
    '#setup?source=supplier&key=' + fixture, '#setup?source=supplier?other', '#setup?source=supplier/',
  ]) assert.equal(setupSource(hash), null)
})
