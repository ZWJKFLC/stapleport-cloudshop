import assert from 'node:assert/strict'
import test from 'node:test'
import { transport } from '../src/payment/transport.js'
import { markets } from '../src/payment/market.js'

const collect = 'https://api.stapleport.com/api/rpc'
const read = [['eth_chainId', []]]

for (const asset of [...markets, undefined]) {
  const id = asset?.chainId ?? 56
  test((asset ? id + ' ' + asset.symbol : 'legacy BSC') + ' selects the RPC envelope by exact endpoint', async () => {
    for (const [target, url, key] of [
      [collect, collect, 'chain_id'],
      [collect + '/', collect, 'chain_id'],
      ['https://API.STAPLEPORT.COM:443/api/rpc', collect, 'chain_id'],
      ['https://api.stapleport.com/vendor/api/rpc', 'https://api.stapleport.com/vendor/api/rpc', 'chainId'],
      ['https://gateway.example.org/api/rpc', 'https://gateway.example.org/api/rpc', 'chainId'],
    ]) {
      const issued = []
      const client = transport({ rpcUrl: target, async fetch(href, options) {
        issued.push({ href, body: JSON.parse(options.body) })
        return Response.json({ success: true, result: '0x' + id.toString(16), ...(key === 'chain_id' ? { chain_id: id } : {}) })
      } }, 'delegated', asset)
      assert.deepEqual(await client.rpc(read), ['0x' + id.toString(16)])
      assert.deepEqual(issued, [{ href: url, body: {
        [key]: id, request: { jsonrpc: '2.0', id: 0, method: 'eth_chainId', params: [] },
      } }])
    }
  })
}
test('the official proxy requires an explicit matching numeric chain id on each response', async () => {
  const base = markets.find((m) => m.chainId === 8453)
  for (const id of [undefined, 1, '8453', null]) {
    const client = transport({ rpcUrl: collect, async fetch() {
      return Response.json({ success: true, chain_id: id, result: '0x2105' })
    } }, 'delegated', base)
    await assert.rejects(client.rpc(read), { code: 'chain_unavailable' })
  }
})
