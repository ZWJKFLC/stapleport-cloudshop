import { createSchema as v2, schemaVersion as previous } from './upgrade.js'

export const schemaVersion = 3
const columns = {
  products: 'id,name,category,description,price,active,wholesale,origin,supplier,upstream,sku,cost,currency,' +
    'migration_sku,stock,held,stock_deficit,stock_checked,stock_issue,stock_due,stock_attempts,stock_version,sold,created,updated',
  orders: 'id,proof,product,name,amount,price,qty,discount,coupon,origin,supplier,upstream,sku,cost,currency,generation,' +
    'dealer,reference,state,payment_mode,block,block_hash,block_time,swept,sweep_due,sweep_height,sweep_attempts,' +
    'sweep_lock,sweep_until,sweep_issue,channel,treasury,address,collect_id,accepted,received,tx,net,verified,remote,' +
    'dispatch,dispatched,reason,ticket,created,expires,ip,due,lock_id,lock_until,attempts,updated',
  product_tiers: 'product,quantity,price,active',
  product_sales: 'product,price,starts,ends,active',
  cart_lines: 'order_id,position,product,name,variant,qty,price,revision,amount,instructions',
}

const tables = Object.keys(columns)
const affected = (query) => tables.includes(/^CREATE TABLE IF NOT EXISTS (\w+)/.exec(query)?.[1])
const owned = (query) =>
  tables.includes(/^CREATE (?:UNIQUE )?(?:INDEX|TRIGGER) (?:IF NOT EXISTS )?\w+ .*?\bON (\w+)\b/s.exec(query)?.[1])
const canonical = (query) => query.replace(' IF NOT EXISTS ', ' ')

export const createSchema = v2.map((query) => {
  if (!affected(query) && !query.startsWith('CREATE TRIGGER IF NOT EXISTS guard_order ')) return query
  return query.replace(/\b1000000\b/g, '100000').replace(
    'CHECK(amount>=100000)', "CHECK(amount>=100000 AND (origin<>'deposit' OR amount>=1000000))",
  )
})

const definitions = (schema) => schema.filter((q) => affected(q) || owned(q)).map(canonical)
const referencedTables = v2.filter((query) => query.startsWith('CREATE TABLE') && /references/i.test(query)).map(canonical)
const schemaCheck = `INSERT INTO retail_v3_check SELECT
  (SELECT count(*) FROM sqlite_master WHERE tbl_name IN (${tables.map(t => "'" + t + "'").join(',')})
    AND sql IS NOT NULL AND sql IN (SELECT value FROM json_each(?)))=?
  AND (SELECT count(*) FROM sqlite_master WHERE tbl_name IN (${tables.map(t => "'" + t + "'").join(',')})
    AND sql IS NOT NULL)=?`

export function upgradeRetail(db, fingerprint) {
  const sql = (query, ...values) => values.length ? db.prepare(query).bind(...values) : db.prepare(query)
  const check = (schema) => {
    const ddl = definitions(schema)
    return sql(schemaCheck, JSON.stringify(ddl), ddl.length, ddl.length)
  }
  const rebuild = (name) => {
    const copy = 'retail_v3_' + name
    const create = createSchema.find((q) => q.startsWith('CREATE TABLE IF NOT EXISTS ' + name + ' '))
    return [
      sql(`CREATE TABLE ${copy} AS SELECT rowid AS original_rowid,* FROM ${name}`),
      sql(`DROP TABLE ${name}`),
      sql(create),
      sql(`INSERT INTO ${name}(rowid,${columns[name]}) SELECT * FROM ${copy}`),
      sql(`INSERT INTO retail_v3_check SELECT (SELECT count(*) FROM ${copy})=(SELECT count(*) FROM ${name})
        AND NOT EXISTS(SELECT * FROM ${copy} EXCEPT SELECT rowid,* FROM ${name})`),
      sql(`DROP TABLE ${copy}`),
    ]
  }
  return db.batch([
    sql('PRAGMA defer_foreign_keys=ON'),
    sql('CREATE TABLE retail_v3_check (ok INTEGER NOT NULL CHECK(ok=1))'),
    sql('INSERT INTO retail_v3_check SELECT count(*) FROM app_meta WHERE id=1 AND version=? AND key_tag=?', previous, fingerprint),
    check(v2),
    sql(`INSERT INTO retail_v3_check SELECT NOT EXISTS(
      SELECT 1 FROM sqlite_master WHERE type='table' AND instr(lower(sql),'references')>0
      AND sql NOT IN (SELECT value FROM json_each(?)))`, JSON.stringify(referencedTables)),
    ...tables.flatMap(rebuild),
    ...createSchema.filter(owned).map((q) => sql(q)),
    check(createSchema),
    sql('UPDATE app_meta SET version=? WHERE id=1 AND version=? AND key_tag=?', schemaVersion, previous, fingerprint),
    sql('INSERT INTO retail_v3_check SELECT changes()'),
    sql('DROP TABLE retail_v3_check'),
  ])
}
