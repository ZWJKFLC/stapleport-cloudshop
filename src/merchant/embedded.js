import { SweepKit } from './kit.js'
import { merchantIdentity } from './runner.js'

export class SweepExecutor extends SweepKit {
  constructor(state, env) {
    const { SHOP_STORE, SHOP_TREASURY } = env
    const treasury = typeof SHOP_TREASURY === 'string' ? SHOP_TREASURY.replace(/^eoa:/, '') : ''
    const queue = { exchange: (input) => SHOP_STORE.getByName('store').embeddedExchange(input) }
    super(state, env, queue, treasury)
  }

  inspect() {
    try {
      return merchantIdentity(this.env)
    } catch (error) {
      return { issue: ['gas_wallet', 'invalid_treasury'].includes(error.code) ? error.code : 'gas_key' }
    }
  }
}
