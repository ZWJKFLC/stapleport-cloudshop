import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const prefix = '/api/v1/upstream'

function cents(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value))
    throw new Error('bad_fixture_amount')
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(2, '0'))
}

function decimal(value) {
  return String(value / 100n) + '.' + String(value % 100n).padStart(2, '0')
}

function authenticate(request, url, body, supplier) {
  const key = request.headers.get('Dujiao-Next-Api-Key')
  const timestamp = request.headers.get('Dujiao-Next-Timestamp')
  const signature = request.headers.get('Dujiao-Next-Signature')
  if (key !== supplier.key || !/^\d+$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)) return false
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 60) return false
  const digest = createHash('md5').update(body).digest('hex')
  const input = [request.method, url.pathname, timestamp, digest].join('\n')
  const expected = createHmac('sha256', supplier.secret).update(input).digest('hex')
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
}

function reject(status, code) {
  return Response.json({ ok: false, error_code: code, error_message: 'fixture rejected request' }, { status })
}

export function createSupplyFixture({ currency = 'CNY', balance = '12.50', price = '8.00', stock = 4 } = {}) {
  const supplier = Object.freeze({
    name: '本地供货测试',
    kind: 'dujiao',
    origin: 'https://supply.example',
    key: 'fixture_key_do_not_use_in_production',
    secret: 'fixture_secret_offline_only_never_use_for_external_supplier_orders',
  })
  const cost = cents(price)
  let funds = cents(balance)
  let left = stock === null ? -1 : stock
  if (!Number.isSafeInteger(left) || left < -1 || !cost) throw new Error('bad_fixture_product')
  const calls = []
  const orders = new Map()
  const remote = new Map()
  const item = { productId: '501', skuId: '62', name: '兑换码', price: decimal(cost), currency }
  const code = 'TEST-123'

  function product() {
    const stockStatus =
      left === -1 ? 'unlimited' : left === 0 ? 'out_of_stock' : left <= 20 ? 'low_stock' : 'in_stock'
    return {
      id: 501,
      slug: 'demo-license',
      title: { 'zh-CN': item.name, en: 'Offline license' },
      description: {},
      content: {},
      seo_meta: {},
      images: [],
      tags: [],
      price_amount: item.price,
      fulfillment_type: 'auto',
      manual_form_schema: {},
      is_active: true,
      category_id: 1,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      skus: [
        {
          id: 62,
          sku_code: 'MONTH',
          spec_values: {},
          price_amount: item.price,
          stock_status: stockStatus,
          stock_quantity: left,
          is_active: true,
        },
      ],
    }
  }

  function create(body) {
    let data
    try {
      data = JSON.parse(body)
    } catch {
      return reject(400, 'bad_request')
    }
    const id = data?.downstream_order_no
    if (typeof id !== 'string' || !id || id.length > 64 || data.quantity !== 1 || data.sku_id !== 62)
      return reject(400, 'bad_request')
    const existing = orders.get(id)
    if (existing) return Response.json({ ...existing.accepted, status: 'completed' })
    if (left === 0) return reject(409, 'insufficient_stock')
    const remoteId = 241 + remote.size
    const orderNo = 'DJ-FIXTURE-' + remoteId
    if (funds < cost) {
      return Response.json({
        ok: false,
        order_id: remoteId,
        order_no: orderNo,
        status: 'canceled',
        error_code: 'payment_failed',
        error_message: 'wallet payment failed: insufficient balance',
      })
    }
    if (left > 0) left--
    funds -= cost
    const accepted = {
      ok: true,
      order_id: remoteId,
      order_no: orderNo,
      status: 'paid',
      amount: item.price,
      currency,
    }
    const record = {
      accepted,
      remoteId: String(remoteId),
      code: 'TEST-' + (123 + orders.size),
      deliveredAt: new Date().toISOString(),
    }
    orders.set(id, record)
    remote.set(String(remoteId), record)
    return Response.json(accepted)
  }

  function lookup(remoteId) {
    const order = remote.get(remoteId)
    if (!order) return reject(404, 'order_not_found')
    return Response.json({
      ...order.accepted,
      status: 'completed',
      refunded_amount: '0.00',
      refund_records: [],
      items: [
        {
          product_id: 501,
          sku_id: 62,
          title: product().title,
          quantity: 1,
          unit_price: item.price,
          original_unit_price: item.price,
          original_total_price: item.price,
          total_price: item.price,
          fulfillment_type: 'auto',
        },
      ],
      fulfillment: {
        type: 'auto',
        status: 'delivered',
        payload: order.code,
        delivery_data: null,
        delivered_at: order.deliveredAt,
      },
    })
  }

  async function fetch(input, init) {
    const request = input?.headers && input?.url ? input : new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== supplier.origin || !url.pathname.startsWith(prefix + '/'))
      throw new Error('unexpected_fixture_origin')
    const path = url.pathname.slice(prefix.length)
    const body = await request.text()
    calls.push({ method: request.method, path })
    if (!authenticate(request, url, body, supplier)) return reject(401, 'invalid_signature')
    if (request.method === 'POST' && path === '/ping') {
      return Response.json({
        ok: true,
        site_name: supplier.name,
        protocol_version: '1.0',
        user_id: 12,
        balance: decimal(funds),
        currency,
        member_level: null,
      })
    }
    if (request.method === 'GET' && path === '/products') {
      const page = Number(url.searchParams.get('page') || '1')
      const size = Number(url.searchParams.get('page_size') || '50')
      return Response.json({
        ok: true,
        items: page === 1 ? [product()] : [],
        total: 1,
        page,
        page_size: size,
        includes_inactive: false,
      })
    }
    if (request.method === 'GET' && path === '/products/501')
      return Response.json({ ok: true, product: product() })
    if (request.method === 'POST' && path === '/orders') return create(body)
    if (request.method === 'GET' && /^\/orders\/[1-9]\d*$/.test(path)) return lookup(path.slice(8))
    return reject(404, 'product_not_found')
  }

  return {
    supplier,
    calls,
    orders,
    code,
    fetch,
    get balance() {
      return decimal(funds)
    },
    get item() {
      return { ...item, stock: left < 0 ? null : left }
    },
  }
}
