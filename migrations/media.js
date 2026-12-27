export const mediaSchema = [
  `CREATE TABLE IF NOT EXISTS shop_media (
    target TEXT PRIMARY KEY NOT NULL, product TEXT REFERENCES products(id),
    version TEXT NOT NULL CHECK(length(version)=32 AND version NOT GLOB '*[^0-9a-f]*'),
    alt TEXT NOT NULL CHECK(length(alt) BETWEEN 1 AND 120),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    width INTEGER NOT NULL, height INTEGER NOT NULL,
    png BLOB NOT NULL CHECK(typeof(png)='blob' AND length(png) BETWEEN 58 AND 65536),
    CHECK((target='logo' AND product IS NULL AND width=height AND width BETWEEN 64 AND 256)
      OR (product IS NOT NULL AND target=product AND target GLOB 'p_*' AND length(target)=34
        AND width*3=height*4 AND width BETWEEN 128 AND 640)))`,
]
