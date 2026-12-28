import assert from 'node:assert/strict'
import test from 'node:test'
import { store, error, merchant, local, proof, purchase } from './shop-fixture.js'
import { createSupplyFixture } from './supply-fixture.js'
import { one, id } from '../src/basic.js'
import { validPricing, validQuote } from '../public/store/model.js'
import { amount, depositAmount, setRetailMinimum } from '../public/admin/values.js'

for (const mode of ['hosted','direct','delegated']) {
  test(mode+' 0.1 Dujiao mock order, no debit until paid, paid once on retry',async(t)=>{
    const up=createSupplyFixture({currency:'CNY',balance:'5.00',price:'0.30'})
    const s=await store(t,{env:{SHOP_RPC_URL:'https://rpc.vendor.org/api/rpc'},options:{vendorFetch:up.fetch}})
    await s.open(merchant({paymentMode:mode}))
    const sid=(await s.admin('supplier',up.supplier)).id
    const path='suppliers/'+sid+'/'
    const [item]=(await s.admin(path+'catalogue')).items
    const input={productId:item.productId,skuId:item.skuId,price:'0.1',active:true,expectedCost:item.price,currency:item.currency}
    const invalid=await s.request('/api/admin/'+path+'import',{...input,price:'0.099999'},'admin')
    assert.equal(invalid.status,400)
    const product=(await s.admin(path+'import',input)).id
    const token=proof(), body=purchase(product,{price:'0.1',expectedAmount:'0.1'})
    assert.equal((await s.data('/api/quote',body)).amount,'0.1')
    const order=await s.order(token,body)
    assert.equal(s.sim.record(order.address).input.mode,mode)
    assert.equal(s.sim.record(order.address).input.amount,'0.1')
    assert.equal(up.orders.size,0)
    s.sim.fund(order.address)
    s.sim.step()
    await Promise.all([s.tick(),s.refresh(token),s.refresh(token)])
    const done=await s.lookup(token)
    assert.deepEqual(done.codes,[up.code])
    assert.equal(done.state,'delivered')
    assert.equal((await s.order(token,body)).id,order.id)
    assert.equal(up.orders.size,1)
    assert.equal(up.balance,'4.70')
    assert.equal(up.item.stock,3)
    assert.equal((await s.details(order.id)).settlement,'unswept')
  })
  test(mode+' coupon 0.099999 refused in quote + order and 0.1 accepted',async(t)=>{
    const s=await store(t,{env:{SHOP_RPC_URL:'https://rpc.vendor.org/api/rpc'}})
    const {id}=await s.open(merchant({paymentMode:mode,firstProduct:local({price:'0.2'})}))
    for(const [code,discount] of [['SMALL','0.100001'],['EXACT','0.1']]) await s.admin('coupon',{code,discount,limit:1})
    const body=purchase(id,{price:'0.2',coupon:'SMALL'})
    await error(s.request('/api/quote',body),409,'invalid_coupon')
    await error(s.request('/api/orders',body,proof()),409,'invalid_coupon')
    await error(s.request('/api/orders',{...body,coupon:'EXACT',expectedAmount:'0.099999'},proof()),400,'bad_request')
    assert.equal(s.sim.records.size,0)
    body.coupon='EXACT'
    body.expectedAmount='0.1'
    assert.equal((await s.data('/api/quote',body)).amount,'0.1')
    const row=await s.order(proof(),body)
    assert.equal(row.amount,'0.1')
    assert.equal(s.sim.record(row.address).input.mode,mode)
    assert.equal(s.sim.record(row.address).input.amount,'0.1')
  })
}
test('0.1 first purchase offers no card and writes no member or coupon',async(t)=>{
  const s=await store(t)
  const {id}=await s.open(merchant({firstProduct:local({price:'0.1'})}))
  await s.admin('loyalty',{version:0,active:true,levels:[{name:'reader',minimum:'1',percent:'5'}]})
  const token=proof()
  const order=await s.order(token,purchase(id,{price:'0.1'}))
  s.sim.fund(order.address)
  s.sim.step()
  const done=await s.refresh(token)
  assert.equal(done.state,'delivered')
  assert.equal(done.loyalty,undefined)
  await error(s.request('/api/order/loyalty',{},token),409,'loyalty_unavailable')
  assert.equal((await s.admin('loyalty')).issued,0)
  assert.equal((await one(s.env.DB,'SELECT count(*) as n FROM loyalty_members')).n,0)
  assert.equal((await one(s.env.DB,'SELECT count(*) as n FROM coupons')).n,0)
})
test('peer deposit retains one USDT floor',async(t)=>{
  const issuer=await store(t,{origin:'https://warehouse.example'})
  await issuer.open(merchant({paymentMode:'direct',firstProduct:local({price:'3',wholesale:'2'})}))
  const dealer=await issuer.admin('dealer',{name:'shop'})
  const s=await store(t,{options:{vendorFetch:issuer.remote}})
  await s.open(merchant())
  const sid=(await s.admin('supplier',{kind:'peer',name:'issuer',origin:issuer.origin,key:dealer.key,secret:dealer.secret})).id
  const path = '/api/admin/suppliers/' + sid + '/topup'
  for (const amount of ['0.1','0.999999']) {
    await error(s.request(path, { reference:id(), amount }, 'admin'), 400, 'bad_request')
  }
  assert.equal(issuer.sim.records.size, 0)
})
test('retail editor and prepayment keep separate floors for both shop versions', () => {
  try {
    for (const minimum of ['0.1', '1', undefined]) {
      setRetailMinimum(minimum)
      if (minimum === '0.1') assert.equal(amount('0.1'), '0.1')
      else assert.throws(() => amount('0.999999'), { code: 'invalid_amount' })
      assert.throws(() => depositAmount('0.999999'), { code: 'invalid_deposit' })
      assert.equal(depositAmount('1'), '1')
      assert.equal(amount('0.000001', 'wholesale'), '0.000001')
    }
  } finally {
    setRetailMinimum('0.1')
  }
})
test('sub-unit repeat purchases can use an existing card without issuing a duplicate', async t => {
  const s = await store(t)
  const { id } = await s.open(merchant({ firstProduct: local({ price:'1' }) }))
  await s.admin('loyalty', { version:0, active:true, levels:[{ name:'reader', minimum:'1', percent:'50' }] })
  const buy = async body => {
    const token = proof()
    const order = await s.order(token, body)
    s.sim.fund(order.address)
    s.sim.step()
    const done = await s.refresh(token)
    assert.equal(done.state, 'delivered')
    assert.equal(done.loyalty, true)
    return s.data('/api/order/loyalty', {}, token)
  }
  const member = await buy(purchase(id, { price:'1' }))
  const second = await s.admin('product', local({ price:'0.2', codes:['review'] }))
  const repeat = await buy(purchase(second.id, { price:'0.2', coupon:member.code, expectedAmount:'0.1' }))
  assert.deepEqual(repeat, member)
  const stats = await s.admin('loyalty')
  assert.equal(stats.issued, 1)
  assert.equal(stats.repeatOrders, 1)
  assert.equal((await one(s.env.DB, 'SELECT credit FROM loyalty_members')).credit, 1_100_000)
})
for(const mode of ['hosted','direct','delegated']){
  test(mode+' peer retail 0.1 with 1 topup, 0.05 wholesale debited once',async(t)=>{
    const issuer=await store(t,{origin:'https://warehouse.example'})
    await issuer.open(merchant({paymentMode:'direct',firstProduct:local({price:'3',wholesale:'0.05',codes:['ONE','TWO']})}))
    const dealer=await issuer.admin('dealer',{name:'shop'})
    const s=await store(t,{env:{SHOP_RPC_URL:'https://rpc.vendor.org/api/rpc'},options:{vendorFetch:issuer.remote}})
    await s.open(merchant({paymentMode:mode}))
    const sid=(await s.admin('supplier',{kind:'peer',name:'issuer',origin:issuer.origin,key:dealer.key,secret:dealer.secret})).id
    const path='suppliers/'+sid+'/'
    const [item]=(await s.admin(path+'catalogue')).items
    const input={productId:item.productId,skuId:item.skuId,price:'0.1',active:true,expectedCost:item.price,currency:item.currency}
    const product=(await s.admin(path+'import',input)).id
    const ref=id()
    const row=await s.admin(path+'topup',{reference:ref,amount:'1'})
    issuer.sim.fund(row.address)
    issuer.sim.step()
    await issuer.tick()
    await s.admin(path+'topup/'+ref)
    const balance=async()=>(await issuer.dash()).dealers[0].balance
    const token=proof(), body=purchase(product,{price:'0.1',expectedAmount:'0.1'})
    const order=await s.order(token,body)
    assert.equal(s.sim.record(order.address).input.mode,mode)
    assert.equal(s.sim.record(order.address).input.amount,'0.1')
    assert.equal(await balance(),'1')
    s.sim.fund(order.address)
    s.sim.step()
    await Promise.all([s.tick(),s.refresh(token),s.refresh(token)])
    const done=await s.lookup(token)
    assert.deepEqual(done.codes,['ONE'])
    assert.equal(done.state,'delivered')
    assert.equal((await s.order(token,body)).id,order.id)
    assert.equal(await balance(),'0.95')
    assert.equal((await issuer.dash()).products[0].stock,1)
    assert.equal((await s.details(order.id)).settlement,'unswept')
  })
}
test('tier total and sale floor 0.1 support and discount below floor rejected',async(t)=>{
  const s=await store(t)
  const {id}=await s.open(merchant({firstProduct:local({price:'0.2',codes:['A','B','C','D']})}))
  await error(s.request('/api/admin/tiers',{productId:id,tiers:[{quantity:2,price:'0.049999'}]},'admin'),400,'bad_request')
  await s.admin('tiers',{productId:id,tiers:[{quantity:2,price:'0.05'}]})
  const version=(await s.dash()).products[0].version
  const sale={price:'0.1',startsAt:s.sim.clock(),endsAt:s.sim.clock()+60000}
  await error(s.request('/api/admin/sale',{productId:id,version,sale:{...sale,price:'0.099999'}},'admin'),400,'bad_request')
  await s.admin('sale',{productId:id,version,sale})
  const [p]=(await s.data('/api/shop')).products
  assert.equal(validPricing(p),true)
  await s.admin('coupon',{code:'LOW',discount:'0.000001',limit:2})
  for(const quantity of [1,2]){
    const body=purchase(id,{quantity,price:'0.1',expectedAmount:'0.1'})
    await error(s.request('/api/quote',{...body,coupon:'LOW'}),409,'invalid_coupon')
    const quote=await s.data('/api/quote',body)
    assert.equal(validQuote(body,quote),true)
    assert.equal(quote.amount,'0.1')
    const row=await s.order(proof(),body)
    assert.equal(row.amount,'0.1')
    assert.equal(row.unitPrice ?? row.price,quantity===2?'0.05':'0.1')
  }
})
test('basket 0.1 + 0.1 with 50% coupon passes, 50.01% rejected',async(t)=>{
  const s=await store(t)
  await s.open(merchant({firstProduct:local({price:'0.1',codes:['A']})}))
  await s.admin('product',local({name:'second',price:'0.1',codes:['B']}))
  const items=(await s.data('/api/shop')).products.map(p=>({productId:p.id,quantity:1,price:p.price,version:p.version}))
  for(const [code,percent] of [['HALF','50'],['LOW','50.01']]) await s.admin('coupon',{code,percent,limit:1})
  const body={productId:'p_basket',items,coupon:'HALF',expectedAmount:'0.1'}
  await error(s.request('/api/quote',{...body,coupon:'LOW'}),409,'invalid_coupon')
  await error(s.request('/api/orders',{...body,coupon:'LOW'},proof()),409,'invalid_coupon')
  const quote=await s.data('/api/quote',body)
  assert.equal(validQuote(body,quote),true)
  assert.equal(quote.amount,'0.1')
  const token=proof()
  const row=await s.order(token,body)
  assert.equal(row.amount,'0.1')
  s.sim.fund(row.address)
  s.sim.step()
  const done=await s.refresh(token)
  assert.equal(done.state,'delivered')
  assert.equal(done.codes.length,2)
})
