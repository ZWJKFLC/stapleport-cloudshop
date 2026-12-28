import { WorkerEntrypoint } from 'cloudflare:workers'
import { merchantExchange } from '../merchant/queue.js'

export { default } from '../index.js'

export class MerchantQueue extends WorkerEntrypoint {
  exchange(input) {
    return merchantExchange(this.env, input)
  }
}
