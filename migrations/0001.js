export const scheduleTable = `CREATE TABLE IF NOT EXISTS schedule_run (
  id INTEGER PRIMARY KEY CHECK(id=1), completed INTEGER NOT NULL)`

export const tables = [
  scheduleTable,
  `CREATE TABLE IF NOT EXISTS totals (
    id INTEGER PRIMARY KEY CHECK(id=1), sales INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0,
    unswept INTEGER NOT NULL DEFAULT 0, dust INTEGER NOT NULL DEFAULT 0,
    pending INTEGER NOT NULL DEFAULT 0, review INTEGER NOT NULL DEFAULT 0, tickets INTEGER NOT NULL DEFAULT 0)`,
  `INSERT OR IGNORE INTO totals(id) VALUES(1)`,
  `CREATE TABLE IF NOT EXISTS app_meta (
    id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, key_tag TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY, expires INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires)`,
  `CREATE TABLE IF NOT EXISTS shop (
    id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, headline TEXT NOT NULL,
    notice TEXT NOT NULL, support TEXT NOT NULL, treasury TEXT NOT NULL, open INTEGER NOT NULL,
    payment_mode TEXT NOT NULL CHECK(payment_mode IN ('hosted','direct','delegated')),
    created INTEGER NOT NULL, updated INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('peer','dujiao')),
    origin TEXT NOT NULL, credentials TEXT NOT NULL, tag TEXT NOT NULL UNIQUE,
    currency TEXT NOT NULL, balance TEXT, updated INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS dealers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, tag TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
    balance INTEGER NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 9000000000000000),
    created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL,
    price INTEGER NOT NULL CHECK(price BETWEEN 1000000 AND 1000000000000), active INTEGER NOT NULL,
    wholesale INTEGER CHECK(wholesale BETWEEN 1 AND 1000000000000),
    origin TEXT NOT NULL CHECK(origin IN ('local','dujiao','peer')),
    supplier TEXT REFERENCES suppliers(id), upstream TEXT, sku TEXT, cost TEXT, currency TEXT,
    migration_sku TEXT UNIQUE CHECK(migration_sku IS NULL OR origin='local'),
    stock INTEGER DEFAULT 0 CHECK(stock>=0), held INTEGER NOT NULL DEFAULT 0 CHECK(held>=0),
    stock_deficit INTEGER NOT NULL DEFAULT 0 CHECK(stock_deficit BETWEEN 0 AND held
      AND (stock_deficit=0 OR (origin<>'local' AND stock IS 0))),
    stock_checked INTEGER, stock_issue TEXT CHECK(stock_issue IN ('price_changed','supplier_unavailable','insufficient_balance')),
    stock_due INTEGER, stock_attempts INTEGER NOT NULL DEFAULT 0, stock_version INTEGER NOT NULL DEFAULT 0,
    sold INTEGER NOT NULL DEFAULT 0 CHECK(sold>=0), created INTEGER NOT NULL, updated INTEGER NOT NULL,
    CHECK(origin='local' OR (supplier IS NOT NULL AND upstream IS NOT NULL AND sku IS NOT NULL
      AND cost IS NOT NULL AND currency IS NOT NULL AND wholesale IS NULL)),
    UNIQUE(supplier,upstream,sku))`,
  `CREATE INDEX IF NOT EXISTS product_time ON products(created DESC,id DESC)`,
  `CREATE INDEX IF NOT EXISTS product_visible ON products(active, created DESC,id DESC)`,
  `CREATE INDEX IF NOT EXISTS product_stock_due ON products(active,stock_due,id)
    WHERE active=1 AND origin<>'local' AND stock_due IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS coupons (
    code TEXT PRIMARY KEY, discount INTEGER NOT NULL, cap INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0 AND used<=cap), active INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS codes (
    seq INTEGER PRIMARY KEY, product TEXT NOT NULL REFERENCES products(id),
    fingerprint TEXT UNIQUE NOT NULL, sealed TEXT NOT NULL, owner TEXT,
    state TEXT NOT NULL DEFAULT 'free' CHECK(state IN ('free','held','sent')),
    CHECK((owner IS NULL) = (state='free')))`,
  `CREATE INDEX IF NOT EXISTS code_stock ON codes(product,state,seq)`,
  `CREATE INDEX IF NOT EXISTS code_owner ON codes(owner,product,state,seq) WHERE owner IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, proof TEXT UNIQUE NOT NULL, product TEXT REFERENCES products(id),
    name TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>=1000000),
    price INTEGER NOT NULL, qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 10), discount INTEGER NOT NULL DEFAULT 0,
    coupon TEXT REFERENCES coupons(code), origin TEXT NOT NULL CHECK(origin IN ('local','peer','dujiao','deposit')),
    supplier TEXT REFERENCES suppliers(id), upstream TEXT, sku TEXT, cost TEXT, currency TEXT, generation INTEGER,
    dealer TEXT REFERENCES dealers(id), reference TEXT,
    state TEXT NOT NULL DEFAULT 'creating' CHECK(state IN ('creating','pending','partial','confirming',
      'paid','procuring','delivered','expired','review')),
    payment_mode TEXT NOT NULL CHECK(payment_mode IN ('hosted','direct','delegated')),
    block INTEGER, block_hash TEXT, block_time INTEGER, swept TEXT NOT NULL DEFAULT '0',
    sweep_due INTEGER, sweep_height INTEGER, sweep_attempts INTEGER NOT NULL DEFAULT 0,
    sweep_lock TEXT, sweep_until INTEGER NOT NULL DEFAULT 0, sweep_issue TEXT,
    channel TEXT UNIQUE NOT NULL, treasury TEXT NOT NULL, address TEXT COLLATE NOCASE UNIQUE, collect_id TEXT UNIQUE,
    accepted TEXT, received TEXT NOT NULL DEFAULT '0', tx TEXT, net TEXT, verified INTEGER, remote TEXT,
    dispatch TEXT, dispatched INTEGER, reason TEXT, ticket TEXT, created INTEGER NOT NULL,
    expires INTEGER NOT NULL, ip TEXT, due INTEGER, lock_id TEXT, lock_until INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
    CHECK(amount=price*qty-discount), CHECK(origin='local' OR qty=1),
    CHECK((origin='deposit')=(dealer IS NOT NULL)), UNIQUE(dealer,reference), UNIQUE(supplier,remote))`,
  `CREATE INDEX IF NOT EXISTS order_reservation ON orders(supplier,state) WHERE supplier IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS sweep_due ON orders(sweep_due) WHERE sweep_due IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS sweep_list ON orders(created DESC,id DESC) WHERE sweep_due IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS order_due ON orders(due) WHERE due IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS dealer_credits ON orders(dealer,verified DESC,id DESC) WHERE dealer IS NOT NULL AND verified IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS order_ip ON orders(ip,created) WHERE ip IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS order_time ON orders(created DESC,id DESC)`,
  `CREATE INDEX IF NOT EXISTS order_open_ip ON orders(ip,expires) WHERE ip IS NOT NULL AND state IN ('creating','pending','partial','confirming')`,
  `CREATE INDEX IF NOT EXISTS order_review ON orders(created DESC,id DESC) WHERE state='review'`,
  `CREATE INDEX IF NOT EXISTS order_pending ON orders(created DESC,id DESC) WHERE state IN ('creating','pending','partial','confirming','paid','procuring')`,
  `CREATE INDEX IF NOT EXISTS order_ticket ON orders(created DESC,id DESC) WHERE ticket IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
    role TEXT NOT NULL CHECK(role IN ('buyer','merchant','system')), body TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS message_thread ON messages(order_id,seq)`,
  `CREATE TABLE IF NOT EXISTS wholesale_orders (
    id TEXT PRIMARY KEY, dealer TEXT NOT NULL REFERENCES dealers(id), reference TEXT NOT NULL,
    product TEXT NOT NULL REFERENCES products(id), cost INTEGER NOT NULL CHECK(cost>0), created INTEGER NOT NULL,
    UNIQUE(dealer,reference))`,
  `CREATE INDEX IF NOT EXISTS dealer_debits ON wholesale_orders(dealer,created DESC,id DESC)`,
  `CREATE TABLE IF NOT EXISTS topups (
    id TEXT PRIMARY KEY, supplier TEXT NOT NULL REFERENCES suppliers(id), reference TEXT NOT NULL,
    amount INTEGER NOT NULL, created INTEGER NOT NULL, remote TEXT, address TEXT COLLATE NOCASE, expires INTEGER,
    state TEXT CHECK(state IN ('creating','pending','partial','confirming','review','delivered','expired')),
    received TEXT NOT NULL DEFAULT '0', net TEXT,
    UNIQUE(supplier,reference), UNIQUE(supplier,remote), UNIQUE(supplier,address))`,
]
