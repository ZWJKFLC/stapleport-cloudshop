import { getShop } from '../public/store/api.js'

export class Element {
  constructor(tag) {
    this.tag = tag
    this.children = []
    this.events = {}
    this.attrs = {}
    this.value = ''
  }
  setAttribute(key, value) {
    this.attrs[key] = String(value)
    if (key === 'value') this.value = String(value)
    if (key === 'disabled') this.disabled = true
  }
  addEventListener(type, fn) {
    this.events[type] = fn
  }
  append(...nodes) {
    this.children.push(...nodes)
  }
  replaceChildren(...nodes) {
    this.children = nodes
  }
  get textContent() {
    return this.children
      .map((child) => (child instanceof Element ? child.textContent : String(child)))
      .join('')
  }
  set textContent(text) {
    this.children = [text]
  }
  get valueAsNumber() {
    return this.value === '' ? NaN : Number(this.value)
  }
  input(value) {
    this.value = value
    this.events.input()
  }
  get childElementCount() {
    return this.children.filter((child) => child instanceof Element).length
  }
  get nodes() {
    return [this, ...this.children.flatMap((child) => (child instanceof Element ? child.nodes : []))]
  }
  field(id) {
    return this.nodes.find((node) => node.attrs.id === id)
  }
  matching(id) {
    return this.nodes.filter((node) => node.attrs['data-testid'] === id)
  }
  querySelectorAll(selector) {
    const [name, filter] = selector.split(':')
    return this.nodes.filter((node) => {
      if (filter === 'enabled' && node.disabled) return false
      return name.startsWith('.') ? node.attrs.class?.split(' ').includes(name.slice(1)) : node.tag === name
    })
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0]
  }
  focus() {
    document.activeElement = this
  }
  submit() {
    return this.nodes.find((node) => node.tag === 'form').events.submit({ preventDefault() {} })
  }
}

export function browser(t, shop) {
  const storage = new Map()
  const calls = []
  const pages = []
  const globals = {
    document: {
      createElement: (tag) => new Element(tag),
      createElementNS: (_, tag) => new Element(tag),
    },
    window: new EventTarget(),
    location: { assign: (url) => pages.push(url) },
    localStorage: {
      get length() {
        return storage.size
      },
      key: (n) => [...storage.keys()][n],
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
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
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const body = options.body && JSON.parse(options.body)
    const proof = options.headers.Authorization?.slice(7)
    calls.push({ path, body, proof })
    return shop.request(path, body, proof)
  })
  return { calls, pages, storage }
}

export async function documentFor(shop, path) {
  const html = await (await shop.request(path)).text()
  const nodes = new Map()
  const scripts = /<script id="(store-data|store-schema)" nonce="[a-f0-9]+" type="([^"]+)">([\s\S]*?)<\/script>/g
  for (const [, id, type, textContent] of html.matchAll(scripts))
    nodes.set(id, { tagName: 'SCRIPT', type, textContent })
  return { getElementById: (id) => nodes.get(id) }
}

export async function rendered(shop, path) {
  return getShop(path, await documentFor(shop, path))
}
