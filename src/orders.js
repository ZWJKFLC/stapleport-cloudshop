import { policyAtCheckout } from '../migrations/collection-policy.js'
import { defaultMarket, purchaseMarket, requestedMarket, supported } from './markets.js'
import { answersInput, manualAnswer } from './manual-fields.js'
import { checkApiProduct } from './digital-products.js'
import { salePrice } from './sale.js'
import { referralStatement, validReferral } from './referrals.js'
import { checkoutCode } from './loyalty.js'
import {
  amount,
  digest,
  id,
  integer,
  micro,
  MAX_PRICE,
  nowOf,
  one,
  requireThat,
  run,
  safeId,
  seal,
  sql,
  text,
  unseal,
  tag,
  retailPrice,
  WEEK,
} from './basic.js'
import { couponCode, opened } from './catalog.js'
import { BASKET, basketInput, quoteBasket, sameBasket } from './basket.js'
import { productRow, limitFor } from './retail.js'
import { quotePromotion } from './promotions.js'
import { preflight, reference } from './vendors.js'
import { advance } from './process.js'
import { byId, paymentInfo } from './views.js'

async function match(ctx, row, terms) {
  if (!row) return
  requireThat(
    (terms.items ? sameBasket(row, terms) : row.product === terms.product) &&
      (row.market ?? null) === terms.marketId &&
      row.qty === terms.quantity &&
      row.price === terms.price &&
      row.coupon === terms.coupon &&
      (terms.expected == null || row.amount === terms.expected),
    409,
    'conflict',
  )
  requireThat(row.created > terms.now - WEEK, 404, 'not_found')
  if (row.origin === 'local' && !terms.items) {
    const saved = await one(ctx.db, `SELECT m.answer,m.fields,x.revision FROM manual_orders m
      JOIN order_options x ON x.order_id=m.order_id WHERE m.order_id=?`, row.id)
    const answer = saved?.answer ? await unseal(ctx, 'answer:' + row.id, saved.answer) : ''
    if (saved?.fields)
      requireThat(terms.version === saved.revision && answer === JSON.stringify(terms.answers), 409, 'conflict')
    else requireThat(!terms.answers && answer === terms.answer, 409, 'conflict')
  } else requireThat(!terms.answers && !terms.answer, 409, 'conflict')
  return row
}

async function existing(ctx, hash) {
  return one(ctx.db, 'SELECT * FROM orders WHERE proof=?', hash)
}
async function orderTerms(ctx, data) {
  const basket = data.productId === BASKET || data.items !== undefined
  const details = basket ? basketInput(ctx, data) : {
    product: safeId(data.productId),
    price: retailPrice(ctx, data.price),
    quantity: integer(data.quantity, 1, 10),
  }
  return {
    ...details,
    marketId: requestedMarket(data),
    referral: validReferral(data.referral) ? data.referral : null,
    coupon: data.coupon ? await checkoutCode(ctx, couponCode(data.coupon)) : null,
    now: nowOf(ctx),
    expected: data.expectedAmount == null ? null : retailPrice(ctx, data.expectedAmount, MAX_PRICE * 10),
    version: data.version == null ? null : integer(data.version, 0, Number.MAX_SAFE_INTEGER),
    answers: answersInput(data, basket),
    answer: text(data.answer, 240),
  }
}

async function calculate(ctx, terms) {
  const shop = await opened(ctx)
  const choice = purchaseMarket(ctx, shop, terms.marketId)
  if (terms.items) return { ...(await quoteBasket(ctx, terms, shop)), ...choice }
  const p = await productRow(ctx, terms.product, true)
  requireThat(p, 404, 'not_found')
  await checkApiProduct(ctx, p)
  p.price = salePrice(p, terms.now)
  requireThat(p.price === terms.price && (terms.version == null || p.updated === terms.version), 409, 'price_changed')
  requireThat(p.origin === 'local' || terms.quantity === 1)
  requireThat(terms.quantity <= limitFor(p), 409, 'quantity_limit')
  requireThat(p.stock === null || p.stock >= terms.quantity, 409, 'out_of_stock')
  const quote = await quotePromotion(ctx, p, terms.quantity, terms.coupon)
  requireThat(terms.expected === null || terms.expected === quote.amount, 409, 'price_changed')
  return { p, shop, quote, ...choice }
}

export async function orderQuote(ctx, data) {
  const { p, quote, items, market } = await calculate(ctx, await orderTerms(ctx, data))
  requireThat(!p.stock_issue, 409, 'out_of_stock')
  const prices = Object.fromEntries(Object.entries(quote).map(([key, n]) => [key, amount(n)]))
  return { ...prices, ...(items ? { items } : {}), ...(market ? { market } : {}) }
}

async function reserve(ctx, hash, terms, ip) {
  const { shop, p, quote, choices, market } = await calculate(ctx, terms)
  const response = manualAnswer(p, terms)
  const generation = p.origin === 'local' ? null : await preflight(ctx, p)
  const order = id('o_')
  const now = nowOf(ctx)
  const answer = response ? await seal(ctx, 'answer:' + order, response) : null
  const policy = policyAtCheckout(ctx, shop, (market ?? defaultMarket).id)
  const create = sql(
    ctx.db,
    `INSERT INTO orders(id,proof,product,name,amount,price,qty,discount,coupon,origin,
    supplier,upstream,sku,cost,currency,generation,payment_mode,channel,treasury,created,expires,ip,due,updated,reference${market ? ',market' : ''}${policy.columns})
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${market ? ',?' : ''}${policy.value}
    WHERE (? IS NOT NULL OR EXISTS(SELECT 1 FROM products WHERE id=? AND updated=?))${policy.guard}`,
    order,
    hash,
    p.id,
    p.name,
    quote.amount,
    p.price,
    terms.quantity,
    quote.discount,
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
    choices ?? null,
    ...(market ? [market.id] : []),
    ...policy.args,
    choices ?? null,
    p.id,
    p.updated,
  )
  const writes = [create]
  if (answer) writes.push(sql(ctx.db, 'UPDATE manual_orders SET answer=? WHERE order_id=?', answer, order))
  if (terms.referral) writes.push(referralStatement(ctx, order, terms.referral))
  const result = writes.length > 1 ? (await ctx.db.batch(writes))[0] : await create.run()
  requireThat(result.meta.changes > 0, 409, p.origin === 'local' ? 'price_changed' : 'conflict')
  return byId(ctx, order)
}

export async function createOrder(ctx, request, hash, data) {
  const terms = await orderTerms(ctx, data)
  requireThat((!terms.marketId && !terms.items && !terms.coupon?.startsWith('!')) || terms.expected !== null)
  let row = await match(ctx, await existing(ctx, hash), terms)
  if (!row) {
    const ip = await tag(ctx, 'buyer-ip', request.headers.get('cf-connecting-ip') || 'local')
    try {
      row = await reserve(ctx, hash, terms, ip)
    } catch (err) {
      row = await match(ctx, await existing(ctx, hash), terms)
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
    requireThat(supported(ctx, shop.paymentMode, shop.treasury, defaultMarket), 409, 'market_unavailable')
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
