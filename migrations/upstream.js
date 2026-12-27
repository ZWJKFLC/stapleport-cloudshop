export const wholesaleQuantity = (key) =>
  `coalesce((SELECT qty FROM dujiao_orders WHERE purchase=${key}),1)`

export const upstreamSchema = [
  `CREATE TABLE IF NOT EXISTS dujiao_dealers (
    user_id INTEGER PRIMARY KEY, dealer TEXT NOT NULL UNIQUE REFERENCES dealers(id),
    key_tag TEXT NOT NULL UNIQUE, sealed TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS dujiao_items (
    id INTEGER PRIMARY KEY, product TEXT NOT NULL REFERENCES products(id),
    price INTEGER NOT NULL CHECK(price>0 AND price%10000=0),
    stock_updated INTEGER NOT NULL DEFAULT 0, UNIQUE(product,price))`,
  `INSERT OR IGNORE INTO dujiao_items(product,price)
    SELECT id,wholesale FROM products WHERE origin='local' AND active=1 AND wholesale>0 AND wholesale%10000=0 ORDER BY id`,
  ...['INSERT', 'UPDATE OF wholesale,active'].map((op) =>
    `CREATE TRIGGER IF NOT EXISTS dujiao_item_${op.split(' ')[0]} AFTER ${op} ON products
     WHEN NEW.origin='local' AND NEW.active=1 AND NEW.wholesale>0 AND NEW.wholesale%10000=0
     BEGIN
       INSERT INTO dujiao_items(product,price) VALUES(NEW.id,NEW.wholesale)
       ON CONFLICT(product,price) DO NOTHING;
     END`,
  ),
  `CREATE TRIGGER IF NOT EXISTS dujiao_stock AFTER UPDATE OF stock ON products
    WHEN NEW.stock IS NOT OLD.stock AND NEW.wholesale IS NOT NULL AND NEW.wholesale%10000=0
    BEGIN
      UPDATE dujiao_items SET stock_updated=max(stock_updated,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))
      WHERE product=NEW.id AND price=NEW.wholesale;
    END`,
  `CREATE TABLE IF NOT EXISTS dujiao_orders (
    id INTEGER PRIMARY KEY, dealer TEXT NOT NULL REFERENCES dujiao_dealers(dealer),
    reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 64),
    item INTEGER NOT NULL REFERENCES dujiao_items(id), name TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 10 AND typeof(qty)='integer'),
    purchase TEXT NOT NULL UNIQUE REFERENCES wholesale_orders(id), created INTEGER NOT NULL,
    UNIQUE(dealer,reference))`,
  `CREATE TRIGGER IF NOT EXISTS dujiao_purchase AFTER INSERT ON dujiao_orders
    BEGIN
      INSERT INTO wholesale_orders(id,dealer,reference,product,cost,created)
      SELECT NEW.purchase,NEW.dealer,NEW.reference,m.product,m.price*NEW.qty,NEW.created
      FROM dujiao_items m WHERE m.id=NEW.item;
      SELECT RAISE(ABORT,'stale_product') WHERE changes()<>1;
    END`,
]
