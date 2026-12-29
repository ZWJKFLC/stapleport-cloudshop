import { api } from './api.js'
import { apiBlocked } from './digital.js'
import { stockDisplayField, stockDisplayHelp, stockDisplays } from './product-editor.js'
import { categoryLabel, inventoryLabel, productFilters, productSource, upstreamStatus } from './products.js'
import { disabledTiers } from './promotions.js'
import { saleSummary, stopsSale } from './sale.js'
import { amount, money, Problem, retailMinimum, retailMicros } from './values.js'
import {
  badge,
  button,
  code,
  control,
  decision,
  div,
  el,
  empty,
  field,
  fieldError,
  form,
  heading,
  hint,
  label,
  link,
  panel,
  priceAttrs,
  read,
  row,
  stack,
  submit,
  titleBar,
} from './ui.js'

export { filterProducts as bulkFilter } from './products.js'

const limit = 50
const actions = new Map([
  ['publish', '上架'],
  ['unpublish', '下架'],
  ['category', '修改分类'],
  ['stockDisplay', '修改库存展示'],
  ['price', '调整零售价'],
])
const modes = [['fixed', '统一零售价'], ['increase', '按比例涨价'], ['decrease', '按比例降价']]
const title = (p) => [p.name, p.group, p.variant].filter(Boolean).join(' · ')
const identifier = (p) => hint(code(p.migrationSku ? '迁店 SKU ' + p.migrationSku : p.id))

class BulkIssue extends Error {}

function units(value, places) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(places, '0'))
}

export function bulkPrice(original, { mode, price, percent }) {
  if (mode === 'fixed') return amount(price)
  if (!['increase', 'decrease'].includes(mode)) throw new BulkIssue('请选择调价方式。')
  if (typeof percent !== 'string' || !/^(0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(percent))
    throw new BulkIssue('请填写正数比例，最多两位小数。涨跌方向由调价方式决定。')
  const rate = units(percent, 2)
  if (!rate || (mode === 'decrease' && rate >= 10000n))
    throw new BulkIssue('调价比例须大于 0%，降价比例须小于 100%。')
  const factor = mode === 'increase' ? 10000n + rate : 10000n - rate
  const next = (units(amount(original), 6) * factor + 5000n) / 10000n
  if (next < retailMicros || next > 1000000000000n) throw new Problem('invalid_amount')
  const digits = String(next).padStart(7, '0')
  return (digits.slice(0, -6) + '.' + digits.slice(-6)).replace(/\.?0+$/, '')
}

function blocked(p, action, deliveryApiReady) {
  if (action === 'publish') {
    if (p.active) return '已上架'
    if (apiBlocked(p, deliveryApiReady === true)) return '需先在商品编辑器确认交付接口'
    if (p.stockIssue) return '存在上游异常'
    if (p.stock !== null && !(p.stock > 0)) return '暂无可售库存'
  }
  if (action === 'unpublish' && !p.active) return '已下架'
  if (action === 'price' && p.source !== 'local') return '由上游供货，不能批量调价'
  return ''
}

export function bulkPayload(products, options) {
  const { action } = options
  if (!actions.has(action)) throw new BulkIssue('请选择批量操作。')
  if (!products.length || products.length > limit) throw new BulkIssue('每次请选择 1 至 50 款商品。')
  const ids = new Set()
  const items = products.map((p) => {
    const { id, version } = p
    if (typeof id !== 'string' || !/^p_[a-f0-9]{32}$/.test(id) || ids.has(id) || !Number.isSafeInteger(version) ||
      version < 0 || version >= Number.MAX_SAFE_INTEGER)
      throw new BulkIssue('商品信息已变更，请刷新后再选择。')
    ids.add(id)
    const reason = blocked(p, action, options.deliveryApiReady)
    if (reason) throw new BulkIssue('「' + title(p) + '」' + reason + '，请先调整选择。')
    if (action !== 'price') return { id, version }
    try {
      return { id, version, price: bulkPrice(p.price, options) }
    } catch (error) {
      if (error.code !== 'invalid_amount') throw error
      throw new BulkIssue('「' + title(p) + '」的新零售价须在 ' + retailMinimum + ' 至 1,000,000 USDT 之间，最多六位小数。')
    }
  })
  if (action === 'stockDisplay') {
    if (!stockDisplays.has(options.stockDisplay)) throw new BulkIssue('请选择库存展示方式。')
    return { action, stockDisplay: options.stockDisplay, items }
  }
  if (action !== 'category') return { action, items }
  const category = options.category
  if (typeof category !== 'string' || category.trim().length > 32 ||
    /[\x00-\x1f\x7f\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(category))
    throw new BulkIssue('分类限单行，最多 32 个字。留空可以清空分类。')
  return { action, items, category: category.trim() }
}

function change(p, item, body) {
  let before = p.active ? '已上架' : '已下架'
  let after = body.action === 'publish' ? '上架' : '下架'
  let retired = []
  if (body.action === 'category') {
    before = categoryLabel(p.category)
    after = categoryLabel(body.category)
  } else if (body.action === 'stockDisplay') {
    before = stockDisplays.get(p.stockDisplay ?? 'exact')
    after = stockDisplays.get(body.stockDisplay)
  } else if (body.action === 'price') {
    before = money(p.price)
    after = money(item.price)
    retired = disabledTiers(p.tiers, item.price, p.maxQuantity)
  }
  return div(
    'record tight',
    label(title(p)),
    identifier(p),
    body.action !== 'price' && hint(money(p.price) + ' · ' + inventoryLabel(p)),
    row(el('span', {}, before), '→', el('strong', { class: 'bulk-result' }, after)),
    body.action === 'price' && stopsSale(p, item.price) &&
      el('small', { class: 'warn-text' }, '将停止限时活动，原活动价 ' + money(p.sale.price) + '。'),
    retired.length > 0 && el('small', { class: 'warn-text' },
      '将停用' + retired.map((tier) => '满 ' + tier.quantity + ' 件').join('、') + '的阶梯价。'),
  )
}

function confirmBatch(products, body) {
  const action = body.category === '' ? '清空分类' : actions.get(body.action)
  const review = products.map((p, i) => change(p, body.items[i], body))
  const changes = el('div', {
    class: 'records bulk-review', tabindex: 0, role: 'region', 'aria-label': '待确认的商品变更',
  }, review)
  return decision(
    '确认' + action + ' · ' + products.length + ' 款',
    stack('请逐项核对。确认后整批生效，批发价、库存和已创建的订单保持不变。', changes),
    '确认' + action,
    body.action === 'unpublish' || body.action === 'price' || body.category === '',
  )
}

function productLine(p, checkbox) {
  const issue = upstreamStatus(p)?.issue
  const source = productSource(p)
  return el(
    'label',
    { class: 'bulk-line' },
    checkbox,
    el(
      'span',
      { class: 'tight' },
      el('span', { class: 'row' }, label(title(p)), p.active ? badge('上架', 'mint') : badge('下架')),
      hint(source + ' · ' + categoryLabel(p.category)),
      identifier(p),
    ),
    el(
      'span',
      { class: 'tight bulk-line-cost' },
      label(money(p.price)),
      saleSummary(p),
      issue && badge(issue, 'amber'),
      el('small', { class: p.stock === 0 || issue ? 'warn-text' : 'muted' }, inventoryLabel(p)),
      hint('店面 · ' + stockDisplays.get(p.stockDisplay ?? 'exact')),
    ),
  )
}

export function bulkPage(ctx) {
  const { products, deliveryApiReady } = ctx.data
  const top = titleBar(
    '批量管理',
    ctx.demo ? '演示店只读，无法批量修改商品。' : '每次处理 1 至 50 款商品。更改筛选条件会清空勾选。',
    link('返回商品', '#products', 'back'),
  )
  if (!products.length) return stack(top, panel(empty('box', '暂无商品', '添加或迁入商品后即可批量管理。')))
  const filters = productFilters(ctx, filter)
  const categoryBox = div('', field('新分类', 'category', { maxlength: 32, placeholder: '留空将清空分类' }))
  const displayBox = div('', stockDisplayField())
  const fixed = div('', field('新零售价', 'price', { ...priceAttrs, required: false }))
  const relative = div('', field('调整比例', 'percent', {
    ...priceAttrs, required: false, suffix: '%', placeholder: '例如 10',
  }))
  const priceBox = div('bulk-price', field('调价方式', 'mode', { choices: modes, value: 'fixed' }), fixed, relative)
  const note = el('small', { class: 'muted', 'aria-live': 'polite' })
  const list = div('bulk-list')
  const notice = el('small', { role: 'status', class: 'muted' })
  const total = label('')
  const counter = badge('')
  const all = button('全选当前结果', null, () => choose(true), 'compact')
  const clear = button('清空勾选', null, () => choose(false), 'quiet compact')
  const preview = submit('预览变更', 'right')
  let rows = []
  const editor = form(
    'bulk',
    save,
    panel(
      heading('筛选商品', counter),
      filters.view,
      div('bulk-action', field('批量操作', 'action', { choices: [...actions], value: 'publish' }),
        categoryBox, displayBox, priceBox),
      note,
    ),
    div('bulk-results', panel(row(all, clear, notice), list), div('bulk-dock spread', total, preview)),
  )
  const value = (key) => read(editor, key)
  const selection = () => rows.filter(({ box }) => box.checked).map(({ product }) => product)

  function update(message = '') {
    const selected = selection()
    const action = value('action')
    const invalid = selected.find((p) => blocked(p, action, deliveryApiReady))
    total.textContent = '已选 ' + selected.length + ' / ' + limit + ' 款'
    clear.disabled = !selected.length
    all.disabled = !rows.length || rows.length > limit || selected.length === rows.length
    preview.disabled = ctx.demo || !selected.length
    for (const { box } of rows) box.disabled = !box.checked && selected.length >= limit
    notice.textContent = invalid ? '「' + title(invalid) + '」' + blocked(invalid, action, deliveryApiReady) + '，请先调整选择。'
      : message || (rows.length > limit ? '结果超过 50 款，请缩小范围或逐款勾选。' : '')
    editor.querySelector('[role=alert]').replaceChildren()
  }

  function choose(checked) {
    if (checked && rows.length > limit) return
    for (const { box } of rows) box.checked = checked
    update()
  }

  function filter() {
    const cleared = selection().length > 0
    const shown = filters.results()
    rows = shown.map((product) => ({
      product,
      box: el('input', { type: 'checkbox', name: 'product', value: product.id, onchange: () => update() }),
    }))
    counter.textContent = shown.length + ' 款'
    list.replaceChildren(...(rows.length ? rows.map(({ product, box }) => productLine(product, box))
      : [empty('search', '没有匹配的商品', '请更换关键词或筛选条件。')]))
    update(cleared ? '筛选条件已变，已清空勾选。' : '')
  }

  function configure() {
    const action = value('action')
    const uniform = value('mode') === 'fixed'
    categoryBox.hidden = action !== 'category'
    displayBox.hidden = action !== 'stockDisplay'
    priceBox.hidden = action !== 'price'
    fixed.hidden = !uniform
    relative.hidden = uniform
    if (action === 'price') {
      note.textContent = '仅限自有商品。' + (uniform ? '' : '涨跌比例最多两位小数，新价均四舍五入到六位小数。') +
        '修改零售价会停止已有活动，并停用单价不低于新零售价的阶梯。批发价不变。'
    } else if (action === 'category') note.textContent = '分类限单行，最多 32 个字。留空会清空所选商品的分类。'
    else if (action === 'stockDisplay') note.textContent = stockDisplayHelp[value('stockDisplay')]
    else note.textContent = action === 'publish' ? '仅可上架有货且上游正常的下架商品，请先核对库存和售价。'
      : '只选择已上架商品。下架后不再接受新订单，已创建订单保持不变。'
    update()
  }

  async function save() {
    if (ctx.demo) throw new Problem('demo_only')
    const selected = selection()
    let data
    try {
      data = bulkPayload(selected, {
        deliveryApiReady,
        action: value('action'), category: value('category'), mode: value('mode'),
        price: value('price'), percent: value('percent'), stockDisplay: value('stockDisplay'),
      })
    } catch (error) {
      if (error instanceof BulkIssue) return fieldError(editor, error.message)
      throw error
    }
    if (!(await confirmBatch(selected, data)) || !editor.isConnected) return
    try {
      const result = await api('/products/bulk', data)
      if (result.updated !== data.items.length) throw new Problem('uncertain')
    } catch (error) {
      ctx.invalidate?.()
      if (error.status === 409) return fieldError(editor, '商品信息、库存或状态有变，整批未更新。请刷新后重新核对。')
      throw error
    }
    await ctx.sync('products/bulk', '已更新 ' + data.items.length + ' 款商品')
  }

  for (const key of ['action', 'mode', 'stockDisplay']) control(editor, key).addEventListener('change', configure)
  if (ctx.demo) editor.querySelector('fieldset').disabled = true
  configure()
  filter()
  return stack(top, editor)
}
