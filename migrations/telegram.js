export const telegramTable = `CREATE TABLE IF NOT EXISTS telegram_bot (
  id INTEGER PRIMARY KEY CHECK(id=1),
  lease TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0,
  origin TEXT, username TEXT, bot_id TEXT, identity_tag TEXT, generation TEXT,
  owner_id TEXT, candidate_id TEXT, pair_tag TEXT, pair_message INTEGER, expires INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_update INTEGER NOT NULL DEFAULT -1, last_at INTEGER NOT NULL DEFAULT 0,
  CHECK(owner_id IS NULL OR (candidate_id IS NULL AND pair_tag IS NULL AND expires=0)),
  CHECK(candidate_id IS NULL OR pair_tag IS NULL))`
