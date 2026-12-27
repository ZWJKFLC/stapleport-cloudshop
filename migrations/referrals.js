export const referralSchema = [
  `CREATE TABLE IF NOT EXISTS referral_sources (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, active INTEGER NOT NULL CHECK(active IN (0,1)),
    bps INTEGER NOT NULL CHECK(bps BETWEEN 0 AND 9999), version INTEGER NOT NULL DEFAULT 1,
    created INTEGER NOT NULL, orders INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0,
    amount INTEGER NOT NULL DEFAULT 0, estimate INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS referral_orders (
    seq INTEGER PRIMARY KEY, order_id TEXT UNIQUE NOT NULL REFERENCES orders(id),
    source TEXT NOT NULL REFERENCES referral_sources(id), bps INTEGER NOT NULL CHECK(bps BETWEEN 0 AND 9999))`,
  `CREATE INDEX IF NOT EXISTS referral_source ON referral_orders(source,seq DESC)`,
  `CREATE TRIGGER IF NOT EXISTS limit_referrals BEFORE INSERT ON referral_sources
   WHEN (SELECT count(*) FROM referral_sources)>=100
   BEGIN SELECT RAISE(ABORT,'shop_limit'); END`,
  `CREATE TRIGGER IF NOT EXISTS count_referral AFTER INSERT ON referral_orders
   BEGIN UPDATE referral_sources SET orders=orders+1 WHERE id=NEW.source; END`,
  `CREATE TRIGGER IF NOT EXISTS estimate_referral AFTER UPDATE OF state ON orders
   WHEN NEW.state='delivered' AND OLD.state<>'delivered' AND NEW.origin<>'deposit' AND NEW.verified IS NOT NULL
   BEGIN
     UPDATE referral_sources SET delivered=delivered+1, amount=amount+NEW.amount,
       estimate=estimate+NEW.amount*(SELECT bps FROM referral_orders WHERE order_id=NEW.id)/10000
     WHERE id=(SELECT source FROM referral_orders WHERE order_id=NEW.id);
   END`,
]
