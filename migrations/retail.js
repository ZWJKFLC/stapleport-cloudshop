export const retailSchema = [
  `CREATE TRIGGER IF NOT EXISTS guard_product_revision BEFORE UPDATE OF updated ON products
   WHEN NEW.updated<=OLD.updated
   BEGIN
    SELECT RAISE(ABORT,'stale_quote');
   END`,
  `CREATE TABLE IF NOT EXISTS product_options (
    product TEXT PRIMARY KEY REFERENCES products(id),
    group_name TEXT COLLATE NOCASE, variant TEXT COLLATE NOCASE,
    position INTEGER NOT NULL DEFAULT 0 CHECK(position BETWEEN 0 AND 9999),
    quantity_limit INTEGER NOT NULL CHECK(quantity_limit BETWEEN 1 AND 10),
    stock_display TEXT NOT NULL CHECK(stock_display IN ('exact','status','range','hidden')),
    instructions TEXT, seo_title TEXT NOT NULL, seo_description TEXT NOT NULL,
    CHECK((group_name IS NULL)=(variant IS NULL)), UNIQUE(group_name,variant))`,
  `CREATE TABLE IF NOT EXISTS order_options (
    order_id TEXT PRIMARY KEY REFERENCES orders(id), revision INTEGER NOT NULL,
    group_name TEXT, variant TEXT, instructions TEXT)`,
  `CREATE TABLE IF NOT EXISTS manual_products (
    product TEXT PRIMARY KEY REFERENCES products(id), prompt TEXT NOT NULL, fields TEXT,
    CHECK(fields IS NULL OR prompt=''))`,
  `CREATE TABLE IF NOT EXISTS manual_orders (
    order_id TEXT PRIMARY KEY REFERENCES orders(id), prompt TEXT NOT NULL,
    fields TEXT, answer TEXT, content TEXT)`,
  `CREATE INDEX IF NOT EXISTS manual_queue ON orders(created DESC,id DESC)
    WHERE origin='local' AND state='paid' AND verified IS NOT NULL`,
  `CREATE TRIGGER IF NOT EXISTS manual_product_guard BEFORE INSERT ON manual_products
   BEGIN
     SELECT RAISE(ABORT,'invalid_manual') WHERE NOT EXISTS (
       SELECT 1 FROM products WHERE id=NEW.product AND origin='local' AND wholesale IS NULL
       AND migration_sku IS NULL AND held=0 AND sold=0)
       OR EXISTS (SELECT 1 FROM codes WHERE product=NEW.product)
       OR EXISTS (SELECT 1 FROM orders WHERE product=NEW.product);
   END`,
  `CREATE TRIGGER IF NOT EXISTS manual_card_guard BEFORE INSERT ON codes
    WHEN EXISTS (SELECT 1 FROM manual_products WHERE product=NEW.product)
    BEGIN SELECT RAISE(ABORT,'invalid_manual'); END`,
  `CREATE TRIGGER IF NOT EXISTS manual_price_guard BEFORE UPDATE OF wholesale ON products
    WHEN NEW.wholesale IS NOT NULL AND EXISTS (SELECT 1 FROM manual_products WHERE product=NEW.id)
    BEGIN SELECT RAISE(ABORT,'invalid_manual'); END`,
  `CREATE TRIGGER IF NOT EXISTS retail_snapshot AFTER INSERT ON orders WHEN NEW.product IS NOT NULL
   BEGIN
     INSERT INTO order_options(order_id,revision,group_name,variant,instructions)
       SELECT NEW.id,p.updated,x.group_name,x.variant,x.instructions
       FROM products p JOIN product_options x ON x.product=p.id WHERE p.id=NEW.product;
     INSERT INTO manual_orders(order_id,prompt,fields)
       SELECT NEW.id,prompt,fields FROM manual_products WHERE product=NEW.product;
   END`,
  `CREATE TRIGGER IF NOT EXISTS reserve_manual AFTER INSERT ON orders
    WHEN EXISTS (SELECT 1 FROM manual_products WHERE product=NEW.product)
    BEGIN
      UPDATE products SET stock=stock-1,held=held+1
        WHERE id=NEW.product AND NEW.qty=1 AND (stock IS NULL OR stock>0);
      SELECT RAISE(ABORT,'out_of_stock') WHERE changes()<>1;
    END`,
  `CREATE TRIGGER IF NOT EXISTS manual_content_guard BEFORE UPDATE OF content ON manual_orders
    WHEN OLD.content IS NOT NULL OR NEW.content IS NULL OR NOT EXISTS (
      SELECT 1 FROM orders WHERE id=OLD.order_id AND state='paid' AND verified IS NOT NULL)
    BEGIN SELECT RAISE(ABORT,'invalid_manual'); END`,
]
