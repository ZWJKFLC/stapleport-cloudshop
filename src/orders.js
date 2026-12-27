import {
  amount,
  digest,
  id,
  integer,
  micro,
  nowOf,
  one,
  requireThat,
  run,
  safeId,
  tag,
  UNIT,
  WEEK,
} from './basic.js'
import { couponCode, opened } from './catalog.js'
import { preflight, reference } from './vendors.js'
import { advance } from './process.js'
import { byId, paymentInfo } from './views.js'

function match(row, terms) {
  if (!row) return
  requireThat(
    row.product === terms.product &&
      row.qty === terms.quantity &&
      row.price === terms.price &&
      row.coupon === terms.coupon,
    409,
    'conflict',
  )
  requireThat(row.created > terms.now - WEEK, 404, 'not_found')
  return row
}

async function existing(ctx, hash) {
  return one(ctx.db, 'SELECT * FROM orders WHERE proof=?', hash)
}
async function discountFor(ctx, terms) {
  if (!terms.coupon) return 0
  const row = await one(
    ctx.db,
    'SELECT discount FROM coupons WHERE code=? AND active=1 AND used<cap',
    terms.coupon,
  )
  requireThat(row && terms.price * terms.quantity - row.discount >= UNIT, 409, 'invalid_coupon')
  return row.discount
}

async function reserve(ctx, hash, terms, ip) {
  const shop = await opened(ctx)
  const p = await one(ctx.db, 'SELECT * FROM products WHERE id=? AND active=1', terms.product)
  requireThat(p, 404, 'not_found')
  requireThat(p.price === terms.price, 409, 'price_changed')
  requireThat(p.origin === 'local' || terms.quantity === 1)
  requireThat(p.stock === null || p.stock >= terms.quantity, 409, 'out_of_stock')
  const discount = await discountFor(ctx, terms)
  const generation = p.origin === 'local' ? null : await preflight(ctx, p)
  const order = id('o_')
  const now = nowOf(ctx)
  const due = p.price * terms.quantity - discount
  await run(
    ctx.db,
    `INSERT INTO orders(id,proof,product,name,amount,price,qty,discount,coupon,origin,
    supplier,upstream,sku,cost,currency,generation,payment_mode,channel,treasury,created,expires,ip,due,updated)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    order,
    hash,
    p.id,
    p.name,
    due,
    p.price,
    terms.quantity,
    discount,
    terms.coupon,
    p.origin,
    p.supplier,
    p.upstream,
    p.sku,
    p.cost,
    p.currency,
    generation,
    shop.paymentMode,
    id(),
    shop.treasury,
    now,
    now + 1800000,
    ip,
    now,
    now,
  )
  return byId(ctx, order)
}

export async function createOrder(ctx, request, hash, data) {
  const terms = {
    product: safeId(data.productId),
    price: micro(data.price),
    quantity: integer(data.quantity, 1, 10),
    coupon: data.coupon ? couponCode(data.coupon) : null,
    now: nowOf(ctx),
  }
  let row = match(await existing(ctx, hash), terms)
  if (!row) {
    const ip = await tag(ctx, 'buyer-ip', request.headers.get('cf-connecting-ip') || 'local')
    try {
      row = await reserve(ctx, hash, terms, ip)
    } catch (err) {
      row = match(await existing(ctx, hash), terms)
      if (!row) throw err
    }
  }
  return row.state === 'creating' ? advance(ctx, row) : row
}

export async function deposit(ctx, dealer, data) {
  const ref = reference(data.reference)
  const value = micro(data.amount)
  const find = () => one(ctx.db, 'SELECT * FROM orders WHERE dealer=? AND reference=?', dealer.id, ref)
  let row = await find()
  if (!row && data.action === 'topup') {
    const shop = await opened(ctx)
    const now = nowOf(ctx)
    const proof = await digest('deposit:' + dealer.id + ':' + ref)
    try {
      await run(
        ctx.db,
        `INSERT INTO orders(id,proof,name,amount,price,qty,origin,dealer,reference,
        payment_mode,channel,treasury,created,expires,due,updated) VALUES(?,?,?,?,?,1,'deposit',?,?,?,?,?,?,?,?,?)`,
        id('o_'),
        proof,
        '采购预存 · ' + dealer.name,
        value,
        value,
        dealer.id,
        ref,
        shop.paymentMode,
        id(),
        shop.treasury,
        now,
        now + 1800000,
        now,
        now,
      )
    } catch (err) {
      if (!/UNIQUE constraint failed/.test(err.message)) throw err
    }
    row = await find()
  }
  requireThat(row, 404, 'not_found')
  requireThat(row.amount === value, 409, 'conflict')
  row = await advance(ctx, row)
  return {
    id: row.id,
    state: row.state,
    reference: ref,
    amount: amount(row.amount),
    currency: 'USDT',
    ...paymentInfo(row),
  }
}
