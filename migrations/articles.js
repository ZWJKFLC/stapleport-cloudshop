export const articleSchema = [
  `CREATE TABLE IF NOT EXISTS shop_articles (
    slug TEXT PRIMARY KEY NOT NULL CHECK(length(slug) BETWEEN 1 AND 64),
    kind TEXT NOT NULL CHECK(kind IN ('notice','guide','faq')),
    title TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL,
    product TEXT REFERENCES products(id),
    published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)),
    published_at INTEGER, updated INTEGER NOT NULL,
    CHECK(published=0 OR published_at IS NOT NULL))`,
  `CREATE INDEX IF NOT EXISTS shop_articles_public ON shop_articles(published,updated DESC,slug)`,
  `CREATE TABLE IF NOT EXISTS article_english (
    slug TEXT PRIMARY KEY NOT NULL REFERENCES shop_articles(slug),
    title TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    stale INTEGER NOT NULL DEFAULT 0 CHECK(stale IN (0,1)),
    published_at INTEGER, updated INTEGER NOT NULL CHECK(updated>0),
    CHECK(enabled=0 OR published_at IS NOT NULL))`,
  `CREATE INDEX IF NOT EXISTS article_english_public ON article_english(enabled,stale,updated DESC,slug)`,
  `CREATE TRIGGER IF NOT EXISTS review_article_english
    AFTER UPDATE OF kind,title,summary,body,product,published ON shop_articles
    WHEN NEW.kind IS NOT OLD.kind OR NEW.title IS NOT OLD.title OR NEW.summary IS NOT OLD.summary
      OR NEW.body IS NOT OLD.body OR NEW.product IS NOT OLD.product OR (OLD.published=1 AND NEW.published=0)
    BEGIN
      UPDATE article_english SET stale=1,updated=max(updated+1,NEW.updated) WHERE slug=NEW.slug;
    END`,
]
