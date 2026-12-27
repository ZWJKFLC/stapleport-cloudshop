export const saleSchema = [
  `CREATE TABLE IF NOT EXISTS product_sales (
    product TEXT PRIMARY KEY REFERENCES products(id), price INTEGER NOT NULL CHECK(price BETWEEN 1000000 AND 999999999999),
    starts INTEGER NOT NULL, ends INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)),
    CHECK(starts>=0 AND starts<ends AND ends<=253402300799999))`,
  `CREATE TRIGGER IF NOT EXISTS retire_sale AFTER UPDATE OF price ON products WHEN NEW.price<>OLD.price
   BEGIN
    UPDATE product_sales SET active=0 WHERE product=NEW.id AND active=1;
   END`,
]

export const retailPriceAtCreation = `coalesce((SELECT s.price FROM product_sales s WHERE s.product=p.id
  AND p.origin='local' AND s.active=1 AND s.price<p.price AND s.starts<=NEW.created AND s.ends>NEW.created),p.price)`
