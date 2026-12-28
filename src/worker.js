import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { handle, tick } from './index.js'
import { merchantExchange } from './merchant/queue.js'
import { walletClaim } from './wallet-claim.js'
import { initialize } from './quick.js'
import { sqlite } from './sqlite.js'
import { json, Problem, requireThat, shopSecret } from './basic.js'
export { ShopVault } from './vault.js'

const name = 'store'
const minute = 60_000

export class MerchantQueue extends WorkerEntrypoint {
  exchange(input) {
    return this.env.SHOP_STORE.getByName(name).merchantExchange(input)
  }
}

export class ShopStore extends DurableObject {
  constructor(state, env) {
    super(state, env)
    this.#db = sqlite(state.storage)
  }

  #db
  #runtime = null

  async #start() {
    const vault = this.env.SHOP_VAULT.getByName(name)
    const response = await vault.fetch('https://vault.internal/key')
    requireThat(response.ok, 503, 'setup_required')
    const env = {
      DB: this.#db,
      SHOP_KEY: shopSecret({ SHOP_KEY: await response.text() }),
      TELEGRAM_BOT_TOKEN: this.env.TELEGRAM_BOT_TOKEN === 'skip' ? undefined : this.env.TELEGRAM_BOT_TOKEN,
      SHOP_TREASURY: this.env.SHOP_TREASURY,
    }
    const { demo } = await initialize({ db: this.#db, env })
    if (demo) {
      env.TELEGRAM_BOT_TOKEN = undefined
    } else {
      env.SHOP_RPC_URL = this.env.SHOP_RPC_URL
      env.SHOP_RPC_URL_1 = this.env.SHOP_RPC_URL_1
      env.SHOP_RPC_URL_8453 = this.env.SHOP_RPC_URL_8453
      env.SHOP_RPC_URL_42161 = this.env.SHOP_RPC_URL_42161
    }
    if (!demo && (await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + minute)
    return { env, options: { quick: true, demo, walletClaim } }
  }

  async #load() {
    if (!this.#runtime) this.#runtime = this.#start()
    const current = this.#runtime
    try {
      return await current
    } catch (error) {
      if (this.#runtime === current) this.#runtime = null
      throw error
    }
  }

  async fetch(request) {
    let runtime
    try {
      runtime = await this.#load()
    } catch (error) {
      const setupError = error instanceof Problem ? error : new Problem(503, 'setup_required')
      return handle(request, { DB: this.#db }, { quick: true, setupError })
    }
    return handle(request, runtime.env, runtime.options)
  }

  async merchantExchange(input) {
    const { env, options } = await this.#load()
    return merchantExchange(env, input, options)
  }

  async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + minute)
    const { env, options } = await this.#load()
    if (!options.demo) await tick(env, options)
  }
}

export default {
  async fetch(request, env) {
    try {
      return await env.SHOP_STORE.getByName(name).fetch(request)
    } catch {
      return json({ error: 'unavailable' }, 503)
    }
  },
}
