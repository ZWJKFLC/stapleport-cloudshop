export const teamSchema = [
  `CREATE TABLE IF NOT EXISTS team_members (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('support','inventory')),
    created INTEGER NOT NULL, revoked INTEGER, key_hash TEXT UNIQUE, session_hash TEXT UNIQUE, expires INTEGER,
    CHECK((key_hash IS NULL)=(revoked IS NOT NULL)),
    CHECK((session_hash IS NULL)=(expires IS NULL)),
    CHECK(revoked IS NULL OR session_hash IS NULL))`,
  `CREATE INDEX IF NOT EXISTS team_active ON team_members(created,id) WHERE revoked IS NULL`,
  `CREATE TABLE IF NOT EXISTS team_log (
    id INTEGER PRIMARY KEY, member_id TEXT NOT NULL REFERENCES team_members(id),
    action TEXT NOT NULL CHECK(action IN ('create','revoke','login','logout','reply','close')),
    order_id TEXT REFERENCES orders(id), created INTEGER NOT NULL,
    CHECK((order_id IS NOT NULL)=(action IN ('reply','close'))))`,
  `CREATE INDEX IF NOT EXISTS team_activity ON team_log(action,created,member_id)
    WHERE action IN ('create','login')`,
  `CREATE TRIGGER IF NOT EXISTS team_quota BEFORE INSERT ON team_log WHEN NEW.action IN ('create','login')
    BEGIN
      SELECT RAISE(ABORT,'quota') WHERE (SELECT COUNT(*) FROM team_log
        WHERE action IN ('create','login') AND action=NEW.action
        AND created>NEW.created-CASE WHEN NEW.action='create' THEN 86400000 ELSE 3600000 END
        AND (NEW.action='create' OR member_id=NEW.member_id))>=24;
    END`,
]
