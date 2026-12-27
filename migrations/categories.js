export const categorySchema = [
  `CREATE TABLE IF NOT EXISTS category_pages (
    slug TEXT PRIMARY KEY, category TEXT UNIQUE NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
    en_title TEXT NOT NULL, en_description TEXT NOT NULL, position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9999),
    published INTEGER NOT NULL CHECK(published IN (0,1)), revision INTEGER NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS limit_category_pages AFTER INSERT ON category_pages
    WHEN (SELECT count(*) FROM category_pages)>50
    BEGIN SELECT RAISE(ABORT,'shop_limit'); END`,
]
