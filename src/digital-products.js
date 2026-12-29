import { id, one, requireThat, same, seal, sql, text, unseal } from './basic.js'
import { apiReady, apiTarget } from './digital-api.js'

const kinds = ['file', 'content', 'api']
const sku = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/
const valid = (value) => requireThat(value, 400, 'invalid_digital')

export function deliveryMode(current, data) {
  const original = current?.digital_kind ?? (current?.prompt != null ? 'manual' : 'auto')
  const kind = data.fulfillment === undefined ? original : data.fulfillment
  requireThat(!current || kind === original)
  const digital = kinds.includes(kind)
  requireThat(digital || kind === 'auto' || kind === 'manual')
  if (!digital) {
    valid(data.fileId === undefined && data.content === undefined && data.apiSku === undefined)
    return { manual: kind === 'manual', kind: null }
  }
  valid(data.capacity === undefined && data.expectedStock === undefined)
  valid(!data.codes?.length && !data.wholesale && (data.maxQuantity == null || data.maxQuantity === 1))
  if (kind !== 'api') valid(!data.prompt && data.fields === undefined && data.apiSku === undefined)
  else valid(data.fileId == null)
  if (kind !== 'content') valid(data.content === undefined)
  return { manual: true, kind }
}

export async function digitalSettings(ctx, pid, kind, data, current) {
  const stmts = []
  const file = data.fileId === undefined ? current?.file_id ?? null : data.fileId
  valid(kind !== 'file' || file != null)
  if (file != null) {
    valid(typeof file === 'string' && /^f_[a-f0-9]{32}$/.test(file))
    requireThat(await one(ctx.db, 'SELECT 1 FROM digital_files WHERE id=? AND ready=1', file), 409, 'file_unavailable')
  }
  let body = current?.digital_body ?? null
  if (kind === 'content') {
    if (data.content !== undefined) {
      requireThat(typeof data.content === 'string' && data.content.trim() && data.content.trim().length <= 20000,
        400, 'invalid_content')
      const content = text(data.content, 20000, 1)
      body = id('txt_')
      const encrypted = await seal(ctx, 'content:' + pid + ':' + body, content)
      stmts.push(sql(ctx.db, 'INSERT INTO digital_texts(id,product,sealed) SELECT ?,?,? WHERE changes()=1',
        body, pid, encrypted))
    }
    requireThat(body, 400, 'invalid_content')
  }
  let target = null
  let key = null
  if (kind === 'api') {
    key = data.apiSku === undefined ? current?.api_sku : data.apiSku
    requireThat(typeof key === 'string' && sku.test(key), 400, 'invalid_api_sku')
    if (current && data.active === false && key === current.api_sku) target = current.api_target
    else {
      requireThat(apiReady(ctx), 409, 'api_not_configured')
      target = await apiTarget(ctx)
    }
  }
  stmts.push(sql(ctx.db, `INSERT INTO digital_products(product,kind,file_id,body,api_sku,api_target)
    SELECT ?,?,?,?,?,? WHERE changes()=1
    ON CONFLICT(product) DO UPDATE SET kind=excluded.kind,file_id=excluded.file_id,
      body=excluded.body,api_sku=excluded.api_sku,api_target=excluded.api_target`,
    pid, kind, file, body, key, target))
  if (current?.digital_body && body !== current.digital_body)
    stmts.push(sql(ctx.db, `DELETE FROM digital_texts WHERE product=? AND id<>?
      AND NOT EXISTS (SELECT 1 FROM digital_orders WHERE body=digital_texts.id)
      AND NOT EXISTS (SELECT 1 FROM digital_products WHERE product=? AND body=digital_texts.id)`, pid, body, pid))
  return stmts
}

export async function readPrivateText(ctx, pid, body) {
  const row = await one(ctx.db, 'SELECT sealed FROM digital_texts WHERE product=? AND id=?', pid, body)
  requireThat(row?.sealed, 503, 'unavailable')
  return unseal(ctx, 'content:' + pid + ':' + body, row.sealed)
}

export async function checkApiProduct(ctx, item) {
  if (item.digital_kind === 'api')
    requireThat(apiReady(ctx) && same(item.api_target, await apiTarget(ctx)), 409, 'api_unavailable')
}
