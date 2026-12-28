import { DurableObject } from 'cloudflare:workers'
import { merchantTick } from './runner.js'

export class MerchantSigner extends DurableObject {
  #running = false

  async tick() {
    if (this.#running) return { state: 'waiting', reason: 'busy' }
    this.#running = true
    try {
      return await merchantTick(this.env)
    } finally {
      this.#running = false
    }
  }
}

export default {
  async scheduled(_event, env) {
    await env.SWEEP_ENGINE.getByName('signer').tick()
  },
}
