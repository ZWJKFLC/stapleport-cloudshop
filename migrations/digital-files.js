export const digitalFileSchema = [
  `CREATE TABLE IF NOT EXISTS digital_files (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 180),
    size INTEGER NOT NULL CHECK(typeof(size)='integer' AND size BETWEEN 1 AND 67108864),
    part_size INTEGER NOT NULL CHECK(typeof(part_size)='integer' AND part_size BETWEEN 65536 AND 524288),
    ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1)),
    created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS digital_parts (
    file_id TEXT NOT NULL REFERENCES digital_files(id) ON DELETE CASCADE,
    part INTEGER NOT NULL CHECK(typeof(part)='integer' AND part BETWEEN 0 AND 1023),
    bytes INTEGER NOT NULL CHECK(typeof(bytes)='integer' AND bytes BETWEEN 1 AND 524288),
    iv BLOB NOT NULL CHECK(typeof(iv)='blob' AND length(iv)=12),
    sealed BLOB NOT NULL CHECK((typeof(sealed)='blob' AND length(sealed)=bytes+16)
      OR (typeof(sealed)='text' AND length(sealed)=4*((bytes+18)/3))),
    PRIMARY KEY(file_id,part))`,
]
