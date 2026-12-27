const changed = (fields) => fields.split(',').map((key) => 'NEW.' + key + ' IS NOT OLD.' + key).join(' OR ')

function record(area, event, table, target, fields, negative, onCreate) {
  const action = fields ? 'UPDATE OF ' + fields : 'INSERT'
  const when = fields ? changed(fields) : onCreate
  const condition = when ? ' WHEN ' + when : ''
  const name = 'record_' + event + (fields ? '_change' : '_create')
  const value = negative ? `CASE WHEN NEW.${fields} IS NULL OR NEW.${fields}=0 THEN '${negative}' ELSE '${event}' END` : `'${event}'`
  return `CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${action} ON ${table}${condition}
    BEGIN
      INSERT INTO shop_changes(created,area,event,target) VALUES(unixepoch()*1000,'${area}',${value},${target || 'NULL'});
    END`
}

export const botChange = record('shop', 'bot_link', 'telegram_bot', null, 'owner_id', 'bot_unlink')

export const changeSchema = [
  `CREATE TABLE IF NOT EXISTS shop_changes (
    id INTEGER PRIMARY KEY, created INTEGER NOT NULL, area TEXT NOT NULL, event TEXT NOT NULL, target TEXT)`,
  'CREATE INDEX IF NOT EXISTS change_filter ON shop_changes(area,id)',
  `CREATE TRIGGER IF NOT EXISTS limit_shop_changes AFTER INSERT ON shop_changes
   WHEN NEW.id>1000 BEGIN DELETE FROM shop_changes WHERE id<=NEW.id-1000; END`,
  record('shop', 'login', 'sessions'),
  record('shop', 'open', 'shop'),
  record('shop', 'settings', 'shop', null, 'name,headline,notice,support'),
  record('shop', 'resume', 'shop', null, 'open', 'pause'),
  record('shop', 'treasury', 'shop', null, 'treasury'),
  record('shop', 'payment', 'shop', null, 'payment_mode'),
  record('shop', 'theme', 'shop_appearance', null, 'theme'),
  record('catalog', 'product', 'products', 'NEW.id'),
  record('catalog', 'publish', 'products', 'NEW.id', 'active', 'unpublish'),
  record('catalog', 'price', 'products', 'NEW.id', 'price'),
  record('catalog', 'wholesale', 'products', 'NEW.id', 'wholesale'),
  record('catalog', 'stock_display', 'product_options', 'NEW.product', null, null, "NEW.stock_display<>'exact'"),
  record('catalog', 'stock_display', 'product_options', 'NEW.product', 'stock_display'),
  record('catalog', 'cost', 'product_costs', 'NEW.product', null, null, 'NEW.unit IS NOT NULL'),
  record('catalog', 'cost', 'product_costs', 'NEW.product', 'unit'),
  record('partners', 'supplier', 'suppliers', 'NEW.id'),
  record('partners', 'dealer', 'dealers', 'NEW.id'),
  record('partners', 'dealer_enable', 'dealers', 'NEW.id', 'active', 'dealer_disable'),
  record('promotion', 'coupon', 'coupons'),
  record('promotion', 'coupon_enable', 'coupons', null, 'active', 'coupon_disable'),
  record('promotion', 'sale', 'product_sales', 'NEW.product'),
  record('promotion', 'sale', 'product_sales', 'NEW.product', 'price,starts,ends,active'),
  record('promotion', 'loyalty', 'loyalty_settings', null, 'active,levels'),
  record('promotion', 'referral', 'referral_sources', 'NEW.id'),
  record('promotion', 'referral', 'referral_sources', 'NEW.id', 'name,bps,active'),
]
