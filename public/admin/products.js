import { api } from './api.js'
import { amount, belowCost, money, Problem, required, timestamp, validId } from './values.js'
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
  feeHint,
  form,
  heading,
  hint,
  icon,
  label,
  link,
  panel,
  priceAttrs,
  read,
  row,
  stack,
  storefront,
  submit,
  titleBar,
  toggle,
} from './ui.js'
import { stockInput, stockOf, progressArea, saveWithStock, receiptPanel } from './stock.js'

const sourceNames = new Map([
  ['local', '自有库存'],
  ['peer', 'CloudShop'],
  ['dujiao', '独角'],
  ['deposit', '分销预存'],
])
export const sourceLabel = (source) => sourceNames.get(source) ?? '上游供货'
export const stockLabel = (stock) => (stock === null ? '不限量' : stock + ' 件')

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

function syncStock(ctx, item, filters) {
  return act(
    '刷新库存',
    'refresh',
    async (target) => {
      const editor = target.form
      const group = editor?.querySelector('fieldset')
      if (
        editor &&
        (['name', 'price', 'category', 'description'].some(
          (key) => control(editor, key).value !== (item[key] ?? ''),
        ) ||
          checked(editor, 'active') !== item.active)
      ) {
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
      ),
      hint([sourceLabel(item.source), item.category].filter(Boolean).join(' · ')),
      isLocal && item.migrationSku && hint(code('迁店 SKU ' + item.migrationSku)),
      hint(code(item.id)),
    ),
    div(
      'tight',
      label(money(item.price)),
      isLocal
        ? hint(item.wholesale ? '供货 ' + money(item.wholesale) : '未开放分销')
        : hint((item.stockIssue === 'price_changed' ? '原成本 ' : '成本 ') + money(item.cost, item.currency)),
    ),
    div(
      'tight',
      el(
        'strong',
        { class: item.stock === 0 || status?.issue ? 'warn-text' : '' },
        (status?.issue ? '库存记录 ' : '可售 ') + stockLabel(item.stock),
      ),
      hint('占用 ' + item.held + ' · 已售 ' + item.sold),
      status && hint(status.when),
    ),
    div(
      'row product-actions',
      link('编辑', edit, 'edit', 'button compact'),
      isLocal ? link('补货', edit + '/stock', 'upload', 'button compact') : syncStock(ctx, item, filters),
      item.active && button('复制链接', 'copy', () => copy(location.origin + url), 'compact quiet'),
    ),
  )
}

export function productsPage(ctx, id, action) {
  if (id === 'new') return productEditor(ctx)
  if (id === 'migration') return import('./migration.js').then((module) => module.migrationPage(ctx))
  if (id) {
    const item = ctx.data.products.find((product) => product.id === validId(id))
    if (!item) throw new Problem('not_found')
    if (action === 'stock' && item.source === 'local') return replenish(ctx, item)
    return productEditor(ctx, item)
  }
  const products = ctx.data.products
  const hasSupply = products.some((p) => p.source !== 'local')
  const supplier = ctx.data.suppliers.find((s) => s.id === ctx.params.get('supplier'))
  const refreshed = ctx.receipt?.stockRefresh
  const migration = ctx.receipt?.migration
  const migrated = migration && new Set(migration.ids)
  const add = link('添加商品', '#products/new', 'plus', 'button primary')
  const migrate = link('从表格迁店', '#products/migration', 'receipt')
  const query = el('input', {
    type: 'search',
    'aria-label': '搜索商品',
    placeholder: '搜索名称、分类、ID 或迁店 SKU',
    maxlength: 128,
  })
  const options = [
    ['all', '全部商品'],
    ['active', '已上架'],
    ['empty', '已售罄'],
    ['local', '自有库存'],
    ['supply', '上游供货'],
    ['inactive', '已下架'],
  ]
  if (hasSupply) options.push(['issues', '上游异常'])
  if (supplier) options.push(['supplier', '当前供应商'])
  if (migrated) options.push(['migrated', '本次迁入'])
  const select = el(
    'select',
    { 'aria-label': '筛选商品' },
    options.map(([value, title]) => el('option', { value }, title)),
  )
  if (supplier) select.value = 'supplier'
  if (migrated) select.value = 'migrated'
  if (refreshed) {
    query.value = ctx.receipt.query ?? ''
    if (options.some(([value]) => value === ctx.receipt.filter)) select.value = ctx.receipt.filter
  }
  const filters = () => ({ filter: select.value, query: query.value })
  const list = div('records')
  const count = hint('')
  const timing = el('div', {}, hint(schedule))
  function filter() {
    const text = query.value.trim().toLowerCase()
    const shown = products.filter((p) => {
      if (
        text &&
        ![p.name, p.category, p.id, p.migrationSku].some((value) => value?.toLowerCase().includes(text))
      )
        return false
      switch (select.value) {
        case 'migrated':
          return migrated.has(p.id)
        case 'active':
          return p.active
        case 'inactive':
          return !p.active
        case 'empty':
          return p.stock === 0
        case 'local':
          return p.source === 'local'
        case 'supply':
          return p.source !== 'local'
        case 'issues':
          return p.source !== 'local' && !!p.stockIssue
        case 'supplier':
          return p.source !== 'local' && p.supplierId === supplier.id
        default:
          return true
      }
    })
    count.textContent = shown.length + ' 款'
    timing.hidden = !shown.some((item) => item.source !== 'local')
    list.replaceChildren(
      ...(shown.length
        ? shown.map((item) => productSummary(ctx, item, filters))
        : [empty('search', '没有匹配的商品', '换个关键词或筛选条件。')]),
    )
  }
  query.addEventListener('input', filter)
  select.addEventListener('change', filter)
  filter()
  return stack(
    titleBar(
      '商品与库存',
      '管理自有卡密和上游供货商品。',
      div('row product-tools', migrate, link('导入货源', '#suppliers', 'supplier'), add),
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
        : ctx.receipt && receiptPanel(ctx.receipt),
    products.length
      ? panel(div('filters', div('search', icon('search'), query), select, count), hasSupply && timing, list)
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
      hint('新商品默认下架。请逐款编辑并核对售价和库存，再开启「上架销售」。原有商品保留上架状态。'),
    ),
  )
  receipt.classList.add('receipt-panel')
  return receipt
}

function productEditor(ctx, item) {
  const local = !item || item.source === 'local'
  const supplier = item && ctx.data.suppliers.find((s) => s.id === item.supplierId)
  const status = item && upstreamStatus(item)
  const editor = form(
    'product',
    async (target) => {
      const product = {
        name: required(read(target, 'name')),
        category: read(target, 'category'),
        description: read(target, 'description'),
        price: amount(read(target, 'price')),
        active: checked(target, 'active'),
      }
      if (item) product.id = validId(item.id)
      if (local) {
        const value = read(target, 'wholesale')
        product.wholesale = value ? amount(value, 'wholesale') : ''
        if (value && value !== item?.wholesale) {
          const detail = '已授权的分销商将能以 ' + money(value) + ' 的单价采购本商品，消耗本店库存。'
          if (!(await decision('设置分销供货价？', detail, '确认供货'))) return
        }
      } else if (product.active && belowCost(product.price, { currency: item.currency, price: item.cost })) {
        if (
          !(await decision(
            '售价低于供货成本',
            '这款商品的已确认成本为 ' + money(item.cost, item.currency) + '。请核对上游报价和售价。',
            '仍然保存',
          ))
        )
          return
      }
      if (
        item?.active &&
        !product.active &&
        !(await decision('下架这款商品？', '买家将无法新购。已创建订单仍需处理。', '确认下架'))
      )
        return
      if (!local) {
        await api('/product', product)
        return ctx.sync('products', '商品已更新')
      }
      return saveWithStock(ctx, target, {
        name: product.name,
        stock: stockOf(target),
        share: !item,
        active: product.active,
        title: item ? '商品已更新' : product.active ? '商品已上架' : '商品已保存',
        create: (codes) => api('/product', { ...product, codes }),
      })
    },
    panel(
      heading('商品资料', badge(local ? '自有库存' : sourceLabel(item.source))),
      local && item?.migrationSku && hint(code('迁店 SKU ' + item.migrationSku)),
      field('商品名称', 'name', { value: item?.name, required: true, maxlength: 80 }),
      div(
        'duo',
        field('单价', 'price', { ...priceAttrs, value: item?.price }),
        field('分类（可选）', 'category', { value: item?.category, maxlength: 32 }),
      ),
      hint(feeHint),
      field('商品说明', 'description', { value: item?.description, rows: 4, maxlength: 800 }),
      toggle('上架销售', 'active', item?.active ?? true, '库存售罄时买家无法下单。'),
    ),
    local
      ? panel(
          heading('卡密与分销'),
          stockInput(),
          field(
            '分销供货价（可选）',
            'wholesale',
            { ...priceAttrs, value: item?.wholesale, required: false, placeholder: '留空关闭分销' },
            '仅授权的分销商可以按此价格采购。',
          ),
        )
      : panel(
          heading('上游供货', syncStock(ctx, item)),
          row(label(supplier?.name || sourceLabel(item.source)), code(item.supplierId)),
          item.upstreamId && hint(code('ID ' + item.upstreamId + ' · SKU ' + item.skuId)),
          row(label('库存记录 ' + stockLabel(item.stock)), hint(status.when)),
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
        ),
    local && progressArea(),
    row(submit(item ? '保存商品' : '创建商品'), link('取消', '#products')),
  )
  return div(
    'stack single',
    titleBar(
      item ? '编辑商品' : '添加商品',
      item?.id,
      item?.active && storefront('查看商品', '/p/' + item.id),
    ),
    editor,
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

export function couponsPage(ctx) {
  const coupons = ctx.data.coupons
  const editorTitle = el('h2', {}, '创建优惠券')
  const editor = form(
    'coupon',
    async (target) => {
      const code = read(target, 'code').toUpperCase()
      const discount = amount(read(target, 'discount'), 'discount')
      const limit = Number(read(target, 'limit'))
      const active = checked(target, 'active')
      const current = coupons.find((item) => item.code === code)
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 999999 || limit < (current?.used || 0))
        throw new Problem('invalid_limit')
      if (
        current &&
        !(await decision(
          '更新已有优惠券？',
          code +
            ' 将' +
            (active ? '启用' : '停用') +
            '，每单减 ' +
            money(discount) +
            '，共可用 ' +
            limit +
            ' 次。',
          '确认更新',
        ))
      )
        return
      await api('/coupon', { code, discount, limit, active })
      await ctx.sync('coupons', current ? '优惠券已更新' : '优惠券已创建')
    },
    field(
      '优惠码',
      'code',
      {
        required: true,
        class: 'caps',
        minlength: 3,
        maxlength: 24,
        pattern: '[a-zA-Z0-9_\\-]{3,24}',
        autocapitalize: 'characters',
      },
      '3 至 24 位字母、数字、短横线或下划线。',
    ),
    field('每单减免', 'discount', priceAttrs),
    field('可用总次数', 'limit', { required: true, type: 'number', value: 1, min: 1, max: 999999, step: 1 }),
    toggle('启用优惠券', 'active', true),
    row(
      submit('保存优惠券'),
      button(
        '重置',
        null,
        () => {
          editor.reset()
          control(editor, 'limit').value = '1'
          editor.querySelector('[role=alert]').replaceChildren()
          control(editor, 'code').readOnly = false
          editorTitle.textContent = '创建优惠券'
        },
        'quiet',
      ),
    ),
  )
  function edit(item) {
    editorTitle.textContent = '编辑优惠券'
    control(editor, 'code').readOnly = true
    for (const name of ['code', 'discount', 'limit']) control(editor, name).value = item[name]
    control(editor, 'active').checked = item.active
    editorTitle.scrollIntoView({ block: 'center' })
    control(editor, 'discount').focus()
  }
  const records = coupons.map((item) =>
    div(
      'spread record',
      div(
        'tight',
        row(code(item.code), badge(item.active ? '已启用' : '已停用', item.active ? 'mint' : '')),
        hint('减 ' + money(item.discount) + ' · 已用 ' + item.used + ' / ' + item.limit),
      ),
      row(
        button('复制', 'copy', () => copy(item.code), 'compact quiet'),
        button('编辑', 'edit', () => edit(item), 'compact'),
      ),
    ),
  )
  return stack(
    titleBar('优惠券', '每单使用一个固定减免码，优惠后实付至少 1 USDT。'),
    div(
      'split',
      panel(
        heading('全部优惠券', badge(coupons.length)),
        coupons.length
          ? div('records', records)
          : empty('coupon', '暂无优惠券', '创建后可复制优惠码发给买家。'),
        hint('已用次数包含未完成订单的占用。'),
      ),
      panel(editorTitle, editor),
    ),
  )
}
