export const alertTable = `CREATE TABLE IF NOT EXISTS telegram_alerts (
  id INTEGER PRIMARY KEY CHECK(id=1),
  binding TEXT NOT NULL, revision TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL CHECK(stock IN (0,1)), threshold INTEGER NOT NULL CHECK(threshold BETWEEN 0 AND 999),
  paid INTEGER NOT NULL CHECK(paid IN (0,1)), delivered INTEGER NOT NULL CHECK(delivered IN (0,1)),
  tickets INTEGER NOT NULL CHECK(tickets IN (0,1)), seen TEXT NOT NULL,
  last_sent INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0)`

export const awaiting = `verified IS NOT NULL AND origin<>'deposit' AND state IN ('paid','procuring','review')`
export const alertPaidIndex = `CREATE INDEX IF NOT EXISTS alert_paid ON orders(verified) WHERE ${awaiting}`
