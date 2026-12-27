import { legacyPath } from './legacy-path.js'
import { MigrationFault, rowsOf } from './migration.js'

export const maximum = 400
export const nameOf = (product) => [product.name, product.variant].filter(Boolean).join(' · ')
const columns = ['path', 'product_id', 'enabled', 'version', 'product_name']
const fileLimit = 1024 * 1024
const sizeIssue = '文件超过 1 MiB，请拆分后重试。'
const headerIssue = '请使用本店下载的旧链接 CSV，保留五列表头和英文逗号。'

function nameCell(product) {
  const text = nameOf(product).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
  const prefix = /^\s*[=+@\-−]/u.test(text.normalize('NFKC')) ? "'" : ''
  return '"' + prefix + text.replaceAll('"', '""') + '"'
}

export function redirectCsv(products, rules) {
  const entries = rules ?? Array.from(products.values(), (product) => ({
    path: '', productId: product.id, enabled: product.active, version: 0,
  }))
  const lines = entries.map(({ path, productId, enabled, version }) =>
    [path, productId, enabled ? 1 : 0, version, nameCell(products.get(productId))].join(','))
  return '\ufeff' + [columns.join(','), ...lines].join('\r\n') + '\r\n'
}

function inspect(row, line, products, saved) {
  const path = legacyPath(row.path)
  const previous = saved.get(path)
  const conflict = (issue) => ({ line, path, previous, kind: 'conflict', issue })
  if (!path) return conflict('旧路径无效。请按 /buy/123 或 /products/商品名 填写，不含域名、参数或片段。')
  const product = products.get(row.product_id)
  if (!product) return conflict('找不到对应商品，请从本店模板复制 product_id。')
  if (!/^[01]$/.test(row.enabled)) return conflict('enabled 只能填 1 或 0。')
  const version = Number(row.version)
  if (!/^(0|[1-9]\d{0,15})$/.test(row.version) || !Number.isSafeInteger(version) || version >= Number.MAX_SAFE_INTEGER)
    return conflict('version 须为非负整数。新增填 0，修改请保留导出时的版本。')
  const rule = { path, productId: product.id, enabled: row.enabled === '1', version }
  if (previous?.productId === product.id && previous.enabled === rule.enabled && version <= previous.version)
    return { line, path, previous, kind: 'same', rule }
  if (previous && version !== previous.version)
    return conflict('旧路径已存在或规则已更新。要修改请重新导出规则，保留最新 version。')
  if (!previous && version !== 0) return conflict('旧路径未保存。新增请将 version 填为 0。')
  if (rule.enabled && !product.active) return conflict('目标商品未上架，须将 enabled 填为 0。')
  return { line, path, previous, kind: previous ? 'edit' : 'add', rule }
}

export function parseRedirects(raw, products, rules) {
  if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > fileLimit)
    throw new MigrationFault(null, sizeIssue)
  const text = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
  const saved = new Map(rules.map((rule) => [rule.path, rule]))
  const seen = new Map()
  const items = []
  const counts = { add: 0, edit: 0, same: 0, conflict: 0, skipped: 0 }
  let headers
  for (const { fields, line } of rowsOf(text, ',', columns.length, 1200)) {
    if (!headers) {
      if (fields.length !== columns.length || !columns.every((key) => fields.includes(key)))
        throw new MigrationFault(line, headerIssue)
      headers = fields
      continue
    }
    if (fields.length === 1 && !fields[0]) continue
    if (fields.length !== columns.length) throw new MigrationFault(line, '列数与五列表头不一致。')
    const row = Object.fromEntries(headers.map((key, i) => [key, fields[i]]))
    if (!row.path) {
      counts.skipped++
      continue
    }
    if (items.length >= maximum) throw new MigrationFault(line, '一次最多导入 400 条旧路径，请拆分文件。')
    const item = inspect(row, line, products, saved)
    if (item.path && seen.has(item.path)) {
      const first = seen.get(item.path)
      item.kind = first.kind = 'conflict'
      first.issue ||= '与第 ' + line + ' 行路径重复。'
      item.issue = '与第 ' + first.line + ' 行路径重复。'
    } else if (item.path) seen.set(item.path, item)
    items.push(item)
  }
  if (!headers) throw new MigrationFault(1, headerIssue)
  if (!items.length && !counts.skipped) throw new MigrationFault(2, '表格只有表头，请填写旧路径。')
  const changes = []
  for (const item of items) {
    if (item.kind === 'add' && rules.length + counts.add >= maximum) {
      item.kind = 'conflict'
      item.issue = '将超过本店 400 条上限，停用规则仍占用名额。'
    }
    counts[item.kind]++
    if (item.kind === 'add' || item.kind === 'edit') changes.push(item.rule)
  }
  return { items, counts, changes: counts.conflict ? [] : changes }
}

export async function readRedirectsFile(file, products, rules) {
  if (!file || !/\.csv$/i.test(file.name)) throw new MigrationFault(null, '请选择 UTF-8 编码的 CSV 文件。')
  if (file.size > fileLimit) throw new MigrationFault(null, sizeIssue)
  let raw
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  } catch {
    throw new MigrationFault(null, '无法读取文件，请确认原文件使用 UTF-8 编码。')
  }
  return parseRedirects(raw, products, rules)
}
