import { api } from './api.js'
import { amount, idPattern, message, money, Problem, retailMinimum } from './values.js'
import {
  badge,
  banner,
  button,
  code,
  copy,
  div,
  el,
  fold,
  form,
  heading,
  hint,
  icon,
  label,
  link,
  panel,
  perform,
  row,
  stack,
  submit,
  titleBar,
} from './ui.js'

const columns = ['sku', 'name', 'category', 'description', 'price', 'code']
const fileLimit = 2 * 1024 * 1024
const maxProducts = 200
const maxRows = 2000
const maxBatch = 25
const headerIssue =
  '表头必须且只能包含 sku、name、category、description、price、code，区分大小写。请先剔除已售库存。'
const sizeIssue = '文件超过 2 MiB，请拆分后重试。'
const invalidChars = /[\p{Cs}\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\ufeff]/u

export class MigrationFault extends Error {
  constructor(line, detail) {
    super((line ? '第 ' + line + ' 行 · ' : '') + detail)
    this.line = line
  }
}

export function* rowsOf(text, separator, width = columns.length, maxLength = 800) {
  let line = 1
  let start = 1
  let fields = []
  let value = ''
  let quoted = false
  let closed = false
  for (let i = 0; i <= text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === undefined) throw new MigrationFault(start, '双引号未闭合。')
      if (char === '"' && text[i + 1] === '"') {
        value += '"'
        i++
      } else if (char === '"') {
        quoted = false
        closed = true
      } else {
        if (char === '\n') line++
        value += char
      }
    } else if (char === separator || char === '\n' || char === undefined) {
      if (char === undefined && !fields.length && !value && !closed) break
      fields.push(value)
      if (fields.length > width || (fields.length === width && char === separator)) {
        throw new MigrationFault(
          start,
          start === 1 && width === columns.length ? headerIssue
            : '多于 ' + width + ' 列。检查分隔符，含分隔符的值须用双引号包裹。',
        )
      }
      value = ''
      closed = false
      if (char !== separator) {
        yield { line: start, fields }
        start = ++line
        fields = []
      }
    } else if (closed || (char === '"' && value)) {
      throw new MigrationFault(line, '双引号位置有误。字段内的双引号需写两次。')
    } else if (char === '"') {
      quoted = true
    } else {
      value += char
    }
    if (value.length > maxLength) throw new MigrationFault(start, '单个字段超过 ' + maxLength + ' 字，请检查内容和双引号。')
  }
}

function normalizedPrice(raw) {
  const [integer, digits = ''] = amount(raw).split('.')
  const fraction = digits.replace(/0+$/, '')
  return fraction ? integer + '.' + fraction : integer
}

function validatedProduct(record, line) {
  if (!/^[A-Za-z0-9._-]{1,48}$/.test(record.sku)) {
    throw new MigrationFault(line, 'sku 须为 1 至 48 位字母、数字、点、短横线或下划线。')
  }
  const name = record.name.trim()
  const category = record.category.trim()
  const description = record.description.trim()
  if (!name || name.length > 80 || record.name.includes('\n'))
    throw new MigrationFault(line, 'name 不能为空，限单行 80 字。')
  if (category.length > 32 || record.category.includes('\n'))
    throw new MigrationFault(line, 'category 限单行 32 字。')
  let price
  try {
    price = normalizedPrice(record.price)
  } catch {
    throw new MigrationFault(line, 'price 须填写 ' + retailMinimum + ' 至 1,000,000 的 USDT 售价，最多 6 位小数，不含币种符号。')
  }
  return { sku: record.sku, name, category, description, price }
}

const sameProduct = (a, b) =>
  a.name === b.name &&
  a.category === b.category &&
  a.description === b.description &&
  a.price === normalizedPrice(b.price)

export function parseMigration(raw, separator) {
  if (new TextEncoder().encode(raw).length > fileLimit) throw new MigrationFault(null, sizeIssue)
  const text = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
  const delimiter = separator ?? (text.split('\n', 1)[0].includes('\t') ? '\t' : ',')
  return groupMigration(rowsOf(text, delimiter))
}

export function groupMigration(rows, excluded = new Set()) {
  const groups = new Map()
  const seen = new Map()
  let headers
  for (const { fields, line } of rows) {
    if (!headers) {
      if (fields.length !== columns.length || !columns.every((value) => fields.includes(value)))
        throw new MigrationFault(line, headerIssue)
      headers = fields
      continue
    }
    if (seen.size >= maxRows) throw new MigrationFault(line, '超过 2,000 条数据，请拆分文件。')
    if (fields.length !== columns.length)
      throw new MigrationFault(line, '每行必须有 6 列。分类和说明可留空，但不能省略分隔符。')
    if (fields.some((value) => typeof value !== 'string' || value.length > 800 || invalidChars.test(value)))
      throw new MigrationFault(line, '含无效字符，请检查文件编码和控制字符。')
    const record = Object.fromEntries(headers.map((name, i) => [name, fields[i]]))
    const product = validatedProduct(record, line)
    const card = record.code
    if (!card || card !== card.trim() || card.includes('\n') || card.length > 500) {
      throw new MigrationFault(line, 'code 须填一条未售卡密，限 500 字，不能换行或带首尾空格。')
    }
    if (
      /^(?:已售(?:出|罄)?|已出售|已卖出|已发货|已使用|已用|已核销|已兑换|已失效|已作废|未售|售罄|sold(?:[ _-]?out)?|used|redeemed|expired|unsold|null|n\/a)$/i.test(
        card,
      )
    ) {
      throw new MigrationFault(line, 'code 疑似状态或空值，请只保留确认未售的卡密。')
    }
    const previous = seen.get(card)
    if (previous) {
      const why = previous.sku === product.sku ? '卡密重复' : '不同 SKU 使用了相同卡密'
      throw new MigrationFault(line, '与第 ' + previous.line + ' 行' + why + '，请核对后移除重复行。')
    }
    seen.set(card, { sku: product.sku, line })
    let group = groups.get(product.sku)
    if (!group) {
      if (groups.size >= maxProducts) throw new MigrationFault(line, '超过 200 个 SKU，请拆分文件。')
      group = { ...product, codes: [], lines: [] }
      groups.set(product.sku, group)
    } else if (!sameProduct(group, product)) {
      throw new MigrationFault(
        line,
        '与第 ' + group.lines[0] + ' 行的 SKU 相同，名称、分类、说明或售价不一致。',
      )
    }
    group.codes.push(card)
    group.lines.push(line)
  }
  if (!headers) throw new MigrationFault(1, headerIssue)
  if (!groups.size) throw new MigrationFault(2, '表格只有表头，请添加商品和未售卡密。')
  for (const group of groups.values()) {
    const fields = [group.sku, group.name, group.category, ...group.description.split('\n')]
    if (fields.some((value) => seen.has(value.trim()) || excluded.has(value.trim()))) {
      throw new MigrationFault(
        group.lines[0],
        '商品编号或资料中出现了与卡密相同的内容。请检查列对应关系，卡密只能填入 code 列。',
      )
    }
  }
  return [...groups.values()]
}

export async function readMigrationFile(file) {
  if (!/\.(csv|tsv)$/i.test(file.name))
    throw new MigrationFault(null, '请选择 UTF-8 编码的 CSV 或 TSV 文件。')
  if (file.size > fileLimit) throw new MigrationFault(null, sizeIssue)
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  } catch {
    throw new MigrationFault(null, '无法读取文件，请另存为 UTF-8 格式。')
  }
  return parseMigration(text, /\.tsv$/i.test(file.name) ? '\t' : ',')
}

export function migrationPreview(groups, products) {
  const known = new Map(
    products.filter((p) => p.source === 'local' && p.migrationSku).map((p) => [p.migrationSku, p]),
  )
  const items = groups.map(({ sku, name, category, description, price, codes, lines }) => {
    const product = known.get(sku)
    return {
      sku,
      name,
      category,
      description,
      price,
      count: codes.length,
      line: lines[0],
      id: product?.id,
      active: !!product?.active,
      conflict: !!product && !sameProduct({ name, category, description, price }, product),
    }
  })
  const total = items.reduce((sum, item) => sum + item.count, 0)
  const created = items.filter((item) => !item.id).length
  const available = Math.max(0, maxProducts - products.length)
  return { items, total, created, available }
}

export function migrationTask(groups, preview, send) {
  const ids = new Set()
  const status = { added: 0, processed: 0, created: 0, uncertain: false }
  let current = 0
  let offset = 0
  let lastId
  let running = false
  const progress = () => ({ ...status, line: groups[current]?.lines[offset], ids: [...ids] })
  async function run(report) {
    if (running) throw new Problem('file_pending')
    if (preview.created > preview.available) throw new Problem('shop_limit')
    if (preview.items.some((item) => item.conflict)) throw new Problem('conflict')
    running = true
    try {
      while (current < groups.length) {
        const { sku, name, category, description, price, codes } = groups[current]
        const batch = codes.slice(offset, offset + maxBatch)
        const result = await send({ sku, name, category, description, price, codes: batch })
        const expected = offset ? lastId : preview.items[current].id
        if (
          result?.ok !== true ||
          typeof result.id !== 'string' ||
          !idPattern.test(result.id) ||
          !Number.isSafeInteger(result.added) ||
          result.added < 0 ||
          result.added > batch.length ||
          typeof result.created !== 'boolean' ||
          (expected && (result.id !== expected || result.created)) ||
          (!offset && ids.has(result.id))
        )
          throw new Problem('uncertain')
        ids.add(result.id)
        lastId = result.id
        status.added += result.added
        status.created += Number(result.created)
        status.processed += batch.length
        offset += batch.length
        if (offset === codes.length) {
          current++
          offset = 0
        }
        report?.(progress())
      }
      return progress()
    } catch (error) {
      if (!(error instanceof Problem) || error.code === 'uncertain' || error.status >= 500)
        status.uncertain = true
      throw error
    } finally {
      running = false
    }
  }
  return { run, progress }
}

function downloadTemplate() {
  const sheet = new Blob(['\ufeff', columns.join(','), '\r\n'], { type: 'text/csv;charset=utf-8' })
  const href = URL.createObjectURL(sheet)
  const anchor = el('a', { download: 'CloudShop-USDT.csv', href, hidden: true })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
}

function guide() {
  const fields = [
    '原商品编号，区分大小写。1–48 位，限英文字母、数字、点、下划线和短横线',
    '商品名，最多 80 字',
    '分类，可空，最多 32 字',
    '商品说明，可空，最多 800 字',
    'USDT 单价，' + retailMinimum + ' 至 1,000,000，最多 6 位小数',
    '每行一条本店独占的未售卡密，最多 500 字。请勿将卡密填入其他列',
  ]
  return panel(
    heading('准备表格', badge('6 列')),
    div(
      'tight',
      hint('第一行使用以下英文列名，每条卡密单独一行。同一 SKU 的其余资料须一致。'),
      div(
        'migration-columns',
        columns.map((column, i) => div('', code(column), hint(fields[i]))),
      ),
    ),
    row(
      button('下载 CSV 模板', 'receipt', downloadTemplate, 'compact'),
      button('复制 TSV 表头', 'copy', () => copy(columns.join('\t')), 'compact'),
    ),
    fold(
      '如何整理旧店导出文件？',
      hint(
        '先停止旧店对应库存的销售。筛选出未售卡密，核对后只复制这 6 列，删除空行。不要直接导入含订单或已售状态的原始表格。',
      ),
      hint('将 SKU 和卡密列设为文本，保留前导零。价格须按 USDT 重新填写，不带币种符号。'),
      hint(
        '另存为 UTF-8。CSV 用逗号分列，TSV 用制表符分列。字段含分隔符或说明换行时，用双引号包裹，内部双引号写两次。',
      ),
    ),
  )
}

function chooseFile(ctx, stage) {
  const notice = el('div', { role: 'alert', tabindex: -1 })
  const file = el('input', {
    class: 'visually-hidden',
    type: 'file',
    accept: '.csv,.tsv',
    'aria-label': '选择迁店表格',
    onchange: () => {
      const selected = file.files[0]
      file.value = ''
      if (selected) load([selected])
    },
  })
  const drop = el(
    'label',
    { class: 'migration-drop' },
    file,
    div('emblem', icon('upload')),
    div('tight', label('选择或拖入一个表格'), hint('UTF-8 · CSV 或 TSV · 最大 2 MiB')),
    el('span', { class: 'button primary' }, '选择文件'),
  )
  function load(files) {
    if (file.disabled) return
    perform(file, async () => {
      notice.replaceChildren()
      try {
        if (files.length !== 1) throw new MigrationFault(null, '请一次选择一个 CSV 或 TSV 文件。')
        const groups = await readMigrationFile(files[0])
        if (!stage.isConnected) return
        stage.replaceChildren(review(ctx, stage, groups))
        stage.focus({ preventScroll: true })
        stage.scrollIntoView({ block: 'nearest' })
      } catch (error) {
        showProblem(notice, error instanceof MigrationFault ? error.message : message(error))
      }
    })
  }
  drop.addEventListener('dragover', (event) => {
    event.preventDefault()
    drop.classList.add('is-over')
  })
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'))
  drop.addEventListener('drop', (event) => {
    event.preventDefault()
    drop.classList.remove('is-over')
    load([...event.dataTransfer.files])
  })
  const free = Math.max(0, maxProducts - ctx.data.products.length)
  const input = panel(
    heading('本地校验', badge('不上传原文件', 'mint')),
    drop,
    notice,
    div(
      'tight',
      hint('每份最多 2,000 条卡密、200 款商品。店内还可新建 ' + free + ' 款。'),
      hint('确认后仅提交商品资料和未售卡密。刷新或离开后可重新选择原表，已入库的卡密会跳过。'),
    ),
    div('safety', icon('shield'), hint('新商品默认下架。已上架的同 SKU 商品补货后可立即销售。')),
  )
  stage.replaceChildren(div('duo align-top migration-setup', input, guide()))
}

function showProblem(region, text) {
  region.replaceChildren(banner(text, 'bad'))
  region.focus({ preventScroll: true })
  region.scrollIntoView({ block: 'nearest' })
}

function itemView(item) {
  const state = item.conflict
    ? badge('资料冲突', 'amber')
    : !item.id
      ? badge('新建 · 下架', 'mint')
      : item.active
        ? badge('补货 · 在售', 'amber')
        : badge('补货 · 下架')
  return div(
    'migration-item record',
    div(
      'tight',
      row(label(item.name), state),
      hint(code(item.sku)),
      item.category && hint(item.category),
      item.description && fold('商品说明', hint(item.description)),
    ),
    div('tight', label(money(item.price)), hint('第 ' + item.line + ' 行起')),
    label(item.count + ' 条'),
  )
}

function review(ctx, stage, groups, returnTo) {
  const preview = migrationPreview(groups, ctx.data.products)
  const { items, created, total, available } = preview
  const mismatch = items.find((item) => item.conflict)
  const replace = button(
    '重选文件',
    'refresh',
    () => {
      if (returnTo) return ctx.sync(returnTo)
      if (started) return ctx.sync('products/migration')
      chooseFile(ctx, stage)
      stage.querySelector('input[type=file]').focus()
    },
    'compact',
  )
  const table = panel(
    heading('迁店预览', replace),
    div(
      'migration-summary',
      div('tight', hint('商品'), label(items.length + ' 款')),
      div('tight', hint('新建'), label(created + ' 款')),
      div('tight', hint('补货'), label(items.length - created + ' 款')),
      div('tight', hint('待核对库存'), label(total + ' 条')),
    ),
    el(
      'div',
      { class: 'records migration-items', tabindex: 0, role: 'region', 'aria-label': '待迁入商品' },
      items.map(itemView),
    ),
  )
  let started = false
  if (mismatch || created > available) {
    const detail = mismatch
      ? '第 ' + mismatch.line + ' 行的 SKU 与本店已有商品资料不符，请核对名称、分类、说明和售价。'
      : '需新建 ' + created + ' 款，店内仅余 ' + available + ' 个名额。请减少新品数量。'
    table.querySelector('.migration-summary').after(banner(detail + ' 当前文件尚未提交。', 'bad'))
    return table
  }

  const progress = el('progress', { max: total, value: 0, hidden: true, 'aria-label': '迁店进度' })
  const status = el('small', { role: 'status' })
  const consent = el('input', { type: 'checkbox', name: 'confirmed', required: true })
  const confirm = submit('确认迁入', 'upload')
  const task = migrationTask(groups, preview, (payload) => {
    if (!stage.isConnected) throw new Problem('uncertain')
    return api('/migration', payload)
  })
  function report({ processed, added }) {
    progress.hidden = false
    progress.value = processed
    status.textContent =
      '已确认 ' +
      processed +
      ' / ' +
      total +
      ' 条 · 新增 ' +
      added +
      ' 条 · 跳过重复 ' +
      (processed - added) +
      ' 条'
  }
  const editor = form(
    'migration',
    async (target) => {
      if (!consent.checked) throw new Problem('required')
      started = true
      ctx.invalidate()
      report(task.progress())
      try {
        const result = await task.run(report)
        if (target.isConnected) await ctx.sync('products', '', { migration: result })
      } catch (error) {
        if (!target.isConnected) return
        const { line } = task.progress()
        const detail =
          error.code === 'conflict'
            ? '店内同 SKU 商品资料已变动，请核对本店资料，修正表格后重选。'
            : error.code === 'uncertain'
              ? '未收到完整回执，可重试本批。'
              : message(error)
        showProblem(
          target.querySelector('[role=alert]'),
          '迁入暂停 · 当前批次首行 ' + line + '。' + detail + ' 已保存的库存不会回退。',
        )
        confirm.replaceChildren(icon('refresh'), '重试未完成批次')
      }
    },
    table,
    panel(
      items.some((item) => item.active) && banner('含已上架的商品，补入的卡密可立即销售。'),
      div(
        'tight',
        label('按 USDT 零售价迁入'),
        hint(
          '不换算原币种。新商品默认下架，已有商品保留原状态。分批提交，每批最多 25 条，重复库存自动跳过。',
        ),
      ),
      el(
        'label',
        { class: 'choice migration-check' },
        consent,
        '我已确认卡密未售且仅供本店使用，售价已按 USDT 重新填写。',
      ),
      div('progress-area', progress, status),
      row(confirm, link('返回商品库存', '#products', null, 'button quiet')),
    ),
  )
  return editor
}

export function migrationPage(ctx, action) {
  const stage = el('div', { id: 'migration-stage', tabindex: -1 })
  if (action === 'dujiao') return import('./dujiao-import.js').then(({ dujiaoImport }) => {
    stage.append(dujiaoImport(ctx, (groups) => {
      if (!stage.isConnected) return
      stage.replaceChildren(stack(
        titleBar('从 Dujiao-Next 迁店', '只提交复核后的商品资料和可用卡密。'),
        review(ctx, stage, groups, 'products/migration/dujiao'),
      ))
      stage.focus({ preventScroll: true })
      stage.scrollIntoView({ block: 'start' })
    }))
    return stage
  })
  chooseFile(ctx, stage)
  return stack(
    titleBar(
      '从表格迁店',
      '将多款自有商品和未售卡密一起迁入。先预览，再确认。',
      link('导入 Dujiao-Next CSV', '#products/migration/dujiao', 'upload', 'button compact'),
      link('商品库存', '#products', 'back', 'button compact'),
    ),
    stage,
  )
}
