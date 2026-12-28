import { DurableObject } from 'cloudflare:workers'
import { merchantTick } from './runner.js'

export class SweepKit extends DurableObject {
  #running = false

  constructor(state, env, queue, treasury) {
    const { SWEEP_PRIVATE_KEY } = env
    super(state, {
      SHOP_QUEUE: queue,
      SWEEP_TREASURY: treasury,
      SWEEP_PRIVATE_KEY,
      SWEEP_RPC_URL_1: env.SWEEP_RPC_URL_1,
      SWEEP_RPC_URL_56: env.SWEEP_RPC_URL_56,
      SWEEP_RPC_URL_8453: env.SWEEP_RPC_URL_8453,
      SWEEP_RPC_URL_42161: env.SWEEP_RPC_URL_42161,
    })
  }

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
