export const digitalApiSchema = [
  `CREATE TABLE IF NOT EXISTS digital_api_jobs (
    order_id TEXT PRIMARY KEY REFERENCES digital_orders(order_id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','retrying','attention','delivered')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
    manual_retry INTEGER NOT NULL DEFAULT 0 CHECK(manual_retry IN (0,1)),
    due INTEGER, lease TEXT, issue TEXT, completed INTEGER,
    CHECK((due IS NULL)=(status IN ('attention','delivered'))),
    CHECK((completed IS NOT NULL)=(status='delivered')),
    CHECK(lease IS NULL OR status='retrying'))`,
  `CREATE INDEX IF NOT EXISTS digital_api_due ON digital_api_jobs(due,order_id) WHERE due IS NOT NULL`,
  `CREATE TRIGGER IF NOT EXISTS digital_api_queue AFTER UPDATE OF verified ON orders
    WHEN OLD.verified IS NULL AND NEW.verified IS NOT NULL AND NEW.state='paid' AND NEW.origin='local'
      AND EXISTS (SELECT 1 FROM digital_orders WHERE order_id=NEW.id AND kind='api')
    BEGIN
      INSERT INTO digital_api_jobs(order_id,due) VALUES(NEW.id,NEW.verified);
    END`,
  `CREATE TRIGGER IF NOT EXISTS digital_api_finish AFTER UPDATE OF status ON digital_api_jobs
    WHEN NEW.status='delivered'
    BEGIN
      SELECT RAISE(ABORT,'invalid_digital') WHERE OLD.lease IS NULL OR OLD.status<>'retrying';
      UPDATE orders SET state='delivered',updated=NEW.completed,due=NULL,reason=NULL,lock_id=NULL,lock_until=0
        WHERE id=NEW.order_id AND state='paid' AND origin='local' AND verified IS NOT NULL AND qty=1
          AND lock_until<=NEW.completed AND EXISTS (
            SELECT 1 FROM manual_orders m JOIN digital_orders d ON d.order_id=m.order_id
            WHERE m.order_id=NEW.order_id AND m.content IS NOT NULL AND d.kind='api');
      SELECT RAISE(ABORT,'invalid_digital') WHERE changes()<>1;
    END`,
]
