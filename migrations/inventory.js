import { wholesaleQuantity } from './upstream.js'

const orderProduct = (record) => `(product=${record}.product OR (product IS NULL AND EXISTS
      (SELECT 1 FROM cart_lines c WHERE c.order_id=orders.id AND c.product=${record}.product)))`

export const inventorySchema = [
  `CREATE TABLE IF NOT EXISTS inventory_codes (
    seq INTEGER PRIMARY KEY REFERENCES codes(seq),
    batch INTEGER NOT NULL CHECK(batch>0 AND batch<=seq),
    product TEXT NOT NULL REFERENCES products(id), created INTEGER)`,
  `CREATE INDEX IF NOT EXISTS inventory_batch ON inventory_codes(batch)`,
  `CREATE INDEX IF NOT EXISTS inventory_product ON inventory_codes(product,batch)`,
  `INSERT INTO inventory_codes(seq,batch,product,created)
    SELECT c.seq,MIN(c.seq) OVER (PARTITION BY c.product),c.product,NULL
    FROM codes c JOIN products p ON p.id=c.product
    WHERE p.origin='local' AND NOT EXISTS (SELECT 1 FROM inventory_codes i WHERE i.seq=c.seq)`,
  `DROP TRIGGER IF EXISTS stock_moved`,
  `CREATE TRIGGER stock_moved AFTER UPDATE OF state,owner,product,seq ON codes
   WHEN NEW.state<>OLD.state OR NEW.owner IS NOT OLD.owner OR NEW.product<>OLD.product OR NEW.seq<>OLD.seq
   BEGIN
     SELECT RAISE(ABORT,'invalid_inventory') WHERE OLD.state='sent'
       OR OLD.seq<>NEW.seq OR OLD.product<>NEW.product OR OLD.state=NEW.state
       OR (NEW.state='held' AND NOT (
         (NEW.owner='blocked_'||NEW.seq AND EXISTS (
           SELECT 1 FROM inventory_codes WHERE seq=NEW.seq AND product=NEW.product))
         OR EXISTS (SELECT 1 FROM orders WHERE id=NEW.owner AND ${orderProduct('NEW')}
           AND origin='local' AND state='creating')))
       OR (NEW.state='free' AND OLD.owner<>'blocked_'||OLD.seq AND NOT EXISTS (
         SELECT 1 FROM orders WHERE id=OLD.owner AND ${orderProduct('OLD')} AND state='expired'))
       OR (OLD.state='held' AND NEW.state='sent' AND (
         OLD.owner='blocked_'||OLD.seq OR NEW.owner<>OLD.owner OR NOT EXISTS (
           SELECT 1 FROM orders WHERE id=NEW.owner AND ${orderProduct('NEW')} AND origin='local'
             AND state='delivered' AND verified IS NOT NULL)))
       OR (OLD.state='free' AND NEW.state='sent' AND (
         NOT EXISTS (SELECT 1 FROM wholesale_orders WHERE id=NEW.owner AND product=NEW.product)
         OR (SELECT count(*) FROM codes WHERE owner=NEW.owner AND seq<>NEW.seq)
           >=${wholesaleQuantity('NEW.owner')}));
     UPDATE products SET stock=stock+(NEW.state='free')-(OLD.state='free'),
       held=held+(NEW.state='held' AND NEW.owner<>'blocked_'||NEW.seq)
         -(OLD.state='held' AND OLD.owner<>'blocked_'||OLD.seq),
       sold=sold+(NEW.state='sent')
       WHERE id=NEW.product AND origin='local';
     SELECT RAISE(ABORT,'invalid_inventory') WHERE changes()<>1;
   END`,
]
