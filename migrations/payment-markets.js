import { schemaVersion as previous } from './retail-v3.js'

export const schemaVersion = 4

export async function enableMarkets(db, fingerprint, shop, enabled) {
  const sql = (query, ...args) => args.length ? db.prepare(query).bind(...args) : db.prepare(query)
  await db.batch([
    sql('ALTER TABLE orders ADD COLUMN market TEXT'),
    sql("CREATE INDEX receipt_due ON orders(sweep_until) WHERE sweep_issue='receipt_pending' AND sweep_due IS NULL"),
    sql('ALTER TABLE shop ADD COLUMN market_revision INTEGER NOT NULL DEFAULT 1 CHECK(market_revision>0)'),
    sql("ALTER TABLE shop ADD COLUMN payment_markets TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payment_markets))"),
    sql(`UPDATE shop SET payment_markets=?,market_revision=CASE WHEN
      payment_mode=? AND treasury=? AND EXISTS(SELECT 1 FROM app_meta WHERE id=1 AND version=? AND key_tag=?)
      THEN 1 ELSE 0 END WHERE id=1`, enabled, shop.paymentMode, shop.treasury, previous, fingerprint),
    sql(`CREATE TRIGGER market_at_purchase BEFORE INSERT ON orders
      WHEN (NEW.origin='deposit' AND NEW.market IS NOT NULL) OR
        (NEW.origin<>'deposit' AND NOT EXISTS (
          SELECT 1 FROM shop, json_each(shop.payment_markets) AS m WHERE shop.id=1 AND m.value=NEW.market))
      BEGIN SELECT RAISE(ABORT,'market_changed'); END`),
    sql(`CREATE TRIGGER market_immutable BEFORE UPDATE OF market,channel,treasury,payment_mode ON orders
      WHEN NEW.market IS NOT OLD.market OR NEW.channel IS NOT OLD.channel OR
        NEW.treasury IS NOT OLD.treasury OR NEW.payment_mode IS NOT OLD.payment_mode
      BEGIN SELECT RAISE(ABORT,'market_changed'); END`),
    sql(`CREATE TRIGGER market_wallet BEFORE UPDATE OF treasury ON shop
      WHEN NEW.treasury<>OLD.treasury AND json_array_length(OLD.payment_markets)>1
      BEGIN SELECT RAISE(ABORT,'market_change_treasury'); END`),
    sql(`CREATE TRIGGER market_revision_bump AFTER UPDATE OF treasury,payment_mode ON shop
      WHEN NEW.treasury<>OLD.treasury OR NEW.payment_mode<>OLD.payment_mode
      BEGIN UPDATE shop SET market_revision=market_revision+1 WHERE id=1; END`),
    sql(`CREATE TRIGGER market_log AFTER UPDATE OF payment_markets ON shop
      WHEN NEW.payment_markets<>OLD.payment_markets BEGIN
      INSERT INTO shop_changes(created,area,event) VALUES(unixepoch()*1000,'shop','payment'); END`),
    sql("INSERT INTO shop_changes(created,area,event) VALUES(unixepoch()*1000,'shop','payment')"),
    sql('UPDATE app_meta SET version=? WHERE id=1 AND version=? AND key_tag=?', schemaVersion, previous, fingerprint),
  ])
}
