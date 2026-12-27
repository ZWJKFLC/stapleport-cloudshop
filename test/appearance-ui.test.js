import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { appearancePage } from '../public/admin/appearance.js'
import { Element } from './basket-browser-fixture.js'

class Control extends Element {
  get tagName() {
    return this.tag.toUpperCase()
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  elements = {
    namedItem: (name) => this.querySelectorAll('input').find((item) => item.attrs.name === name && item.checked),
  }
}

function environment(t, ...responses) {
  const calls = []
  const saved = []
  const document = {
    createElement: (tag) => new Control(tag),
    createElementNS: (_, tag) => new Control(tag),
    querySelector: () => null,
  }
  for (const [key, value] of Object.entries({ Node: Control, document })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before)
      else delete globalThis[key]
    })
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([options.method, path, options.body && JSON.parse(options.body)])
    const reply = responses.shift()
    return reply instanceof Response ? reply : Response.json(reply)
  })
  const draw = (demo = false) => appearancePage({
    data: { shop: { name: '<b>书店</b>', support: 'private', treasury: 'private' } },
    sync: (...args) => saved.push(args),
    demo,
  })
  return { draw, calls, saved }
}

function choose(view, value) {
  const inputs = view.querySelectorAll('input')
  for (const input of inputs) input.checked = input.value === value
  inputs.find((input) => input.checked).events.change()
}

async function save(view) {
  view.submit()
  await setImmediate()
}

const initial = { theme: 'night', version: 0 }
const path = '/api/admin/appearance'

test('the appearance form previews fixed themes locally and submits only a theme and the original version', async (t) => {
  const { draw, calls, saved } = environment(t, initial, { ok: true, version: 1 })
  const view = await draw()
  const inputs = view.querySelectorAll('input')
  const preview = view.querySelector('.appearance-sample')
  const submit = view.querySelector('button')
  assert.deepEqual(inputs.map((input) => input.value), ['night', 'paper', 'plum'])
  assert(inputs.every((input) => input.attrs.type === 'radio' && input.attrs.name === 'theme'))
  assert.equal(inputs[0].attrs.checked, '')
  assert.equal(preview.attrs['data-palette'], 'night')
  assert.equal(submit.disabled, true)
  assert.match(preview.textContent, /<b>书店<\/b>.*USDT.*立即购买/)
  assert(!view.textContent.includes('private'))
  assert(!preview.querySelector('b'))
  assert(!preview.querySelector('button'))
  assert(!preview.querySelector('a'))
  assert.deepEqual(view.querySelectorAll('a').map((item) => item.attrs.href), ['#settings', '/'])
  choose(view, 'paper')
  assert.equal(submit.disabled, false)
  assert.equal(preview.attrs['data-palette'], 'paper')
  assert.match(view.textContent, /晴蓝纸面 · 未保存/)
  choose(view, 'night')
  await save(view)
  assert.equal(submit.disabled, true)
  choose(view, 'plum')
  assert.equal(preview.attrs['data-palette'], 'plum')
  assert.deepEqual(calls, [['GET', path, undefined]])
  await save(view)
  assert.deepEqual(calls[1], ['POST', path, { theme: 'plum', version: 0 }])
  assert.deepEqual(saved, [['settings/appearance', '店面外观已更新']])
})

test('the demo displays its current theme but cannot apply a different one', async (t) => {
  const { draw, calls, saved } = environment(t, { theme: 'paper', version: 3 })
  const view = await draw(true)
  assert(view.querySelectorAll('input').every((control) => control.disabled))
  assert(!view.querySelector('button'))
  choose(view, 'plum')
  await save(view)
  assert.equal(view.querySelector('.appearance-sample').attrs['data-palette'], 'paper')
  assert.deepEqual(calls, [['GET', path, undefined]])
  assert.deepEqual(saved, [])
})

test('a conflict or an unconfirmed update requires a refresh before another write', async (t) => {
  const { draw, calls, saved } = environment(t,
    initial, Response.json({ error: 'conflict' }, { status: 409 }),
    initial, { ok: true, version: 0 },
  )
  for (const text of [/其他页面已修改外观/, /未能确认保存结果/]) {
    const view = await draw()
    choose(view, 'paper')
    await save(view)
    assert.match(view.textContent, text)
    assert(view.querySelectorAll('input').every((control) => control.disabled))
    await save(view)
    const refresh = view.querySelector('button')
    assert.equal(refresh.textContent, '刷新外观')
    refresh.events.click()
  }
  assert.deepEqual(calls.map(([method]) => method), ['GET', 'POST', 'GET', 'POST'])
  assert.deepEqual(saved, [['settings/appearance'], ['settings/appearance']])
})

test('invalid styles, URLs and versions cannot enter the preview', async (t) => {
  const bad = [
    { theme: 'https://invalid.example/', version: 1 },
    { theme: 'night; display:none', version: 1 },
    { theme: '<style>', version: 1 },
    { theme: 'night', version: -1 },
    { theme: 'night', version: '0' },
  ]
  const { draw, calls } = environment(t, ...bad)
  for (const response of bad) await assert.rejects(draw(), { code: 'unavailable' }, response.theme)
  assert(calls.every(([method, url]) => method === 'GET' && url === path))
})

test('each preview uses the same colors as the public store without loading store styles into the dashboard', () => {
  const buyer = readFileSync(new URL('../public/store/themes.css', import.meta.url), 'utf8')
  const preview = readFileSync(new URL('../public/admin/appearance.css', import.meta.url), 'utf8')
  const values = (css, selector) => {
    const block = css.split(selector + ' {')[1].split('}')[0]
    return Object.fromEntries(Array.from(block.matchAll(/--([\w-]+):\s*(#[0-9a-f]+);/g), ([, key, color]) => [key, color]))
  }
  const defaults = values(buyer, ':root')
  const keys = { bg: 'bg', card: 'layer', text: 'ink', muted: 'muted', accent: 'mint', ink: 'deep', sun: 'orange' }
  for (const theme of ['night', 'paper', 'plum']) {
    const actual = values(preview, "[data-palette='" + theme + "']")
    const expected = theme === 'night' ? defaults : { ...defaults, ...values(buyer, ":root[data-theme='" + theme + "']") }
    for (const [sample, token] of Object.entries(keys)) {
      assert(expected[token])
      assert.equal(actual['sample-' + sample], expected[token])
    }
  }
  assert.doesNotMatch(preview, /@import|url\(/)
})
