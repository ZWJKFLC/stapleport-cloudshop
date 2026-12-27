import { groupMigration, MigrationFault, rowsOf } from './migration.js'

const fields = ['id', 'secret', 'status', 'product_id', 'sku_id', 'order_id', 'batch_id', 'created_at']
const positiveId = /^[1-9]\d{0,19}$/
const headerIssue = '请使用 Dujiao-Next 卡密管理的原始八列 CSV。缺少状态或订单列的旧表，请人工复核后另走六列表格。'
const limit = 2 * 1024 * 1024

function convert(entries, products, excluded) {
  if (!Array.isArray(entries) || entries.length !== products.size || !entries.length)
    throw new MigrationFault(null, '请核对待迁入的商品清单。')
  const rows = [{ line: 1, fields: ['sku', 'name', 'category', 'description', 'price', 'code'] }]
  const seen = new Set()
  let i = 0
  for (const { codes } of products.values()) {
    const { sku, name, price, category = '', description = '' } = entries[i++] ?? {}
    if (seen.has(sku)) throw new MigrationFault(codes[0].line, '每个规格须使用不同的本店 SKU。')
    seen.add(sku)
    for (const { line, code } of codes) rows.push({ line, fields: [sku, name, category, description, price, code] })
  }
  return groupMigration(rows, excluded)
}

export function parseDujiao(raw) {
  if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > limit)
    throw new MigrationFault(null, '文件超过 2 MiB，请拆分后重试。')
  const text = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
  const products = new Map()
  const seen = new Map()
  const ids = new Set()
  const excluded = new Set()
  const counts = { total: 0, available: 0, reserved: 0, used: 0, linked: 0, unknown: 0 }
  let headers
  for (const { fields: cells, line } of rowsOf(text, ',', fields.length)) {
    if (!headers) {
      if (cells.length !== fields.length || !fields.every((key) => cells.includes(key)))
        throw new MigrationFault(line, headerIssue)
      headers = cells
      continue
    }
    if (++counts.total > 2000) throw new MigrationFault(line, '超过 2,000 条数据，请拆分文件。')
    if (cells.length !== fields.length) throw new MigrationFault(line, '列数与八列表头不一致。')
    const row = Object.fromEntries(headers.map((key, i) => [key, cells[i]]))
    const { id, secret: code, product_id: productId, sku_id: skuId, status } = row
    if (!positiveId.test(id) || ids.has(id)) throw new MigrationFault(line, '卡密编号缺失、重复或格式异常。')
    ids.add(id)
    const key = code.trim()
    if (!key) throw new MigrationFault(line, '卡密为空，请核对原文件。')
    if (seen.has(key)) throw new MigrationFault(line,
      '与第 ' + seen.get(key) + ' 行卡密重复。请先核实所有状态，防止再次销售。')
    seen.set(key, line)
    if (status !== 'available' || row.order_id !== '') {
      const reason = status === 'available' ? 'linked' : status === 'reserved' || status === 'used' ? status : 'unknown'
      counts[reason]++
      excluded.add(key)
      continue
    }
    if (!positiveId.test(productId) || (skuId !== '0' && !positiveId.test(skuId)))
      throw new MigrationFault(line, '商品或规格编号格式异常。')
    if (code !== key || code.length > 500 || /[\p{Cs}\p{Cc}\u2028-\u202e\u2066-\u2069\ufeff]/u.test(code))
      throw new MigrationFault(line, '可用卡密须为单行、最多 500 字，不能含控制字符或首尾空格。')
    const sku = 'dj-' + productId + '-' + skuId
    if (!products.has(sku)) {
      if (products.size >= 200) throw new MigrationFault(line, '超过 200 个可用 SKU，请拆分文件。')
      products.set(sku, { productId, skuId, sku, codes: [] })
    }
    products.get(sku).codes.push({ line, code })
    counts.available++
  }
  if (!headers) throw new MigrationFault(1, headerIssue)
  if (!counts.total) throw new MigrationFault(2, '表格只有表头，请重新导出。')
  return {
    counts,
    groups: [...products.values()].map(({ codes, ...summary }) => ({ ...summary, count: codes.length })),
    toMigration: (entries) => convert(entries, products, excluded),
  }
}

export async function readDujiaoFile(file) {
  if (!file || !/\.csv$/i.test(file.name)) throw new MigrationFault(null, '请选择 UTF-8 编码的 CSV 文件。')
  if (file.size > limit) throw new MigrationFault(null, '文件超过 2 MiB，请拆分后重试。')
  let raw
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  } catch {
    throw new MigrationFault(null, '无法读取文件，请确认原文件使用 UTF-8 编码。')
  }
  return parseDujiao(raw)
}
