import { wholesaleQuantity } from './upstream.js'
import { retailPriceAtCreation } from './sale.js'
import { basketGuard, basketOrder } from './basket.js'
import { promotionGuard } from './promotions.js'

export const guards = [
  `CREATE TRIGGER IF NOT EXISTS count_created AFTER INSERT ON orders
   BEGIN UPDATE totals SET pending=pending+1 WHERE id=1; END`,
  `CREATE TRIGGER IF NOT EXISTS count_order AFTER UPDATE OF state,verified,ticket ON orders
   BEGIN
     UPDATE suppliers SET generation=generation+1 WHERE id=NEW.supplier AND
       (OLD.state IN ('expired','delivered') OR (OLD.state='review' AND OLD.verified IS NOT NULL))<>
       (NEW.state IN ('expired','delivered') OR (NEW.state='review' AND NEW.verified IS NOT NULL));
     UPDATE totals SET
       pending=pending+(NEW.state NOT IN ('expired','review','delivered'))-(OLD.state NOT IN ('expired','review','delivered')),
       review=review+(NEW.state='review')-(OLD.state='review'),
       tickets=tickets+(NEW.ticket IS 'open')-(OLD.ticket IS 'open'),
       delivered=delivered+(NEW.origin<>'deposit' AND NEW.state='delivered' AND OLD.state<>'delivered'),
       sales=sales+NEW.amount*(NEW.origin<>'deposit' AND NEW.verified IS NOT NULL AND OLD.verified IS NULL)
       WHERE id=1;
   END`,
  ...[
    ['products', 200, 'id'],
    ['dealers', 200, 'id'],
    ['suppliers', 50, 'id'],
  ].map(
    ([table, limit, key]) => `CREATE TRIGGER IF NOT EXISTS limit_${table} BEFORE INSERT ON ${table}
     BEGIN
       SELECT RAISE(ABORT,'shop_limit') WHERE (SELECT COUNT(*) FROM ${table}) >= ${limit}
       AND NOT EXISTS(SELECT 1 FROM ${table} WHERE ${key}=NEW.${key});
     END`,
  ),
  `CREATE TRIGGER IF NOT EXISTS limit_coupons BEFORE INSERT ON coupons WHEN NEW.code>='-'
   BEGIN
     SELECT RAISE(ABORT,'shop_limit') WHERE (SELECT COUNT(*) FROM coupons WHERE code>='-')>=500
       AND NOT EXISTS(SELECT 1 FROM coupons WHERE code=NEW.code);
   END`,
  `CREATE TRIGGER IF NOT EXISTS stock_created AFTER INSERT ON codes
   BEGIN
     UPDATE products SET stock=stock+(NEW.state='free'), sold=sold+(NEW.state='sent')
       WHERE id=NEW.product;
   END`,
  `CREATE TRIGGER IF NOT EXISTS guard_order BEFORE INSERT ON orders
  BEGIN
    SELECT RAISE(ABORT,'stale_shop') WHERE NEW.state<>'creating' OR NOT EXISTS (
      SELECT 1 FROM shop WHERE id=1 AND open=1 AND treasury=NEW.treasury AND payment_mode=NEW.payment_mode);
    SELECT RAISE(ABORT,'inactive_dealer') WHERE NEW.origin='deposit' AND NOT EXISTS (
      SELECT 1 FROM dealers WHERE id=NEW.dealer AND active=1);
    SELECT RAISE(ABORT,'stale_product') WHERE NEW.origin<>'deposit' AND NOT (${basketOrder}) AND NOT EXISTS (
      SELECT 1 FROM products p WHERE p.id=NEW.product AND p.active=1 AND ${retailPriceAtCreation}=NEW.price
      AND p.origin=NEW.origin AND p.name=NEW.name AND p.supplier IS NEW.supplier
      AND p.upstream IS NEW.upstream AND p.sku IS NEW.sku AND p.cost IS NEW.cost AND p.currency IS NEW.currency);
    SELECT RAISE(ABORT,'quota') WHERE NEW.ip IS NOT NULL AND (
      (SELECT COUNT(*) FROM orders WHERE ip=NEW.ip AND created>=NEW.created-60000) >= 5 OR
      (SELECT COUNT(*) FROM orders WHERE ip=NEW.ip AND expires>NEW.created
        AND state IN ('creating','pending','partial','confirming')) >= 3);
    SELECT RAISE(ABORT,'quantity_limit') WHERE NEW.qty>COALESCE((
      SELECT quantity_limit FROM product_options WHERE product=NEW.product),10);
    ${basketGuard}
    ${promotionGuard}
  END`,
  `CREATE TRIGGER IF NOT EXISTS reserve_local AFTER INSERT ON orders WHEN NEW.origin='local'
    AND NEW.product IS NOT NULL AND NOT EXISTS (SELECT 1 FROM manual_products WHERE product=NEW.product)
  BEGIN
    UPDATE codes SET state='held',owner=NEW.id WHERE seq IN
      (SELECT seq FROM codes WHERE product=NEW.product AND state='free' ORDER BY seq LIMIT NEW.qty);
    SELECT RAISE(ABORT,'out_of_stock') WHERE changes()<>NEW.qty;
  END`,
  `CREATE TRIGGER IF NOT EXISTS reserve_remote AFTER INSERT ON orders WHEN NEW.origin IN ('peer','dujiao')
  BEGIN
    UPDATE suppliers SET generation=generation+1 WHERE id=NEW.supplier AND generation=NEW.generation;
    SELECT RAISE(ABORT,'stale_quote') WHERE changes()<>1;
    UPDATE products SET stock=stock-1,held=held+1 WHERE id=NEW.product AND (stock IS NULL OR stock>0);
    SELECT RAISE(ABORT,'out_of_stock') WHERE changes()<>1;
  END`,
  `CREATE TRIGGER IF NOT EXISTS release_order AFTER UPDATE OF state ON orders
  WHEN NEW.state='expired' AND OLD.state<>'expired'
  BEGIN
    SELECT RAISE(ABORT,'payment_seen') WHERE OLD.state NOT IN ('creating','pending','confirming','review')
      OR OLD.received<>'0' OR NEW.received<>'0' OR NEW.verified IS NOT NULL;
    UPDATE codes SET state='free',owner=NULL WHERE owner=NEW.id AND state='held';
    UPDATE products SET stock=stock+(stock_deficit=0),stock_deficit=max(0,stock_deficit-1),held=held-1
      WHERE id=NEW.product AND NEW.origin IN ('peer','dujiao');
    UPDATE products SET stock=min(stock+1,999999),held=held-1
      WHERE id=NEW.product AND EXISTS(SELECT 1 FROM manual_orders WHERE order_id=NEW.id);
    UPDATE coupons SET used=used-1 WHERE code=NEW.coupon;
  END`,
  `CREATE TRIGGER IF NOT EXISTS guard_receipt BEFORE UPDATE OF verified,state ON orders
  WHEN NEW.verified IS NOT NULL AND OLD.verified IS NULL
  BEGIN
    SELECT RAISE(ABORT,'not_confirmed') WHERE OLD.state NOT IN ('pending','partial','confirming','review')
      OR NEW.state NOT IN ('delivered','paid') OR NEW.block IS NULL OR NEW.block<1
      OR NEW.block_time IS NULL OR NEW.block_time+999<NEW.created OR NEW.block_time>=NEW.expires
      OR NEW.block_hash IS NULL OR length(NEW.block_hash)<>66 OR NEW.block_hash NOT GLOB '0x*'
      OR substr(NEW.block_hash,3) GLOB '*[^a-fA-F0-9]*' OR NEW.block_hash='0x'||printf('%064d',0)
      OR NEW.accepted IS NOT (CAST(NEW.amount AS TEXT)||'000000000000')
      OR (length(NEW.accepted),NEW.accepted)>(length(NEW.received),NEW.received)
      OR (NEW.received<>NEW.accepted AND NEW.verified<NEW.expires) OR NEW.collect_id IS NULL OR NEW.address IS NULL;
  END`,
  `CREATE TRIGGER IF NOT EXISTS sweep_accounting AFTER UPDATE OF swept,verified,received,accepted ON orders
  WHEN NEW.verified IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT,'sweep_conflict') WHERE NEW.swept='' OR NEW.swept GLOB '*[^0-9]*'
      OR (length(NEW.swept)>1 AND NEW.swept LIKE '0%')
      OR length(NEW.received) NOT BETWEEN 1 AND 30 OR NEW.received GLOB '*[^0-9]*' OR NEW.received LIKE '0%'
      OR (length(NEW.received),NEW.received)<(length(OLD.received),OLD.received)
      OR (OLD.verified IS NOT NULL AND NEW.accepted IS NOT OLD.accepted)
      OR (NEW.received<>NEW.accepted AND NEW.sweep_issue IS NOT 'additional_payment')
      OR (length(NEW.swept),NEW.swept)>(length(NEW.received),NEW.received)
      OR (length(NEW.swept),NEW.swept)<(length(OLD.swept),OLD.swept)
      OR (NEW.swept=NEW.received)<>(NEW.sweep_due IS NULL);
    UPDATE totals SET
      unswept=unswept+CAST(substr(NEW.received,1,max(0,length(NEW.received)-12)) AS INTEGER)
        -(OLD.verified IS NOT NULL)*CAST(substr(OLD.received,1,max(0,length(OLD.received)-12)) AS INTEGER)
        +CAST(substr(OLD.swept,1,max(0,length(OLD.swept)-12)) AS INTEGER)
        -CAST(substr(NEW.swept,1,max(0,length(NEW.swept)-12)) AS INTEGER)
        +(dust+CAST(substr(NEW.received,-12) AS INTEGER)-(OLD.verified IS NOT NULL)*CAST(substr(OLD.received,-12) AS INTEGER)
          +CAST(substr(OLD.swept,-12) AS INTEGER)-CAST(substr(NEW.swept,-12) AS INTEGER))/1000000000000,
      dust=(dust+CAST(substr(NEW.received,-12) AS INTEGER)-(OLD.verified IS NOT NULL)*CAST(substr(OLD.received,-12) AS INTEGER)
          +CAST(substr(OLD.swept,-12) AS INTEGER)-CAST(substr(NEW.swept,-12) AS INTEGER))%1000000000000
      WHERE id=1;
  END`,
  `CREATE TRIGGER IF NOT EXISTS guard_delivery AFTER UPDATE OF state ON orders
  WHEN NEW.state='delivered' AND OLD.state<>'delivered'
  BEGIN
    SELECT RAISE(ABORT,'not_confirmed') WHERE NEW.verified IS NULL OR NEW.block_hash IS NULL OR
      OLD.state IN ('expired','creating') OR
      (NEW.origin IN ('peer','dujiao') AND (OLD.verified IS NULL OR OLD.state NOT IN ('procuring','review')));
    UPDATE codes SET state='sent' WHERE NEW.origin='local' AND owner=NEW.id
      AND (NEW.product IS NULL OR product=NEW.product) AND state='held';
    SELECT RAISE(ABORT,'missing_stock') WHERE NEW.origin='local' AND changes()<>
      CASE WHEN NEW.product IS NULL THEN coalesce((SELECT sum(qty) FROM cart_lines WHERE order_id=NEW.id),-1)
        ELSE NEW.qty END
      AND NOT EXISTS (SELECT 1 FROM manual_orders WHERE order_id=NEW.id AND content IS NOT NULL
        AND OLD.state='paid' AND OLD.verified IS NOT NULL);
    UPDATE products SET held=held-1,sold=sold+1 WHERE id=NEW.product
      AND EXISTS (SELECT 1 FROM manual_orders WHERE order_id=NEW.id);
    SELECT RAISE(ABORT,'missing_stock') WHERE NEW.origin IN ('peer','dujiao')
      AND NOT EXISTS (SELECT 1 FROM codes WHERE owner=NEW.id AND product=NEW.product AND state='sent');
    UPDATE products SET stock_deficit=min(stock_deficit,held-1),held=held-1
      WHERE id=NEW.product AND NEW.origin IN ('peer','dujiao');
    UPDATE dealers SET balance=balance+NEW.amount
      WHERE id=NEW.dealer AND NEW.origin='deposit';
    SELECT RAISE(ABORT,'missing_dealer') WHERE NEW.origin='deposit' AND changes()<>1;
  END`,
  `CREATE TRIGGER IF NOT EXISTS terminal_order BEFORE UPDATE OF state ON orders
    WHEN OLD.state IN ('expired','delivered') AND NEW.state<>OLD.state
    BEGIN SELECT RAISE(ABORT,'terminal_order'); END`,
  `CREATE TRIGGER IF NOT EXISTS order_message AFTER INSERT ON messages
  BEGIN
    SELECT RAISE(ABORT,'thread_limit') WHERE (SELECT COUNT(*) FROM messages WHERE order_id=NEW.order_id)>
      CASE WHEN NEW.role='buyer' THEN 50 ELSE 80 END;
    UPDATE orders SET ticket=CASE WHEN NEW.role='merchant' THEN 'replied' ELSE 'open' END WHERE id=NEW.order_id;
  END`,
  `CREATE TRIGGER IF NOT EXISTS wholesale_stock AFTER INSERT ON wholesale_orders
  BEGIN
    SELECT RAISE(ABORT,'stale_product') WHERE NOT EXISTS(
      SELECT 1 FROM products p JOIN shop s ON s.id=1 WHERE p.id=NEW.product AND p.active=1
      AND p.origin='local' AND p.wholesale*${wholesaleQuantity('NEW.id')}=NEW.cost AND s.open=1);
    UPDATE dealers SET balance=balance-NEW.cost WHERE id=NEW.dealer AND active=1 AND balance>=NEW.cost;
    SELECT RAISE(ABORT,'insufficient_balance') WHERE changes()<>1;
    UPDATE codes SET state='sent',owner=NEW.id WHERE seq IN (
      SELECT seq FROM codes WHERE product=NEW.product AND state='free'
      ORDER BY seq LIMIT ${wholesaleQuantity('NEW.id')});
    SELECT RAISE(ABORT,'out_of_stock') WHERE changes()<>${wholesaleQuantity('NEW.id')};
  END`,
]
