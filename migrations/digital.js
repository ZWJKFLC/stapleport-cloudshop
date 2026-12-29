import { digitalFileSchema } from './digital-files.js'
import { digitalApiSchema } from './digital-api.js'
import { digitalEnglishSchema } from './english.js'

const fileGuard = (event, suffix) => `CREATE TRIGGER IF NOT EXISTS digital_file_${suffix} BEFORE ${event} ON digital_products
  WHEN NEW.file_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM digital_files WHERE id=NEW.file_id AND ready=1)
  BEGIN SELECT RAISE(ABORT,'file_unavailable'); END`

export const digitalSchema = [
  ...digitalFileSchema,
  `CREATE TABLE IF NOT EXISTS digital_texts (
    id TEXT PRIMARY KEY, product TEXT NOT NULL REFERENCES manual_products(product), sealed TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS digital_products (
    product TEXT PRIMARY KEY REFERENCES manual_products(product),
    kind TEXT NOT NULL CHECK(kind IN ('file','content','api')),
    file_id TEXT REFERENCES digital_files(id), body TEXT REFERENCES digital_texts(id),
    api_sku TEXT, api_target TEXT,
    CHECK((body IS NOT NULL)=(kind='content') AND (kind<>'file' OR file_id IS NOT NULL)
      AND (kind<>'api' OR file_id IS NULL)
      AND (api_sku IS NOT NULL)=(kind='api') AND (api_target IS NOT NULL)=(kind='api')))`,
  `CREATE TABLE IF NOT EXISTS digital_orders (
    order_id TEXT PRIMARY KEY REFERENCES manual_orders(order_id),
    kind TEXT NOT NULL CHECK(kind IN ('file','content','api')),
    file_id TEXT REFERENCES digital_files(id) ON DELETE SET NULL, body TEXT REFERENCES digital_texts(id),
    api_sku TEXT, api_target TEXT)`,
  'CREATE INDEX IF NOT EXISTS digital_product_file ON digital_products(file_id)',
  'CREATE INDEX IF NOT EXISTS digital_order_file ON digital_orders(file_id)',
  'CREATE INDEX IF NOT EXISTS digital_text_product ON digital_texts(product)',
  'CREATE INDEX IF NOT EXISTS digital_order_text ON digital_orders(body)',
  fileGuard('INSERT', 'insert'),
  fileGuard('UPDATE OF file_id', 'change'),
  `CREATE TRIGGER IF NOT EXISTS digital_immutable BEFORE UPDATE OF kind ON digital_products
    WHEN NEW.kind<>OLD.kind BEGIN SELECT RAISE(ABORT,'invalid_digital'); END`,
  `CREATE TRIGGER IF NOT EXISTS digital_snapshot AFTER INSERT ON manual_orders
    BEGIN
      INSERT INTO digital_orders(order_id,kind,file_id,body,api_sku,api_target)
        SELECT NEW.order_id,d.kind,d.file_id,d.body,d.api_sku,d.api_target FROM digital_products d
        JOIN orders o ON o.product=d.product WHERE o.id=NEW.order_id;
    END`,
  `CREATE TRIGGER IF NOT EXISTS digital_release AFTER UPDATE OF verified ON orders
    WHEN OLD.verified IS NULL AND NEW.verified IS NOT NULL AND NEW.state='paid' AND NEW.origin='local'
      AND EXISTS (SELECT 1 FROM digital_orders WHERE order_id=NEW.id AND kind IN ('file','content'))
    BEGIN
      UPDATE manual_orders SET content='digital' WHERE order_id=NEW.id AND content IS NULL;
      SELECT RAISE(ABORT,'invalid_digital') WHERE changes()<>1;
      UPDATE orders SET state='delivered' WHERE id=NEW.id AND state='paid';
      SELECT RAISE(ABORT,'invalid_digital') WHERE changes()<>1;
    END`,
  ...digitalApiSchema,
  ...digitalEnglishSchema,
  'CREATE TABLE IF NOT EXISTS digital_schema (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL)',
  'INSERT OR IGNORE INTO digital_schema(id,version) VALUES (1,1)',
]

export const installed = '(SELECT version FROM digital_schema WHERE id=1) AS digital'

export async function readMeta(db, query, ...args) {
  const read = (sql) => (args.length ? db.prepare(sql).bind(...args) : db.prepare(sql)).first()
  try {
    return await read(query)
  } catch (error) {
    if (!/no such table: (?:main\.)?digital_schema\b/.test(error?.message)) throw error
    return read(query.replace(installed, 'NULL AS digital'))
  }
}

export async function installDigital(db) {
  await db.batch(digitalSchema.map((query) => db.prepare(query)))
}
