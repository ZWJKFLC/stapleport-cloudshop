import assert from 'node:assert/strict'
import { database } from './database.js'
import { adminKey, id, micro } from '../src/basic.js'
import { handle, tick } from '../src/index.js'

export const proof = () => 'wc_' + id() + id()
export const treasury = '0x' + 'a'.repeat(40)
export const merchant = (extra = {}) => ({
  name: '海盐数字商铺',
  treasury,
  open: true,
  paymentMode: 'hosted',
  support: 'help@example.org',
  ...extra,
})
export const local = (extra = {}) => ({
  name: '工作手册 · 激活码',
  category: '授权码',
  price: '5.25',
  codes: ['SEA-LICENSE-01'],
  ...extra,
})
export const purchase = (productId, extra = {}) => ({ productId, quantity: 1, price: '5.25', ...extra })
export const raw = (price) => String(BigInt(micro(price, 0, 10000000000000)) * 1000000000000n)
export const hash = () => '0x' + id() + id()

export function simulated() {
  let now = Date.now()
  const records = new Map()
  const payments = {
    async issuePayment(input) {
      const found = records.get(input.channel)
      if (found) return found.out
      const out = {
        collectId: 'demo_' + input.channel,
        address: '0x' + id() + id().slice(0, 8),
        expiresAt: input.createdAt + 1800000,
      }
      records.set(input.channel, {
        out,
        input,
        state: 'pending',
        received: '0',
        swept: '0',
        queries: 0,
        sweepQueries: 0,
      })
      return out
    },
    async checkPayment(input) {
      const r = records.get(input.channel)
      if (input.verified) r.sweepQueries++
      else r.queries++
      assert.equal(r.input.mode, input.mode)
      assert.equal(r.input.treasury, input.treasury)
      assert.equal(r.out.address, input.address)
      assert.equal(r.input.amount, input.amount)
      if (r.error) throw new Error('offline')
      const state = r.state === 'pending' && now >= r.out.expiresAt ? 'expired' : r.state
      return {
        state,
        received: r.received,
        swept: r.swept,
        block: 100 + r.queries + r.sweepQueries,
        blockHash: hash(),
        time: now,
        ...r.extra,
      }
    },
  }
  function record(address) {
    const row = [...records.values()].find((r) => r.out.address === address)
    assert(row, 'invoice was issued')
    return row
  }
  function fund(address, extra = {}) {
    const row = record(address)
    Object.assign(row, { received: raw(row.input.amount), state: 'funded', ...extra })
    return row
  }
  return {
    payments,
    clock: () => now,
    step: (ms = 15000) => {
      now += ms
    },
    record,
    records,
    fund,
  }
}

export async function client(send, env, origin = 'https://store.example') {
  let cookie = ''
  const key = await adminKey(env)
  async function request(path, body, auth, extra = {}) {
    const headers = { accept: 'application/json', 'cf-connecting-ip': '192.0.2.1' }
    if (auth === 'admin') headers.cookie = cookie
    else if (auth) headers.authorization = 'Bearer ' + auth
    if (body !== undefined) Object.assign(headers, { origin, 'content-type': 'application/json' })
    const res = await send(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...headers, ...extra },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    return res
  }
  async function data(path, body, auth, extra) {
    const res = await request(path, body, auth, extra)
    const result = await res.json()
    assert.equal(res.status, 200, path + ' ' + (result.error ?? ''))
    return result
  }
  const admin = (path, body) => data('/api/admin/' + path, body, 'admin')
  const login = () => admin('login', { key })
  const open = async (setup) => {
    await login()
    return admin('shop', setup)
  }
  const order = async (bearer, body, extra) => (await data('/api/orders', body, bearer, extra)).order
  const lookup = async (bearer) => (await data('/api/order', undefined, bearer)).order
  const refresh = async (bearer) => (await data('/api/order/refresh', {}, bearer)).order
  const details = async (id) => (await admin('orders/' + id)).order
  const dash = () => admin('dashboard')
  return {
    origin,
    request,
    data,
    key,
    admin,
    login,
    open,
    order,
    lookup,
    refresh,
    details,
    dash,
    cookie: () => cookie,
  }
}

export async function store(t, overrides = {}) {
  const env = { SHOP_KEY: 'shop_' + id() + id(), DB: overrides.db ?? database(), ...overrides.env }
  const sim = overrides.sim ?? simulated()
  const origin = overrides.origin ?? 'https://store.example'
  const options = {
    payments: sim.payments,
    clock: sim.clock,
    vendorFetch: async () => {
      throw new Error('outbound disabled')
    },
    ...overrides.options,
  }
  const send = (req) => handle(req, env, options)
  const remote = (url, init) => {
    assert.equal(new URL(url).origin, origin)
    return send(new Request(url, init))
  }
  if (!overrides.db) t?.after(() => env.DB.close())
  return {
    ...(await client(send, env, origin)),
    env,
    sim,
    options,
    send,
    remote,
    tick: () => tick(env, options),
  }
}
export async function error(res, status, code) {
  const r = await res
  const data = await r.json()
  assert.equal(r.status, status, JSON.stringify(data))
  assert.deepEqual(data, { error: code })
}
