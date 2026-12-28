import { SweepKit } from './kit.js'

export class MerchantSigner extends SweepKit {
  constructor(state, env) {
    super(state, env, env.SHOP_QUEUE, env.SWEEP_TREASURY)
  }
}

export default {
  async scheduled(_event, env) {
    await env.SWEEP_ENGINE.getByName('signer').tick()
  },
}
