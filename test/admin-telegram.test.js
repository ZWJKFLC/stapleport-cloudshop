import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { telegramReturn } from '../public/admin/shop.js'
import { telegramDestination, telegramPage, telegramStatus } from '../public/admin/telegram.js'
import { message } from '../public/admin/values.js'

const missing = { configured: false, stage: 'missing' }
const idle = { configured: true, stage: 'idle' }
const botUsername = 'StoreDemo_bot'
const expiresAt = Math.floor(Date.now() / 1000) + 600
const pending = { ...idle, stage: 'pending', botUsername, expiresAt }
const pairUrl = 'https://t.me/' + botUsername + '?start=bind_' + 'a'.repeat(32)
const confirm = { ...pending, stage: 'confirm', candidateId: '23456789' }
const bound = { ...idle, stage: 'bound', botUsername, ownerId: confirm.candidateId }
const key = 'admin_' + '5'.repeat(64)

test('Telegram return links keep only recognized onboarding choices and settings sections', () => {
  for (const path of ['#setup?source=supplier', '#setup?source=stock']) {
    assert.equal(telegramReturn(path, false), path)
    assert.equal(telegramReturn(path, true), '#settings')
  }
  assert.equal(telegramReturn('#settings/checks', true), '#settings/checks')
  for (const path of ['', '#telegram', '#setup?source=stock&key=' + key, 'https://other.test/']) {
    assert.equal(telegramReturn(path, false), '#setup')
    assert.equal(telegramReturn(path, true), '#settings')
  }
})

test('only live links to the verified bot can leave the merchant page', () => {
  const state = telegramStatus({ ...pending, pairUrl, ownerId: '123', key })
  assert.equal(state.deadline, expiresAt * 1000)
  assert.doesNotMatch(JSON.stringify(state), /admin_|bind_|"123"/)
  assert.equal(telegramDestination(state, pairUrl), pairUrl)
  assert.equal(telegramDestination(state, pairUrl, state.deadline), null)
  assert.equal(telegramDestination(telegramStatus(confirm), pairUrl), null)
  assert.equal(
    telegramDestination(telegramStatus(bound), pairUrl),
    'https://t.me/StoreDemo_bot?start=openstore',
  )
  for (const invalid of [
    undefined,
    [pairUrl],
    pairUrl.replace('https:', 'http:'),
    pairUrl.replace('t.me', 't.me.other.test'),
    pairUrl.replace('t.me', 't.me@other.test'),
    pairUrl.replace(botUsername, 'Other_bot'),
    pairUrl.replace('bind_', 'bind_A'),
    pairUrl.slice(0, -1),
    pairUrl + '?',
    pairUrl + '#',
    pairUrl + '\n',
    pairUrl + '&token=' + key,
  ])
    assert.equal(telegramDestination(state, invalid), null)
  for (const invalid of [
    { stage: 'unknown' },
    { configured: 'true' },
    { configured: false },
    { botUsername: '../redirect' },
    { botUsername: 'bot?url=' + key },
    { botUsername: '@Other_bot' },
    { ownerId: key },
    { candidateId: 12345 },
    { candidateId: '<bad>' },
    { expiresAt: String(expiresAt) },
    { expiresAt: expiresAt * 1000 },
  ])
    assert.throws(() => telegramStatus({ ...pending, ...invalid }), { code: 'unavailable' })
})

class Element extends EventTarget {
  attributes = new Map()
  children = []
  isConnected = true
  value = ''
  classList = { add() {}, remove() {} }
  elements = { namedItem: (name) => this.querySelector('[name=' + name + ']') }

  constructor(name) {
    super()
    this.tagName = name.toUpperCase()
  }
  setAttribute(key, value) {
    this.attributes.set(key, String(value))
  }
  getAttribute(key) {
    return this.attributes.get(key)
  }
  removeAttribute(key) {
    this.attributes.delete(key)
  }
  append(...items) {
    this.children.push(...items)
  }
  replaceChildren(...items) {
    this.children = items
  }
  get textContent() {
    return this.children.map((child) => child.textContent ?? child).join('')
  }
  querySelectorAll(selector) {
    const attr = /^\[(\w+)=(\w+)\]$/.exec(selector)
    return this.children.flatMap((item) => {
      if (!(item instanceof Element)) return []
      const matches = attr
        ? item.getAttribute(attr[1]) === attr[2]
        : selector.startsWith('#')
          ? item.getAttribute('id') === selector.slice(1)
          : item.tagName === selector.toUpperCase()
      return [...(matches ? [item] : []), ...item.querySelectorAll(selector)]
    })
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0]
  }
  async fire() {
    this.dispatchEvent(new Event(this.tagName === 'FORM' ? 'submit' : 'click', { cancelable: true }))
    await setImmediate()
  }
  requestSubmit() {
    return this.fire()
  }
  focus() {}
  scrollIntoView() {}
}

async function screen(t, ...responses) {
  const main = new Element('main')
  const calls = []
  const find = (selector) => main.querySelector(selector)
  const button = (text) => main.querySelectorAll('button').find((item) => item.textContent === text)
  const anchor = (text) => main.querySelectorAll('a').find((item) => item.textContent === text)
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, options.method, options.body && JSON.parse(options.body)])
    const telegram = await responses.shift()
    if (typeof telegram === 'string') return Response.json({ error: telegram }, { status: 403 })
    return Response.json({ ok: true, telegram })
  })
  globalThis.Node = Element
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: (name) => new Element(name),
    createElementNS: (_, name) => new Element(name),
    querySelector: () => null,
  })
  const close = telegramPage(main, new Element('a'))
  t.after(() => {
    close()
    delete globalThis.document
    delete globalThis.Node
  })
  await setImmediate()
  return { main, find, calls, button, anchor, close }
}

test('binding requires a connection, read-only account check, code and matching ID', async (t) => {
  const { main, find, calls, button, anchor } = await screen(
    t,
    missing,
    idle,
    { ...pending, pairUrl },
    pending,
    confirm,
    'telegram_code',
    bound,
    { ...idle, webhookRemoved: false },
  )
  assert.match(main.textContent, /BotFather.*TELEGRAM_BOT_TOKEN.*Worker Secret/)
  assert.equal(find('input'), undefined)
  assert.equal(find('#telegram-connect'), undefined)
  assert.equal(anchor('打开 @BotFather').getAttribute('href'), 'https://t.me/BotFather')
  await button('刷新状态').fire()
  assert.match(main.textContent, /Webhook/)
  await find('#telegram-connect').fire()
  const pair = anchor('去私聊配对')
  assert.equal(pair.getAttribute('href'), pairUrl)
  assert.equal(pair.getAttribute('rel'), 'noopener noreferrer')
  assert.equal(pair.getAttribute('target'), '_blank')
  assert.equal(button('确认绑定'), undefined)
  assert.equal(find('[name=code]').getAttribute('autocomplete'), 'one-time-code')
  await find('#telegram-confirm').fire()
  assert.equal(anchor('去私聊配对').getAttribute('href'), pairUrl)
  find('[name=code]').value = '012345'
  await find('#telegram-confirm').fire()
  assert.equal(pair.getAttribute('href'), undefined)
  assert.equal(anchor('去私聊配对'), undefined)
  assert.match(main.textContent, /待绑定账号 ID23456789.*核对/)
  assert.equal(find('[name=code]').value, '012345')
  await find('#telegram-confirm').fire()
  assert.match(main.textContent, /配对码有误/)
  assert.equal(find('[name=code]').value, '')
  find('[name=code]').value = key
  await find('#telegram-confirm').fire()
  assert.equal(calls.length, 6)
  find('[name=code]').value = '654321'
  await find('#telegram-confirm').fire()
  assert.match(main.textContent, /已绑定.*\/openstore.*\/stock.*\/orders.*\/tickets/)
  const bot = anchor('打开我的机器人')
  assert.equal(bot.getAttribute('href'), 'https://t.me/StoreDemo_bot?start=openstore')
  assert.equal(bot.getAttribute('rel'), 'noopener noreferrer')
  const input = find('[name=key]')
  input.value = 'shop_' + '0'.repeat(64)
  await find('#telegram-disconnect').fire()
  assert.equal(input.value, '')
  assert.equal(calls.length, 7)
  input.value = key
  await find('#telegram-disconnect').fire()
  assert.equal(input.value, '')
  assert.match(main.textContent, /本店已断开.*deleteWebhook/)
  assert.doesNotMatch(main.textContent, /admin_5|bind_|654321/)
  const read = ['/api/admin/telegram', 'GET', undefined]
  assert.deepEqual(calls, [
    read,
    read,
    ['/api/admin/telegram/connect', 'POST', {}],
    read,
    read,
    ['/api/admin/telegram/confirm', 'POST', { code: '012345', candidateId: '23456789' }],
    ['/api/admin/telegram/confirm', 'POST', { code: '654321', candidateId: '23456789' }],
    ['/api/admin/telegram/disconnect', 'POST', { key }],
  ])
})

test('refresh never restores a link from GET or carries the code to a different account', async (t) => {
  const { main, find, button, anchor } = await screen(
    t,
    { ...pending, pairUrl },
    confirm,
    { ...confirm, candidateId: '98765432' },
    'telegram_expired',
  )
  assert.equal(anchor('去私聊配对'), undefined)
  assert.ok(button('重新连接'))
  await find('#telegram-confirm').fire()
  find('[name=code]').value = '123456'
  await button('刷新状态').fire()
  assert.equal(find('[name=code]').value, '')
  assert.match(main.textContent, /98765432/)
  find('[name=code]').value = '123456'
  await find('#telegram-confirm').fire()
  assert.equal(find('[name=code]'), undefined)
  assert.match(main.textContent, /过期/)
})

test('return from Telegram reads the account once and never confirms without a click', async (t) => {
  const { anchor, calls, button, find, close } = await screen(t, idle, { ...pending, pairUrl }, confirm)
  const visibility = async (state) => {
    document.visibilityState = state
    document.dispatchEvent(new Event('visibilitychange'))
    await setImmediate()
  }
  await find('#telegram-connect').fire()
  await visibility('visible')
  assert.equal(calls.length, 2)
  await anchor('去私聊配对').fire()
  await visibility('hidden')
  assert.equal(calls.length, 2)
  await visibility('visible')
  assert.equal(calls.length, 3)
  assert.equal(calls[2][1], 'GET')
  assert.ok(button('确认绑定'))
  await visibility('visible')
  close()
  await visibility('visible')
  assert.equal(calls.length, 3)
})

test('expired pairing and changed deployment block confirmation but still allow revocation', async (t) => {
  const { main, find, calls, button } = await screen(
    t,
    confirm,
    { ...pending, expiresAt: 1 },
    { configured: false, stage: 'mismatch' },
    missing,
  )
  t.mock.method(Date, 'now', () => expiresAt * 1000)
  find('[name=code]').value = '123456'
  await find('#telegram-confirm').fire()
  assert.equal(calls.length, 1)
  assert.match(main.textContent, /过期/)
  assert.equal(find('#telegram-confirm'), undefined)
  await button('刷新状态').fire()
  assert.ok(find('#telegram-disconnect'))
  assert.equal(find('#telegram-confirm'), undefined)
  await button('刷新状态').fire()
  assert.match(main.textContent, /域名已变更/)
  assert.equal(find('#telegram-connect'), undefined)
  find('[name=key]').value = key
  await find('#telegram-disconnect').fire()
  assert.match(main.textContent, /本店已断开/)
})

test('leaving the page clears pairing data and ignores an in-flight status response', async (t) => {
  const outstanding = Promise.withResolvers()
  const { main, find, anchor, close } = await screen(t, idle, { ...pending, pairUrl }, outstanding.promise)
  await find('#telegram-connect').fire()
  const pair = anchor('去私聊配对')
  const code = find('[name=code]')
  const input = find('[name=key]')
  code.value = '123456'
  input.value = key
  await find('#telegram-confirm').fire()
  close()
  assert.equal(code.value, '')
  assert.equal(input.value, '')
  assert.equal(pair.getAttribute('href'), undefined)
  outstanding.resolve(confirm)
  await setImmediate()
  assert.doesNotMatch(main.textContent, /23456789|123456|bind_/)
  assert.equal(find('input'), undefined)
})

test('a changed token or domain during pairing invalidates the pending confirmation', async (t) => {
  const { find, main } = await screen(t, confirm, 'telegram_mismatch')
  find('[name=code]').value = '123456'
  await find('#telegram-confirm').fire()
  assert.equal(find('#telegram-confirm'), undefined)
  assert.equal(find('#telegram-connect'), undefined)
  assert.ok(find('#telegram-disconnect'))
  assert.match(main.textContent, /域名已变更/)
  assert.doesNotMatch(main.textContent, /23456789/)
})

test('Telegram errors are actionable and do not expose server details', () => {
  const errors = [
    'missing',
    'token',
    'origin',
    'busy',
    'in_use',
    'unavailable',
    'expired',
    'wait',
    'code',
    'mismatch',
  ]
  for (const code of errors) {
    const text = message({ code: 'telegram_' + code, detail: key })
    assert.notEqual(text, message({ code: 'unknown' }))
    assert.doesNotMatch(text, /admin_5/)
  }
})
