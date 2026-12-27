import { retailPriceAtCreation } from './sale.js'

const rows = 'json_each(NEW.reference) j'
const requested = (field) => `json_extract(j.value,'$.${field}')`
const product = requested('productId')
const qty = requested('quantity')
const price = requested('price')
const revision = requested('version')
const total = requested('amount')

export const basketOrder = "NEW.origin='local' AND NEW.product IS NULL"
export const basketSubtotal = `(SELECT sum(${total}) FROM ${rows})`
export const basketGuard = `
    SELECT RAISE(ABORT,'basket_unavailable') WHERE ${basketOrder} AND (
      NEW.qty<>1 OR NEW.supplier IS NOT NULL OR NEW.upstream IS NOT NULL OR NEW.sku IS NOT NULL OR
      NEW.cost IS NOT NULL OR NEW.currency IS NOT NULL OR NEW.generation IS NOT NULL OR
      NEW.reference IS NULL OR length(NEW.reference)>4096 OR json_valid(NEW.reference)=0);
    SELECT RAISE(ABORT,'basket_unavailable') WHERE ${basketOrder} AND (
      json_type(NEW.reference)<>'array' OR json_array_length(NEW.reference) NOT BETWEEN 2 AND 10 OR
      EXISTS (SELECT 1 FROM ${rows} WHERE j.type<>'object'));
    SELECT RAISE(ABORT,'basket_unavailable') WHERE ${basketOrder} AND (
      EXISTS (SELECT 1 FROM ${rows} WHERE typeof(${product})<>'text' OR typeof(${qty})<>'integer'
        OR ${qty} NOT BETWEEN 1 AND 10 OR typeof(${revision})<>'integer'
        OR typeof(${price})<>'integer' OR ${price} NOT BETWEEN 1000000 AND 1000000000000
        OR typeof(${total})<>'integer' OR ${total} NOT BETWEEN 1000000 AND 10000000000000)
      OR (SELECT sum(${qty}) FROM ${rows})>10
      OR (SELECT count(DISTINCT ${product}) FROM ${rows})<>json_array_length(NEW.reference));`

export const basketSchema = [
  `CREATE TABLE IF NOT EXISTS cart_lines (
    order_id TEXT NOT NULL REFERENCES orders(id), position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9),
    product TEXT NOT NULL REFERENCES products(id), name TEXT NOT NULL, variant TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 10), price INTEGER NOT NULL, revision INTEGER NOT NULL,
    amount INTEGER NOT NULL CHECK(amount BETWEEN 1000000 AND qty*price), instructions TEXT,
    PRIMARY KEY(order_id,position), UNIQUE(order_id,product))`,
  `CREATE INDEX IF NOT EXISTS cart_product ON cart_lines(product,order_id)`,
  `CREATE TRIGGER IF NOT EXISTS reserve_basket AFTER INSERT ON orders WHEN ${basketOrder}
   BEGIN
     INSERT INTO cart_lines(order_id,position,product,name,variant,qty,price,revision,amount,instructions)
     SELECT NEW.id,j.key,p.id,p.name,coalesce(x.variant,''),${qty},${price},p.updated,${total},x.instructions
     FROM ${rows} CROSS JOIN products p ON p.id=${product} LEFT JOIN product_options x ON x.product=p.id
     WHERE p.origin='local' AND p.active=1 AND ${retailPriceAtCreation}=${price} AND p.updated=${revision}
       AND ${qty}<=coalesce(x.quantity_limit,10) AND p.stock_issue IS NULL
       AND NOT EXISTS(SELECT 1 FROM manual_products m WHERE m.product=p.id)
       AND ${total}=${qty}*coalesce((SELECT t.price FROM product_tiers t
         WHERE t.product=p.id AND t.active=1 AND t.quantity<=${qty} AND t.price<${price}
         ORDER BY t.quantity DESC LIMIT 1),${price});
     SELECT RAISE(ABORT,'stale_product') WHERE changes()<>json_array_length(NEW.reference)
       OR NEW.price<>(SELECT sum(qty*price) FROM cart_lines WHERE order_id=NEW.id);
   END`,
  `CREATE TRIGGER IF NOT EXISTS reserve_cart_line AFTER INSERT ON cart_lines
   BEGIN
     UPDATE codes SET state='held',owner=NEW.order_id WHERE seq IN
       (SELECT seq FROM codes WHERE product=NEW.product AND state='free' ORDER BY seq LIMIT NEW.qty);
     SELECT RAISE(ABORT,'out_of_stock') WHERE changes()<>NEW.qty;
   END`,
]
