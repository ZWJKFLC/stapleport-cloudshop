import { all, flag, integer, one, requireThat, run } from './basic.js'
import { legacyPath } from '../public/admin/legacy-path.js'

const productPattern = /^p_[a-f0-9]{32}$/

function rule(data) {
  requireThat(data && typeof data === 'object' && !Array.isArray(data))
  const path = legacyPath(data.path)
  const product = data.productId
  requireThat(path && typeof product === 'string' && productPattern.test(product))
  return [path, product, flag(data.enabled), integer(data.version, 0, Number.MAX_SAFE_INTEGER - 1)]
}

export async function bulkRedirects(ctx, data) {
  requireThat(Object.keys(data).length === 1 && Array.isArray(data.rules))
  requireThat(data.rules.length > 0 && data.rules.length <= 400)
  const plan = data.rules.map((item) => {
    const row = rule(item)
    requireThat(Object.keys(item).length === 4)
    return row
  })
  requireThat(new Set(plan.map(([path]) => path)).size === plan.length)
  const changed = await all(ctx.db, `WITH edits AS MATERIALIZED (
    SELECT json_extract(j.value,'$[0]') AS source,p.id AS target,
      json_extract(j.value,'$[2]') AS live,json_extract(j.value,'$[3]')+1 AS next_version
    FROM json_each(?) j CROSS JOIN products p
    LEFT JOIN product_redirects r ON r.path=json_extract(j.value,'$[0]')
    WHERE p.id=json_extract(j.value,'$[1]') AND (json_extract(j.value,'$[2]')=0 OR p.active=1)
      AND coalesce(r.version,0)=json_extract(j.value,'$[3]')
  )
  INSERT INTO product_redirects(path,product,enabled,version)
    SELECT source,target,live,next_version FROM edits WHERE (SELECT count(*) FROM edits)=?
    ON CONFLICT(path) DO UPDATE SET product=excluded.product,enabled=excluded.enabled,version=excluded.version
    RETURNING version`, JSON.stringify(plan), plan.length)
  requireThat(changed.length === plan.length, 409, 'conflict')
  return { ok: true, updated: changed.length }
}

export async function redirects(ctx, data) {
  if (!data) {
    const rows = await all(ctx.db, 'SELECT path,product,enabled,version FROM product_redirects ORDER BY rowid DESC LIMIT 400')
    return { rules: rows.map(({ path, product, enabled, version }) => ({
      path, productId: product, enabled: !!enabled, version,
    })) }
  }
  const [path, product, enabled, version] = rule(data)
  const result = version === 0
    ? await run(ctx.db, `INSERT INTO product_redirects(path,product,enabled,version)
        SELECT ?,id,?,1 FROM products WHERE id=? AND (?=0 OR active=1)`, path, enabled, product, enabled)
    : await run(ctx.db, `UPDATE product_redirects SET product=?,enabled=?,version=version+1
        WHERE path=? AND version=? AND EXISTS(SELECT 1 FROM products WHERE id=? AND (?=0 OR active=1))`,
        product, enabled, path, version, product, enabled)
  requireThat(result.meta.changes === 1, 409, 'conflict')
  return { ok: true, version: version + 1 }
}

export async function redirectTarget(ctx, path) {
  if (ctx.demo || !ctx.db) return null
  const source = legacyPath(path)
  if (!source) return null
  let row
  try {
    row = await one(ctx.db, `SELECT p.id FROM product_redirects r JOIN products p ON p.id=r.product
      WHERE r.path=? AND r.enabled=1 AND p.active=1`, source)
  } catch (error) {
    if (/no such table: (?:main\.)?(?:product_redirects|products)\b/.test(error?.message)) return null
    throw error
  }
  return row && productPattern.test(row.id) ? '/p/' + row.id : null
}
