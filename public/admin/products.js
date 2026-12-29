import { api } from './api.js'
import { apiBlocked, digitalLabels, isDigital, requiresApi } from './digital.js'
import { filesPage } from './digital-files.js'
import { money, Problem, timestamp, validId } from './values.js'
import {
  act,
  badge,
  banner,
  button,
  checked,
  code,
  control,
  copy,
  decision,
  div,
  el,
  empty,
  field,
  form,
  heading,
  hint,
  icon,
  label,
  link,
  panel,
  read,
  row,
  stack,
  submit,
  titleBar,
} from './ui.js'
import { stockInput, stockOf, progressArea, saveWithStock, receiptPanel } from './stock.js'
import {
  hasInventory, inventoryLink, isManual, loadProductForEdit, productEditor, stockDisplays,
} from './product-editor.js'
import { saleSummary } from './sale.js'

const sourceNames = new Map([
  ['local', '自有库存'],
  ['peer', 'CloudShop'],
  ['dujiao', '独角'],
  ['deposit', '分销预存'],
])
export const sourceLabel = (source) => sourceNames.get(source) ?? '上游供货'
export const productSource = (item) =>
  isDigital(item) ? digitalLabels.get(item.fulfillment) : isManual(item) ? '人工交付' : sourceLabel(item.source)
export const stockLabel = (stock, source = 'local') =>
  stock === null ? (source === 'local' ? '不限量' : '数量未知') : stock + ' 件'

export function inventoryLabel(item) {
  if (isManual(item)) return item.stock === null ? '不限接单量' : '可接 ' + item.stock + ' 单'
  if (apiBlocked(item)) return '暂不可购'
  if (isDigital(item)) return '不限量'
  const prefix = item.stockIssue ? '库存记录' : '可售'
  return prefix + (item.stock === null ? ' · ' : ' ') + stockLabel(item.stock, item.source)
}

export const categoryLabel = (value) => value ? '「' + value + '」' : '未分类'
const statuses = [['all', '全部状态'], ['inactive', '已下架'], ['active', '已上架']]
const stockStatuses = [
  ['all', '全部库存'],
  ['available', '有货'],
  ['low', '余量不多'],
  ['medium', '库存适中'],
  ['high', '库存充足'],
  ['empty', '已售罄'],
  ['issues', '上游异常'],
]

function matchesStock(p, status) {
  if (status === 'all') return true
  if (apiBlocked(p)) return status === 'empty'
  if (p.stockIssue) return status === 'issues'
  if (status === 'available') return p.stock === null || p.stock > 0
  if (status === 'empty') return p.stock === 0
  if (!(p.stock > 0)) return false
  return status === (p.stock <= 5 ? 'low' : p.stock <= 20 ? 'medium' : 'high')
}

export function filterProducts(products, {
  source = 'all', status = 'all', stockStatus = 'all', category, query = '', supplierId, migrated,
}) {
  const term = query.trim().toLowerCase()
  return products.filter((p) => {
    if (status !== 'all' && p.active !== (status === 'active')) return false
    if (category !== undefined && (p.category || '') !== category) return false
    if (!matchesStock(p, stockStatus)) return false
    if (term && ![p.name, p.category, p.group, p.variant, p.migrationSku, p.apiSku, p.fileId, p.id].some((v) =>
      v?.toLowerCase().includes(term),
    )) return false
    if (digitalLabels.has(source)) return isDigital(p) && p.fulfillment === source
    switch (source) {
      case 'all': return true
      case 'migrated': return migrated ? migrated.has(p.id) : !!p.migrationSku
      case 'manual': return isManual(p)
      case 'automatic': return hasInventory(p)
      case 'supply': return p.source !== 'local'
      case 'supplier': return p.source !== 'local' && p.supplierId === supplierId
      default: return p.source === source
    }
  })
}

export function productFilters(ctx, onchange, { supplier, migrated } = {}) {
  const { products } = ctx.data
  const sources = [
    ['all', '全部货源'],
    ['migrated', migrated ? '本次迁入' : '迁店商品'],
    ['local', '全部自有商品'],
    ['automatic', '自有自动发卡'],
    ['manual', '人工交付'],
    ...digitalLabels,
    ['supply', '全部上游商品'],
    ['peer', 'CloudShop 供货'],
    ['dujiao', '独角供货'],
  ]
  if (supplier) sources.push(['supplier', '当前供应商'])
  const categories = [...new Set(products.map((p) => p.category || ''))].sort()
  const choices = categories.map((value, i) => [String(i), categoryLabel(value)])
  const previous = ctx.receipt?.stockRefresh ? ctx.receipt : null
  const initial = (key, options, fallback = 'all') => {
    const value = previous?.[key] ?? ctx.params?.get(key)
    return options.some(([id]) => id === value) ? value : fallback
  }
  const source = initial('source', sources, migrated ? 'migrated' : supplier ? 'supplier' : 'all')
  const selected = categories.indexOf(previous?.category)
  const view = div(
    'product-filters',
    field('关键词', 'query', {
      type: 'search', 'aria-label': '搜索商品', maxlength: 128, placeholder: '名称、规格、分类、ID、SKU',
      title: '支持搜索名称、规格、分类、商品或文件 ID、迁店或 API 商品编码',
      value: previous?.query ?? '', oninput: onchange,
    }),
    field('货源', 'source', { choices: sources, value: source, onchange }),
    field('上架状态', 'status', { choices: statuses, value: initial('status', statuses), onchange }),
    field('当前分类', 'categoryFilter', {
      choices: [['', '全部分类'], ...choices], value: selected < 0 ? '' : String(selected), onchange,
    }),
    field('库存状态', 'stockStatus', {
      choices: stockStatuses, value: initial('stockStatus', stockStatuses), onchange,
    }),
  )
  const value = (name) => view.querySelector('[name=' + name + ']').value
  const filters = () => ({
    source: value('source'), status: value('status'), stockStatus: value('stockStatus'),
    category: categories[value('categoryFilter')], query: value('query'),
  })
  const results = () => filterProducts(products, { ...filters(), supplierId: supplier?.id, migrated })
  return { view, filters, results }
}

const stockIssues = new Map([
  ['price_changed', ['报价已变', '请在供货目录重新导入，确认新报价。若上游已恢复原价，刷新库存即可。']],
  ['supplier_unavailable', ['上游不可用', '请核对供应商授权和商品规格，稍后再刷新。']],
  ['insufficient_balance', ['采购余额不足', '请核对采购余额和待扣款订单，补足余额后刷新库存。']],
])
const schedule =
  '营业时优先验款与归集，空闲时每分钟轮查一个上架的上游规格。同一规格至少间隔 15 分钟。下单前实时核验。'

export function upstreamStatus(item) {
  if (item.source === 'local') return null
  const when = item.stockCheckedAt ? '核查于 ' + timestamp(item.stockCheckedAt) : '尚未核查'
  const issue = item.stockIssue && (stockIssues.get(item.stockIssue) || ['待核查', '请稍后刷新库存。'])
  return { when, issue: issue?.[0] ?? null, detail: issue?.[1] ?? null }
}

function upstreamEdited(editor, item) {
  const fields = ['name', 'price', 'category', 'description', 'group', 'variant', 'instructions', 'seoTitle', 'seoDescription']
  return (
    fields.some((key) => control(editor, key).value !== (item[key] ?? '').replace(/\r\n?/g, '\n')) ||
    read(editor, 'rank') !== String(item.rank ?? 0) ||
    read(editor, 'stockDisplay') !== (item.stockDisplay ?? 'exact') ||
    checked(editor, 'active') !== item.active
  )
}

function syncStock(ctx, item, filters) {
  return act(
    '刷新库存',
    'refresh',
    async (target) => {
      const editor = target.form
      const group = editor?.querySelector('fieldset')
      if (editor && upstreamEdited(editor, item)) {
        if (
          !(await decision(
            '刷新前放弃未保存的修改？',
            '刷新会重新载入商品，价格和其他资料将恢复到保存时的内容。',
            '放弃修改并刷新',
          ))
        )
          return
      }
      if (group) group.disabled = true
      try {
        await api('/products/' + validId(item.id) + '/sync', {})
        await ctx.sync(null, null, { stockRefresh: item.id, ...filters?.() })
      } finally {
        if (group) group.disabled = false
      }
    },
    'compact',
  )
}

function syncResult(item) {
  const status = item && upstreamStatus(item)
  if (!status) return null
  const text = status.issue ? status.issue + '。' + status.detail : '库存已刷新，' + status.when + '。'
  return banner(item.name + ' · ' + text, status.issue ? 'warn' : 'good')
}

function productSummary(ctx, item, filters) {
  const isLocal = item.source === 'local'
  const unavailable = apiBlocked(item, ctx.data.deliveryApiReady === true)
  const automatic = hasInventory(item)
  const status = upstreamStatus(item)
  const url = '/p/' + validId(item.id)
  const edit = '#products/' + item.id
  return div(
    'product-item',
    div(
      'tight',
      row(
        label(item.name),
        item.active ? badge('上架', 'mint') : badge('下架'),
        status?.issue && badge(status.issue, 'amber'),
        unavailable && badge(ctx.data.deliveryApiReady ? '接口待确认' : '接口未配置', 'amber'),
      ),
      hint([productSource(item), item.category].filter(Boolean).join(' · ')),
      isDigital(item) && item.fileId && hint(code('文件编号末尾 ' + item.fileId.slice(-8))),
      requiresApi(item) && hint(code('SKU ' + item.apiSku)),
      item.variant && hint('规格 ' + item.group + ' · ' + item.variant),
      isLocal && item.migrationSku && hint(code('迁店 SKU ' + item.migrationSku)),
      hint(code(item.id)),
    ),
    div(
      'tight',
      label(money(item.price)),
      saleSummary(item),
      (isManual(item) || isDigital(item)) && hint('每单 1 份'),
      automatic && hint(item.wholesale ? '供货 ' + money(item.wholesale) : '未开放分销'),
      !isLocal &&
        hint((item.stockIssue === 'price_changed' ? '原成本 ' : '成本 ') + money(item.cost, item.currency)),
    ),
    div(
      'tight',
      el(
        'strong',
        { class: item.stock === 0 || status?.issue ? 'warn-text' : '' },
        inventoryLabel(item),
      ),
      hint('占用 ' + item.held + ' · 已售 ' + item.sold),
      hint('店面 · ' + stockDisplays.get(item.stockDisplay ?? 'exact')),
      status && hint(status.when),
    ),
    div(
      'row product-actions',
      link('编辑', edit, 'edit', 'button compact'),
      automatic && link('补货', edit + '/stock', 'upload', 'button compact'),
      automatic && inventoryLink(item),
      !isLocal && syncStock(ctx, item, filters),
      item.active && !unavailable && button('复制链接', 'copy', () => copy(location.origin + url), 'compact quiet'),
    ),
  )
}

export function productsPage(ctx, id, action) {
  if (id === 'bulk') return import('./bulk.js').then(({ bulkPage }) => bulkPage(ctx))
  if (id === 'files') return filesPage(ctx)
  if (id === 'new') return productEditor(ctx)
  if (id === 'migration') return import('./migration.js').then((module) => module.migrationPage(ctx, action))
  if (id) {
    const item = ctx.data.products.find((product) => product.id === validId(id))
    if (!item) throw new Problem('not_found')
    if (action === 'stock' && hasInventory(item)) return replenish(ctx, item)
    const source = productSource(item)
    return loadProductForEdit(item).then((product) =>
      productEditor(ctx, product, source, product.source !== 'local' && supplierPanel(ctx, product)),
    )
  }
  const products = ctx.data.products
  const hasSupply = products.some((p) => p.source !== 'local')
  const supplier = ctx.data.suppliers.find((s) => s.id === ctx.params.get('supplier'))
  const refreshed = ctx.receipt?.stockRefresh
  const migration = ctx.receipt?.migration
  const migrated = migration && new Set(migration.ids)
  const add = link('添加商品', '#products/new', 'plus', 'button primary')
  const migrate = link('从表格迁店', '#products/migration', 'receipt')
  const { view, filters, results } = productFilters(ctx, filter, { supplier, migrated })
  const list = div('records')
  const count = el('small', { class: 'muted', role: 'status' })
  const timing = el('div', {}, hint(schedule))
  function filter() {
    const shown = results()
    count.textContent = shown.length + ' / ' + products.length + ' 款'
    timing.hidden = !shown.some((item) => item.source !== 'local')
    list.replaceChildren(
      ...(shown.length
        ? shown.map((item) => productSummary(ctx, item, filters))
        : [empty('search', '没有匹配的商品', '换个关键词或筛选条件。')]),
    )
  }
  filter()
  return stack(
    titleBar(
      '商品与库存',
      '管理自有商品与上游货源，设置交付方式和库存。',
      div('row product-tools', link('私有文件', '#products/files', 'lock'), migrate, link('导入货源', '#suppliers', 'supplier'), add),
    ),
    supplier &&
      row(
        label('当前供应商 · ' + supplier.name),
        link('打开供货目录', '#suppliers/' + validId(supplier.id), 'supplier', 'text-link'),
      ),
    migration
      ? migrationReceipt(migration)
      : refreshed
        ? syncResult(products.find((item) => item.id === refreshed))
        : ctx.receipt && receiptPanel(ctx.receipt, ctx.data),
    products.length
      ? panel(
          view,
          div('spread', row(link('批量管理', '#products/bulk', 'grid', 'button compact'),
            hint('批量上下架、改分类、调价或修改库存展示')), count),
          hasSupply && timing,
          list,
        )
      : panel(
          empty(
            'box',
            '还没有商品',
            '添加一款自有商品，或从已连接的供应商目录选品。',
            link('创建首款商品', '#products/new', 'plus'),
          ),
        ),
  )
}

function migrationReceipt({ ids, created, added, processed, uncertain }) {
  const receipt = panel(
    heading(
      row(icon('checkRing'), '迁店完成'),
      button('收起', 'close', () => receipt.remove(), 'quiet compact'),
    ),
    div(
      'tight',
      label(
        '已处理 ' +
          ids.length +
          ' 款，创建 ' +
          created +
          ' 款 · 新增库存 ' +
          added +
          ' 条，跳过重复 ' +
          (processed - added) +
          ' 条',
      ),
      uncertain && hint('计数仅含收到回执的批次。重试前已写入的卡密会计入重复，请以商品库存为准。'),
      hint('新商品默认下架。请先复核售价和库存，再选择批量上架或逐款编辑。原有商品保留上架状态。'),
      created > 0 && link('复核待上架商品', '#products/bulk?source=migrated&status=inactive', 'right', 'text-link'),
    ),
  )
  receipt.classList.add('receipt-panel')
  return receipt
}

function supplierPanel(ctx, item) {
  const supplier = ctx.data.suppliers.find((s) => s.id === item.supplierId)
  const status = upstreamStatus(item)
  return panel(
    heading('上游供货', syncStock(ctx, item)),
    row(label(supplier?.name || sourceLabel(item.source)), code(item.supplierId)),
    item.upstreamId && hint(code('ID ' + item.upstreamId + ' · SKU ' + item.skuId)),
    row(label('库存记录 ' + stockLabel(item.stock, item.source)), hint(status.when)),
    ctx.receipt?.stockRefresh === item.id
      ? syncResult(item)
      : status.issue && banner(status.issue + '。' + status.detail),
    div(
      'tight',
      label('已确认成本 ' + money(item.cost, item.currency)),
      hint(
        supplier?.balance == null
          ? '采购余额未知'
          : '采购余额 ' + money(supplier.balance, supplier.currency),
      ),
      hint('刷新只核对库存、报价与余额，不会更改零售价。上游币种不自动换算。'),
      hint(schedule),
    ),
    row(
      link(
        item.stockIssue === 'price_changed' ? '到供货目录确认新报价' : '查看最新供货目录',
        '#suppliers/' + validId(item.supplierId),
        'supplier',
      ),
      supplier?.kind === 'peer' &&
        link('预存 USDT', '#suppliers/' + validId(item.supplierId) + '/topup', 'wallet'),
    ),
  )
}

function replenish(ctx, item) {
  const stock = form(
    'stock',
    (target) =>
      saveWithStock(ctx, target, {
        id: item.id,
        name: item.name,
        stock: stockOf(target, true),
        title: '补货完成',
      }),
    stockInput(true),
    progressArea(),
    row(submit('确认补货', 'upload'), link('取消', '#products')),
  )
  return div(
    'stack single',
    titleBar('导入库存', item.id),
    panel(heading(item.name, badge('可售 ' + stockLabel(item.stock), 'mint')), stock),
  )
}

export { couponsPage } from './promotions.js'
