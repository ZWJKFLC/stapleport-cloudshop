import { changeSchema } from './changes.js'
import { categorySchema } from './categories.js'
import { costSchema } from './costs.js'
import { englishSchema } from './english.js'
import { upstreamSchema } from './upstream.js'
import { saleSchema } from './sale.js'
import { referralSchema } from './referrals.js'
import { loyaltySchema } from './loyalty.js'
import { teamSchema } from './team.js'
import { tables } from './0001.js'
import { basketSchema } from './basket.js'
import { guards } from './guards.js'
import { inventorySchema } from './inventory.js'
import { retailSchema } from './retail.js'
import { promotionSchema } from './promotions.js'
import { articleSchema } from './articles.js'
import { mediaSchema } from './media.js'
import { digitalSchema } from './digital.js'

export const schemaVersion = 2
const replaced = ['guard_order', 'reserve_local', 'release_order', 'guard_delivery', 'limit_coupons', 'wholesale_stock']
const appearanceSchema = [
  `CREATE TABLE IF NOT EXISTS shop_appearance (
    id INTEGER PRIMARY KEY CHECK(id=1), theme TEXT NOT NULL CHECK(theme IN ('night','paper','plum')),
    version INTEGER NOT NULL)`,
  `INSERT OR IGNORE INTO shop_appearance(id,theme,version) VALUES(1,'night',0)`,
]
const redirectSchema = [
  `CREATE TABLE IF NOT EXISTS product_redirects (
    path TEXT PRIMARY KEY, product TEXT NOT NULL REFERENCES products(id),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), version INTEGER NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS limit_product_redirects AFTER INSERT ON product_redirects
   WHEN (SELECT count(*) FROM product_redirects)>400
   BEGIN SELECT RAISE(ABORT,'shop_limit'); END`,
]
const extensions = [
  ...appearanceSchema, ...retailSchema, ...englishSchema, ...loyaltySchema, ...promotionSchema, ...saleSchema, ...basketSchema, ...costSchema,
  ...upstreamSchema, ...inventorySchema, ...articleSchema, ...categorySchema, ...mediaSchema, ...teamSchema, ...referralSchema, ...redirectSchema, ...changeSchema,
  ...digitalSchema,
]
export const createSchema = [...tables, ...extensions, ...guards]
export const fromVersionOne = [
  ...extensions,
  ...replaced.map((name) => 'DROP TRIGGER IF EXISTS ' + name),
  ...guards,
]
