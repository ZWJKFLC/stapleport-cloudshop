import { id } from './basic.js'

export class ShopVault {
  constructor(state) {
    this.storage = state.storage
  }

  async fetch(request) {
    if (request.url !== 'https://vault.internal/key' || request.method !== 'GET')
      return new Response(null, { status: 404 })
    const key = await this.storage.transaction(async (txn) => {
      const existing = await txn.get('shop-key')
      if (existing !== undefined) return existing
      const fresh = 'shop_' + id() + id()
      await txn.put('shop-key', fresh)
      return fresh
    })
    return new Response(key, { headers: { 'cache-control': 'private, no-store' } })
  }
}
