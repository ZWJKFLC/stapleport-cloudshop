import { integer, nowOf, one, requireThat, sql, tag, text } from './basic.js'

const states = new Map([
  ['free', "c.state='free'"],
  ['sent', "c.state='sent'"],
  ['held', "c.state='held' AND c.owner<>'blocked_'||c.seq"],
  ['disabled', "c.state='held' AND c.owner='blocked_'||c.seq"],
])
const stateOfCode = `CASE WHEN c.state='held' AND c.owner='blocked_'||c.seq THEN 'disabled' ELSE c.state END`
const localCodes = `FROM inventory_codes i
  JOIN codes c ON c.seq=i.seq AND c.product=i.product
  JOIN products p ON p.id=i.product AND p.origin='local'
  LEFT JOIN product_options x ON x.product=p.id`
const pageSize = 20
const maxBatchSize = 25

export function cleanCode(code) {
  const clean = text(code, 500, 1)
  requireThat(!/[\r\n\t\u0080-\u009f\u2028-\u2029]/.test(clean))
  return clean
}

export async function stockBatch(ctx, product, before, writes, fingerprints) {
  const statements = [...before, ...writes]
  if (!writes.length) return ctx.db.batch(statements)
  requireThat(fingerprints.length === writes.length && writes.length <= maxBatchSize)
  const record = sql(
    ctx.db,
    `WITH incoming AS MATERIALIZED (
       SELECT seq,product FROM codes WHERE fingerprint IN (${fingerprints.map(() => '?').join(',')}))
     INSERT INTO inventory_codes(seq,batch,product,created)
     SELECT c.seq,MIN(c.seq) OVER (),c.product,? FROM incoming c
     WHERE c.product=? AND NOT EXISTS (SELECT 1 FROM inventory_codes i WHERE i.seq=c.seq)`,
    ...fingerprints,
    nowOf(ctx),
    product,
  )
  const result = await ctx.db.batch([...statements, record])
  return result.slice(0, statements.length)
}

function productId(value) {
  requireThat(typeof value === 'string' && /^p_[a-f0-9]{32}$/.test(value))
  return value
}

function numberParam(params, name) {
  if (!params.has(name)) return null
  const value = params.get(name)
  requireThat(/^[1-9]\d{0,15}$/.test(value))
  return integer(Number(value), 1, Number.MAX_SAFE_INTEGER)
}

function itemView({ seq, state, owner }) {
  return {
    seq,
    state,
    ...(/^o_[a-f0-9]{32}$/.test(owner) && { orderId: owner }),
    ...(/^b_[a-f0-9]{32}$/.test(owner) && { wholesaleId: owner }),
  }
}

function batchPage(condition, scope = '', limit = pageSize + 1) {
  return `SELECT b.id,b.productId,p.name,x.variant,b.createdAt,b.total,b.free,b.sent,b.held,b.disabled
    FROM (
      SELECT c.batch AS id,c.product AS productId,c.created AS createdAt,COUNT(*) AS total,
        SUM(${states.get('free')}) AS free,SUM(${states.get('sent')}) AS sent,
        SUM(${states.get('held')}) AS held,SUM(${states.get('disabled')}) AS disabled
      FROM cards c ${scope} GROUP BY c.batch ${condition ? `HAVING SUM(${condition})>0` : ''}
      ORDER BY c.batch DESC
    ) b JOIN products p ON p.id=b.productId AND p.origin='local'
    LEFT JOIN product_options x ON x.product=p.id ORDER BY b.id DESC LIMIT ${limit}`
}

function matchingCards(product, state) {
  const source = product ? 'codes c WHERE c.product=?'
    : state === 'disabled' ? "codes c WHERE c.owner GLOB 'blocked_*'"
    : "products p CROSS JOIN codes c ON c.product=p.id WHERE p.origin='local'"
  return `SELECT c.seq FROM ${source} AND ${states.get(state)} LIMIT ${maxBatchSize + 1}`
}

function batchQuery(db, product, batch, state, cursor) {
  const conditions = []
  const values = []
  if (product) {
    conditions.push('i.product=?')
    values.push(product)
  }
  if (batch) {
    conditions.push('i.batch=?')
    values.push(batch)
  } else if (cursor) {
    conditions.push('i.batch<?')
    values.push(cursor)
  }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''
  const cards = `WITH cards AS NOT MATERIALIZED (
    SELECT i.batch,i.product,i.created,i.seq,c.state,c.owner FROM inventory_codes i
    JOIN codes c ON c.seq=i.seq AND c.product=i.product ${where})`
  if (batch || !state) return sql(db, `${cards} ${batchPage()}`, ...values)
  const condition = states.get(state)
  const selected = 'WHERE c.batch IN (SELECT i.batch FROM matches m CROSS JOIN inventory_codes i ON i.seq=m.seq)'
  const sparseLimit = `(SELECT CASE WHEN dense THEN 0 ELSE ${pageSize + 1} END FROM mode)`
  const denseLimit = `(SELECT CASE WHEN dense THEN ${pageSize + 1} ELSE 0 END FROM mode)`
  return sql(
    db,
    `${cards}, matches AS MATERIALIZED (${matchingCards(product, state)}),
       mode AS MATERIALIZED (SELECT COUNT(*)>${maxBatchSize} AS dense FROM matches)
     SELECT * FROM (${batchPage(condition, selected, sparseLimit)})
     UNION ALL
     SELECT * FROM (${batchPage(condition, '', denseLimit)})
     ORDER BY id DESC`,
    ...values,
    ...(product ? [product] : []),
  )
}

function itemQuery(db, batch, state, cursor) {
  return sql(
    db,
    `SELECT i.seq,${stateOfCode} AS state,c.owner ${localCodes}
     WHERE i.batch=? ${cursor ? 'AND i.seq>?' : ''} ${state ? `AND (${stateOfCode})=?` : ''}
     ORDER BY i.seq LIMIT ${pageSize + 1}`,
    batch,
    ...(cursor ? [cursor] : []),
    ...(state ? [state] : []),
  )
}

export async function readInventory(ctx, params = new URLSearchParams()) {
  for (const key of params.keys()) {
    requireThat(['product', 'batch', 'state', 'cursor'].includes(key) && params.getAll(key).length === 1)
  }
  const product = params.has('product') ? productId(params.get('product')) : null
  const batch = numberParam(params, 'batch')
  const cursor = numberParam(params, 'cursor')
  const state = params.get('state')
  requireThat(state === null || states.has(state))
  const query = batchQuery(ctx.db, product, batch, state, cursor)
  if (!batch) {
    const { results } = await query.all()
    const batches = results.slice(0, pageSize)
    return { batches, next: results.length > pageSize ? batches.at(-1).id : null }
  }
  const [summary, rows] = await ctx.db.batch([query, itemQuery(ctx.db, batch, state, cursor)])
  requireThat(summary.results.length, 404, 'not_found')
  const items = rows.results.slice(0, pageSize).map(itemView)
  return { batch: summary.results[0], items, next: rows.results.length > pageSize ? items.at(-1).seq : null }
}

async function lookup(ctx, data) {
  requireThat(Object.keys(data).length === 1)
  const fingerprint = await tag(ctx, 'stock', cleanCode(data.code))
  const row = await one(
    ctx.db,
    `SELECT i.seq,i.batch,i.product AS productId,p.name,x.variant,i.created AS createdAt,
       ${stateOfCode} AS state,c.owner
     ${localCodes} WHERE c.fingerprint=?`,
    fingerprint,
  )
  if (!row) return { ok: true, match: null }
  const { batch, productId, name, variant, createdAt } = row
  return { ok: true, match: { batch, productId, name, ...(variant && { variant }), createdAt, ...itemView(row) } }
}

export async function writeInventory(ctx, path, data) {
  if (path === '/inventory/lookup') return lookup(ctx, data)
  const disable = path === '/inventory/disable'
  requireThat(disable || path === '/inventory/restore', 404, 'not_found')
  requireThat(Object.keys(data).length === 3)
  const product = productId(data.productId)
  const batch = integer(data.batch, 1, Number.MAX_SAFE_INTEGER)
  const seq = data.all === true ? null : integer(data.seq, 1, Number.MAX_SAFE_INTEGER)
  const free = "state='free',owner=NULL"
  const blocked = "state='held',owner='blocked_'||seq"
  const eligible = disable ? "state='free' AND owner IS NULL" : "state='held' AND owner='blocked_'||seq"
  const update = sql(
    ctx.db,
    `UPDATE codes SET ${disable ? blocked : free} WHERE ${eligible} AND product=?
       AND seq IN (SELECT seq FROM inventory_codes WHERE product=? AND batch=? ${seq ? 'AND seq=?' : ''})
       AND EXISTS (SELECT 1 FROM products WHERE id=? AND origin='local')`,
    product,
    product,
    batch,
    ...(seq ? [seq] : []),
    product,
  )
  const [, count] = await ctx.db.batch([update, sql(ctx.db, 'SELECT changes() AS changed')])
  const changed = count.results[0].changed
  requireThat(changed > 0, 409, 'conflict')
  return { ok: true, changed }
}
