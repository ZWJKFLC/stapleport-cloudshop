import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { applyTheme } from '../public/store/themes.js'
import { browser, documentFor, Element } from './basket-browser-fixture.js'
import { local, merchant, store } from './shop-fixture.js'

test('only preset names set a theme and the browser color scheme', () => {
  const html = new Element('html')
  const meta = {}
  const doc = {
    documentElement: html,
    querySelector: (selector) => selector === 'meta[name="color-scheme"]' && meta,
  }
  for (const theme of ['paper', 'plum', 'night', undefined, 'PAPER', 'url(x)', ['paper'], {}, null]) {
    applyTheme(theme, doc)
    const name = ['paper', 'plum'].includes(theme) ? theme : 'night'
    assert.deepEqual(html.attrs, { 'data-theme': name })
    assert.equal(meta.content, name === 'paper' ? 'light' : 'dark')
  }
})

test('storefront uses the embedded theme and refreshes it on shop and summary requests', async (t) => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local() }))
  const { calls, storage } = browser(t, s)
  const html = new Element('html')
  const meta = {}
  document.documentElement = html
  document.querySelector = (selector) => selector === 'meta[name="color-scheme"]' && meta
  async function open(path, expected) {
    const page = await documentFor(s, path)
    const app = new Element('div')
    app.dataset = {}
    app.textContent = 'SSR'
    const mounted = Promise.withResolvers()
    app.replaceChildren = mounted.resolve
    document.getElementById = (key) => (key === 'app' ? app : page.getElementById(key))
    location.pathname = path
    await import('../public/store/app.js?theme=' + encodeURIComponent(path))
    await mounted.promise
    assert.equal(html.attrs['data-theme'], expected)
    assert.equal(meta.content, expected === 'paper' ? 'light' : 'dark')
  }
  await s.admin('appearance', { version: 0, theme: 'paper' })
  await open('/', 'paper')
  await s.admin('appearance', { version: 1, theme: 'plum' })
  await open('/p/' + id, 'plum')
  assert.deepEqual(calls, [])
  await s.admin('appearance', { version: 2, theme: 'paper' })
  await open('/basket', 'paper')
  fetch.mock.mockImplementationOnce(() => Promise.reject(new Error('offline')))
  await open('/orders', 'paper')
  await s.admin('appearance', { version: 3, theme: 'night' })
  await open('/order/o_example', 'night')
  assert.deepEqual(calls.map((call) => call.path), ['/api/shop', '/api/shop?summary=1'])
  assert.equal(storage.size, 0)
})

function rgb(hex) {
  return hex.slice(1).match(/../g).map((pair) => parseInt(pair, 16))
}

function luminance(channels) {
  const [r, g, b] = channels.map((channel) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function mix(base, tint, alpha) {
  return base.map((channel, i) => channel + (tint[i] - channel) * alpha)
}

test('text, controls, selections and warnings retain contrast in every preset', () => {
  const css = readFileSync(new URL('../public/store/themes.css', import.meta.url), 'utf8')
  assert.doesNotMatch(css, /url\s*\(|@import/i)
  const presets = {}
  for (const [, name = 'night', block] of css.matchAll(/:root(?:\[data-theme='(\w+)'\])?\s*\{([^}]*)\}/g)) {
    presets[name] = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v]))
  }
  assert.deepEqual(Object.keys(presets).sort(), ['night', 'paper', 'plum'])
  for (const name of Object.keys(presets)) {
    const palette = { ...presets.night, ...presets[name] }
    const color = (key) => rgb(palette[key])
    function check(key, base, minimum = 4.5) {
      const text = luminance(color(key))
      const background = luminance(base)
      const ratio = (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05)
      assert(ratio >= minimum, name + ' ' + key + ' on ' + base + ' ratio ' + ratio.toFixed(2))
    }
    for (const surface of ['bg', 'layer', 'soft', 'field']) {
      const base = color(surface)
      for (const text of ['ink', 'sub', 'muted', 'mint', 'orange']) check(text, base)
      check('control', base, 3)
    }
    const warning = palette['warning-rgb'].split(' ').map(Number)
    const [r, g, b, opacity] = palette.wash.match(/\d+/g).map(Number)
    for (const base of [color('bg'), color('layer')]) {
      check('orange', mix(base, warning, 0.08))
      check('mint', mix(base, [r, g, b], opacity / 100))
    }
    const tint = palette['hover-tint'] === 'white' ? [255, 255, 255] : color('hover-tint')
    check('deep', color('mint'))
    check('deep', mix(color('mint'), tint, 0.22))
  }
})
