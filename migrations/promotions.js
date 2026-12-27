import { basketOrder, basketSubtotal } from './basket.js'

const subtotal = `(SELECT CASE WHEN ${basketOrder} THEN ${basketSubtotal} ELSE NEW.qty*coalesce((
  SELECT price FROM product_tiers WHERE product=NEW.product AND active=1
  AND quantity<=NEW.qty AND price<NEW.price ORDER BY quantity DESC LIMIT 1
),NEW.price) END AS subtotal)`

export const promotionGuard = `
    SELECT RAISE(ABORT,'stale_product') WHERE NEW.coupon IS NULL AND NEW.amount<>${subtotal};
    UPDATE coupons SET used=used+1
      WHERE code=NEW.coupon AND active=1 AND used<cap AND NEW.origin<>'deposit' AND NEW.amount>=1000000
      AND EXISTS (
        SELECT 1 FROM ${subtotal} LEFT JOIN coupon_rules r ON r.code=NEW.coupon
        WHERE (r.product IS NULL OR r.product=NEW.product)
          AND (r.starts_at IS NULL OR r.starts_at<=NEW.created)
          AND (r.ends_at IS NULL OR r.ends_at>NEW.created)
          AND subtotal>=coalesce(r.minimum,0) AND NEW.amount<subtotal
          AND NEW.amount=subtotal-CASE
            WHEN NEW.coupon<'-' THEN subtotal*(SELECT bps FROM loyalty_rates WHERE code=NEW.coupon AND NEW.origin='local')/10000
            WHEN r.bps IS NULL THEN coupons.discount ELSE subtotal*r.bps/10000 END
      );
    SELECT RAISE(ABORT,'invalid_coupon') WHERE NEW.coupon IS NOT NULL AND changes()<>1;`

export const promotionSchema = [
  `CREATE TABLE IF NOT EXISTS coupon_rules (
    code TEXT PRIMARY KEY REFERENCES coupons(code), product TEXT REFERENCES products(id),
    bps INTEGER CHECK(bps BETWEEN 1 AND 9999), minimum INTEGER NOT NULL CHECK(minimum BETWEEN 0 AND 10000000000000),
    starts_at INTEGER, ends_at INTEGER, CHECK(starts_at<ends_at))`,
  `CREATE TABLE IF NOT EXISTS product_tiers (
    product TEXT NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK(quantity BETWEEN 2 AND 10),
    price INTEGER NOT NULL CHECK(price BETWEEN 1 AND 1000000000000 AND price*quantity>=1000000),
    active INTEGER NOT NULL CHECK(active IN (0,1)), PRIMARY KEY(product,quantity))`,
  `CREATE TRIGGER IF NOT EXISTS check_product_tier BEFORE INSERT ON product_tiers
   BEGIN
    SELECT RAISE(ABORT,'stale_quote') WHERE NOT EXISTS (
      SELECT 1 FROM products p WHERE p.id=NEW.product AND p.origin='local' AND p.price>NEW.price
        AND NEW.quantity<=coalesce((SELECT quantity_limit FROM product_options WHERE product=p.id),10)
        AND NOT EXISTS(SELECT 1 FROM manual_products m WHERE m.product=p.id));
   END`,
  `CREATE TRIGGER IF NOT EXISTS retire_price_tiers AFTER UPDATE OF price ON products WHEN NEW.price<OLD.price
   BEGIN
    UPDATE product_tiers SET active=0 WHERE product=NEW.id AND price>=NEW.price AND active=1;
   END`,
  ...['INSERT', 'UPDATE'].map(
    (event) => `CREATE TRIGGER IF NOT EXISTS retire_limit_tiers_${event} AFTER ${event} ON product_options
     WHEN NEW.quantity_limit<10
     BEGIN
      UPDATE product_tiers SET active=0 WHERE product=NEW.product AND quantity>NEW.quantity_limit AND active=1;
     END`,
  ),
  `CREATE TABLE IF NOT EXISTS order_promotions (
    order_id TEXT PRIMARY KEY REFERENCES orders(id), tier_discount INTEGER NOT NULL CHECK(tier_discount>=0),
    coupon_discount INTEGER NOT NULL CHECK(coupon_discount>=0))`,
  `CREATE TRIGGER IF NOT EXISTS snapshot_promotions AFTER INSERT ON orders WHEN NEW.discount>0
   BEGIN
    INSERT INTO order_promotions(order_id,tier_discount,coupon_discount)
      SELECT NEW.id, NEW.price*NEW.qty-subtotal, subtotal-NEW.amount FROM ${subtotal};
   END`,
]
