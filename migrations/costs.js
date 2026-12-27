export const costSchema = [
  `CREATE TABLE IF NOT EXISTS product_costs (
    product TEXT PRIMARY KEY REFERENCES products(id), unit INTEGER CHECK(unit BETWEEN 0 AND 1000000000000),
    revision INTEGER NOT NULL CHECK(revision>0))`,
  `CREATE TABLE IF NOT EXISTS order_costs (
    order_id TEXT NOT NULL REFERENCES orders(id), product TEXT NOT NULL REFERENCES products(id),
    unit INTEGER NOT NULL CHECK(unit BETWEEN 0 AND 1000000000000), PRIMARY KEY(order_id,product))`,
  `CREATE TRIGGER IF NOT EXISTS local_cost AFTER INSERT ON orders
    WHEN NEW.origin='local' AND NEW.product IS NOT NULL
    BEGIN
      INSERT INTO order_costs(order_id,product,unit)
      SELECT NEW.id,product,unit FROM product_costs WHERE product=NEW.product AND unit IS NOT NULL;
    END`,
  `CREATE TRIGGER IF NOT EXISTS cart_cost AFTER INSERT ON cart_lines
    BEGIN
      INSERT INTO order_costs(order_id,product,unit)
      SELECT NEW.order_id,product,unit FROM product_costs WHERE product=NEW.product AND unit IS NOT NULL;
    END`,
]
