import assert from 'node:assert/strict'
import test from 'node:test'
import { id } from '../src/basic.js'
import { units } from '../test/collection-policy-fixture.js'
import { base, bscTether, enable, network, orderRow, marketId } from '../test/multichain-fixture.js'
import { merchant, proof, purchase, store, treasury } from '../test/shop-fixture.js'

const bytes = Uint8Array.of(0, 207, 255, 2, 10, 6)
const content = '付费内容第一版'
const result = '已开通一年'
const price = '0.1'

async function product(s, kind) {
  const data = { name: 'Digital ' + kind, price, fulfillment: kind }
  if (kind === 'content') data.content = content
  if (kind === 'api') data.apiSku = 'yearly'
  if (kind === 'file') {
    const file = await s.admin('files', { name: 'book.zip', size: bytes.length })
    const path = 'files/' + file.id
    const response = await s.send(new Request(s.origin + '/api/admin/' + path + '/0', {
      method: 'POST', headers: { cookie: s.cookie(), origin: s.origin, 'content-type': 'application/octet-stream' },
      body: bytes,
    }))
    assert.equal(response.status, 200)
    assert.equal((await s.admin(path + '/finish', {})).ready, true)
    data.fileId = file.id
  }
  return s.admin('product', data)
}

import { merchantExchange } from '../src/merchant/queue.js'

for (const mode of ['direct','delegated']) for (const asset of [bscTether,base])
for (const [kind,retry] of [['file'],['content'],['api'],['api',true]]) {
  test([mode, asset.chainId, kind, retry ? 'retry' : 'initial'].join(' '), async t => {
    const net=network(t,mode)
    const calls=[]
    const s=await store(t,{
      env:{SHOP_RPC_URL:'https://rpc-56.example.org/api/rpc', SHOP_RPC_URL_8453:'https://rpc-8453.example.org/api/rpc',
        SHOP_FULFILLMENT_URL:'https://licenses.example.com/orders', SHOP_FULFILLMENT_SECRET:id()+id()},
      options:{payments:undefined,clock:net.now,payment:{fetch:net.fetch,now:net.now},
        fulfillmentFetch:async (_, {body,headers})=>{
          const {orderId}=JSON.parse(body)
          const row=await orderRow(s,{id:orderId})
          calls.push([new Headers(headers).get('idempotency-key'),row.state,!!row.verified])
          if(retry && calls.length===1) return new Response(null,{status:503})
          return Response.json({orderId,content:result})
        }},
    })
    await s.open(merchant({paymentMode:mode}))
    await enable(s,[bscTether,base])
    const item=await product(s,kind)
    const buyer=proof()
    const order=await s.order(buyer,purchase(item.id,{price,expectedAmount:price,marketId:marketId(asset)}))
    assert.equal(order.state,'pending')
    const address='0x'+'b'.repeat(40)
    const task=()=>merchantExchange(s.env,{op:'pull',address,treasury},s.options)
    assert.equal((await task()).state,'idle')
    await s.admin('merchant-sweep',{key:s.key,marketId:marketId(asset),mode:'auto',version:0,minimum:'0.1',delayMinutes:0,intervalMinutes:0,maxGasPriceWei:'9',maxFeeWei:'80000',dailyLimit:1,signer:address,treasury,acknowledged:true})
    net.fund(asset,order.address,39,units(asset))
    net.at(40)
    const held=await s.refresh(buyer)
    assert.ok(['pending','confirming'].includes(held.state))
    assert.equal(held.received,'0')
    assert.equal(held.delivery,undefined)
    assert.equal(held.file,undefined)
    assert.notEqual((await task()).state,'prepare')
    assert.equal(calls.length,0)
    net.at(1200)
    const checked=await s.refresh(buyer)
    if(retry){
      assert.equal(checked.state,'paid')
      assert.equal(checked.apiStatus,'retrying')
      assert.notEqual((await task()).state,'prepare')
      net.at(1261)
      await s.tick()
    }
    const visible=await s.lookup(buyer)
    assert.equal(visible.state,'delivered')
    if(kind==='file'){
      const {ticket}=await s.data('/api/order/download',{},buyer)
      const data=await s.request('/api/download',{ticket,part:0})
      assert.equal(data.status,200)
      assert.deepEqual(new Uint8Array(await data.arrayBuffer()),bytes)
    }else assert.equal(visible.delivery,kind==='content'?content:result)
    const job=await task()
    assert.equal(job.state,'prepare')
    assert.deepEqual(job.rows.map(r=>[r.id,r.paymentMode]),[[order.id,mode]])
    assert.equal(calls.length,kind==='api'?(retry?2:1):0)
    for(const call of calls) assert.deepEqual(call,[order.id,'paid',true])
    assert.equal(net.orders.size,0)
  })
}
