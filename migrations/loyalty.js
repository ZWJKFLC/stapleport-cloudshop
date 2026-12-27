export const loyaltySchema = [
  `CREATE TABLE IF NOT EXISTS loyalty_settings (
    id INTEGER PRIMARY KEY CHECK(id=1), active INTEGER NOT NULL CHECK(active IN (0,1)),
    version INTEGER NOT NULL, levels TEXT NOT NULL,
    issued INTEGER NOT NULL DEFAULT 0, repeat_orders INTEGER NOT NULL DEFAULT 0)`,
  `INSERT OR IGNORE INTO loyalty_settings (id,active,version,levels) VALUES (1,0,0,'[]')`,
  `CREATE TABLE IF NOT EXISTS loyalty_members (
    code TEXT PRIMARY KEY CHECK(length(code)=65 AND substr(code,1,1)='!'),
    first_order TEXT UNIQUE NOT NULL REFERENCES orders(id),
    credit INTEGER NOT NULL CHECK(credit BETWEEN 1000000 AND 10000000000000))`,
  `CREATE VIEW IF NOT EXISTS loyalty_rates AS
    SELECT m.code,m.first_order,
      (SELECT json_extract(v.value,'$.bps') FROM json_each(s.levels) v
        WHERE json_extract(v.value,'$.minimum')<=m.credit ORDER BY v.key DESC LIMIT 1) AS bps
    FROM loyalty_members m JOIN loyalty_settings s ON s.id=1 AND s.active=1`,
  `CREATE TRIGGER IF NOT EXISTS issue_member AFTER INSERT ON loyalty_members
   BEGIN
    INSERT INTO coupons(code,discount,cap,active) VALUES(NEW.code,0,2147483647,1);
    UPDATE loyalty_settings SET issued=issued+1 WHERE id=1;
   END`,
  `CREATE TRIGGER IF NOT EXISTS credit_member AFTER UPDATE OF state ON orders
   WHEN NEW.state='delivered' AND OLD.state<>'delivered' AND NEW.coupon<'-'
   BEGIN
    UPDATE loyalty_members SET credit=min(credit+NEW.amount,10000000000000)
      WHERE code=NEW.coupon AND NEW.origin='local' AND NEW.verified IS NOT NULL;
    SELECT RAISE(ABORT,'invalid_coupon') WHERE changes()<>1;
    UPDATE loyalty_settings SET repeat_orders=repeat_orders+1 WHERE id=1;
   END`,
]
