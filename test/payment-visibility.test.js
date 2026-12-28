import assert from 'node:assert/strict'
import test from 'node:test'
import qr from 'qrcode-generator'
import { paymentView } from '../public/store/model.js'
import { paymentAssets, paymentSection } from '../public/store/payment.js'
import { browser } from './basket-browser-fixture.js'
import { markets } from './market-fixture.js'
import { orderRow, supplierShop } from './multichain-fixture.js'

function storefront(t, shop) {
  browser(t, shop.s)
  t.mock.method(Date, 'now', shop.net.now)
  t.mock.method(paymentAssets, 'qr', async () => ({ default: qr }))
}

async function checkPaymentPanel(order, expectedState, address) {
  assert.equal(order.state, expectedState)
  const view = paymentView(order, Date.now())
  assert.equal(view.canPay, !!address)
  const panel = paymentSection(order, view)
  if (address) {
    const frame = panel.querySelector('.qr-frame')
    frame.isConnected = true
    await new Promise(setImmediate)
    const image = qr(0, 'M')
    image.addData(address)
    image.make()
    assert.equal(panel.matching('order-qr')[0].attrs.src, image.createDataURL(6, 24))
    assert.equal(panel.matching('order-address')[0].textContent, address)
    assert.equal(panel.matching('copy-address').length, 1)
  } else {
    assert.equal(panel.querySelector('.qr-frame'), undefined)
    assert.equal(panel.matching('order-address').length, 0)
    assert.equal(panel.matching('copy-address').length, 0)
  }
}

for (const asset of markets.filter((m) => m.chainId !== 56)) {
  for (const mode of ['hosted', 'direct', 'delegated']) {
    const name = [asset.chainId, asset.symbol, mode].join(' ')
    test(name + ' keeps an unpaid QR visible through finality lag and fulfills once', async (t) => {
      const shop = await supplierShop(t, mode)
      const { s, net, invoice, upstream, dispatches } = shop
      storefront(t, shop)
      const { order, token, refreshAdmin } = await invoice(asset)
      await checkPaymentPanel(order, 'pending', order.address)
      for (const second of [12, 600]) {
        net.at(second)
        const before = net.reads.length
        if (second === 600) await s.tick()
        const unpaid = second === 600 ? await s.lookup(token) : await s.refresh(token)
        assert.ok(net.reads.length > before)
        assert.equal(unpaid.received, '0')
        await checkPaymentPanel(unpaid, 'pending', order.address)
      }
      if (mode === 'hosted') {
        net.fund(asset, order.address, 601, 100000n)
        net.at(620)
        await checkPaymentPanel(await s.refresh(token), 'confirming')
        const [hosted] = net.orders.values()
        hosted.order.live_received = '0'
        for (const second of [640, 1100]) {
          net.at(second)
          await checkPaymentPanel(await s.refresh(token), 'confirming')
        }
        hosted.order.live_received = '100000'
      } else {
        net.fund(asset, order.address, 601, 1n)
        net.fund(asset, order.address, 735, 99999n)
        net.at(1610)
        const partial = await s.refresh(token)
        assert.equal(partial.received, '0.000001')
        await checkPaymentPanel(partial, 'partial')
      }
      assert.equal((await orderRow(s, order)).verified, null)
      assert.equal(dispatches.length, 0)
      net.at(1760)
      await Promise.all([s.tick(), s.refresh(token), s.refresh(token)])
      await refreshAdmin()
      const done = await s.lookup(token)
      await checkPaymentPanel(done, 'delivered')
      assert.deepEqual(done.codes, [upstream.code])
      assert.equal(done.received, '0.1')
      assert.equal(dispatches.length, 1)
      assert.ok(dispatches[0].block_time < order.expiresAt)
    })
  }
}

test('an unpaid QR survives finality catching up but closes locally at expiry before the next check', async (t) => {
  const shop = await supplierShop(t, 'direct')
  const { s, net, invoice, dispatches } = shop
  storefront(t, shop)
  const { order, token } = await invoice(markets.find((m) => m.chainId === 8453))
  for (const second of [12, 1200, 1799]) {
    net.at(second)
    await checkPaymentPanel(await s.refresh(token), 'pending', order.address)
  }
  net.at(1800)
  await checkPaymentPanel(await s.lookup(token), 'pending')
  net.at(1820)
  await checkPaymentPanel(await s.refresh(token), 'confirming')
  net.at(3000)
  await checkPaymentPanel(await s.refresh(token), 'expired')
  assert.equal((await orderRow(s, order)).verified, null)
  assert.equal(dispatches.length, 0)
})
