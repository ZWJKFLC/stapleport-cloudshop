const retire = (id) => `BEGIN
  UPDATE product_english SET stale=1,revision=revision+1 WHERE product=${id} AND stale=0;
END`

export const digitalEnglishSchema = [
  `CREATE TRIGGER IF NOT EXISTS review_english_requirements AFTER UPDATE OF prompt,fields ON manual_products
    WHEN NEW.prompt IS NOT OLD.prompt OR NEW.fields IS NOT OLD.fields
    ${retire('NEW.product')}`,
]

export const englishSchema = [
  `CREATE TABLE IF NOT EXISTS product_english (
    product TEXT PRIMARY KEY REFERENCES products(id),
    revision INTEGER NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    stale INTEGER NOT NULL DEFAULT 0 CHECK(stale IN (0,1)), body TEXT NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS review_english_text AFTER UPDATE OF name,category,description ON products
    WHEN NEW.name IS NOT OLD.name OR NEW.category IS NOT OLD.category OR NEW.description IS NOT OLD.description
    ${retire('NEW.id')}`,
  `CREATE TRIGGER IF NOT EXISTS review_english_variant AFTER UPDATE OF variant,group_name ON product_options
    WHEN NEW.variant IS NOT OLD.variant OR NEW.group_name IS NOT OLD.group_name
    ${retire('NEW.product')}`,
  `CREATE TRIGGER IF NOT EXISTS review_english_group AFTER INSERT ON product_options
    WHEN NEW.variant IS NOT NULL ${retire('NEW.product')}`,
]
