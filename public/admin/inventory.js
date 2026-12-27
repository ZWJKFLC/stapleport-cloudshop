import { api } from './api.js'
import { hasInventory } from './product-editor.js'
import { Problem, timestamp, validId, validateCodes } from './values.js'
import {
  act,
  badge,
  banner,
  code,
  control,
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
  row,
  secretAttrs,
  stack,
  submit,
  titleBar,
} from './ui.js'

const states = new Map([
  ['free', '可售'],
  ['held', '订单占用'],
  ['sent', '已售'],
  ['disabled', '已停用'],
])
const tone = (state) => (state === 'free' ? 'mint' : state === 'disabled' ? 'amber' : '')
const imported = (at) => (at == null ? '升级前库存' : timestamp(at))
const productTitle = ({ name, variant }) => (variant ? name + ' · ' + variant : name)

function numeric(value) {
  if (!/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Problem('not_found')
  return String(value)
}

export function inventoryPath({ product, batch, state, cursor, page }) {
  if (product && !/^p_[a-f0-9]{32}$/.test(product)) throw new Problem('not_found')
  const query = new URLSearchParams()
  if (batch) query.set('batch', numeric(batch))
  if (state && states.has(state)) query.set('state', state)
  if (cursor) query.set('cursor', numeric(cursor))
  if (batch && page) query.set('page', numeric(page))
  return 'inventory' + (product ? '/' + product : '') + (query.size ? '?' + query : '')
}

function href(view) {
  return '#' + inventoryPath(view)
}

function stateFilter(view) {
  return el(
    'nav',
    { class: 'filters-nav', 'aria-label': view.batch ? '筛选卡密状态' : '筛选批次状态' },
    [['', '全部'], ...states].map(([state, name]) =>
      el(
        'a',
        {
          href: href({ ...view, state, cursor: null, page: null }),
          'aria-current': (view.state || '') === state ? 'page' : null,
        },
        name,
      ),
    ),
  )
}

function pages(view, next) {
  const key = view.batch ? 'page' : 'cursor'
  if (!next && !view[key]) return null
  return div(
    'row end',
    view[key] && link('回到首页', href({ ...view, [key]: null }), 'back'),
    next && link('下一页', href({ ...view, [key]: next }), 'right'),
  )
}

function summary(batch) {
  return div(
    'inventory-counts',
    Array.from(states, ([state, name]) =>
      div('tight ' + tone(state), hint(name), label(batch[state])),
    ),
  )
}

function stockAction(ctx, batch, disable, seq) {
  const verb = disable ? '停用' : '恢复'
  const count = disable ? batch.free : batch.disabled
  const scope = seq ? '卡密 #' + seq : '批次 #' + batch.id
  const target = seq ? { seq } : { all: true }
  const body = { productId: batch.productId, batch: batch.id, ...target }
  const action = act(
    seq ? verb : disable ? '停用整批可售卡密' : '恢复整批已停用卡密',
    disable ? 'pause' : 'run',
    async () => {
      const impact = disable
        ? '停用后，零售和批发都无法使用这些卡密。'
        : '恢复后，已上架商品可再次出售这些卡密。'
      const confirm = stack(
        label(productTitle(batch)),
        seq
          ? '所属批次 #' + batch.id
          : '仅处理本批次当前' + (disable ? '可售' : '已停用') + '的卡密，预计 ' + count + ' 条。',
        hint(impact + '已售和订单占用的卡密保持原状。'),
      )
      if (!(await decision('确认' + verb + scope + '？', confirm, '确认' + verb, disable))) return
      ctx.invalidate()
      const result = await api('/inventory/' + (disable ? 'disable' : 'restore'), body)
      if (!Number.isSafeInteger(result.changed) || result.changed < 1) throw new Problem('uncertain')
      await ctx.sync(undefined, '已' + verb + ' ' + result.changed + ' 条卡密')
    },
    (seq ? 'compact ' : '') + (disable ? 'danger' : ''),
  )
  action.setAttribute('aria-label', seq ? verb + scope : action.textContent)
  return action
}

function orderLink(item) {
  if (item.orderId) return link('订单 ' + item.orderId, '#orders/' + validId(item.orderId), null, 'inventory-order')
  if (item.wholesaleId) return hint(code('批发单 ' + item.wholesaleId))
  return null
}

function lookup(ctx) {
  const result = el('div', { role: 'status', 'aria-live': 'polite' })
  const search = form(
    'inventory-lookup',
    async (target) => {
      result.replaceChildren()
      const input = control(target, 'code')
      const raw = input.value
      input.value = ''
      const { codes } = validateCodes(raw, true)
      if (codes.length !== 1 || /[\r\n]/.test(raw)) throw new Problem('invalid_codes')
      const { match } = await api('/inventory/lookup', { code: codes[0] })
      if (match === null) return result.replaceChildren(banner('自有库存中没有匹配的卡密。', 'neutral'))
      if (!states.has(match?.state)) throw new Problem('unavailable')
      const targetBatch = href({ product: match.productId, batch: match.batch })
      result.replaceChildren(
        div(
          'spread inventory-match',
          div(
            'tight',
            row(label(productTitle(match)), badge(states.get(match.state), tone(match.state))),
            hint('批次 #' + match.batch + ' · 卡密 #' + match.seq + ' · ' + imported(match.createdAt)),
            orderLink(match),
          ),
          row(
            link('查看批次', targetBatch, 'right', 'button compact'),
            ['free', 'disabled'].includes(match.state) &&
              stockAction(ctx, { ...match, id: match.batch }, match.state === 'free', match.seq),
          ),
        ),
      )
    },
    div(
      'inventory-lookup',
      field('原码查状态', 'code', { ...secretAttrs, placeholder: '输入完整卡密，查询后自动清空' }),
      submit('查状态', 'search', ''),
    ),
    result,
  )
  const input = control(search, 'code')
  input.addEventListener('input', () => result.replaceChildren())
  input.addEventListener('paste', (event) => {
    if (!/[\r\n]/.test(event.clipboardData?.getData('text/plain').trim() || '')) return
    event.preventDefault()
    input.value = ''
    result.replaceChildren(banner('请只粘贴一条完整卡密。'))
  })
  return search
}

function productFilter(ctx, view) {
  const choices = ctx.data.products.filter(hasInventory)
  if (view.product && !choices.some((item) => item.id === view.product)) throw new Problem('not_found')
  return el(
    'select',
    {
      class: 'inventory-product',
      'aria-label': '筛选自有商品',
      onchange: (event) => ctx.go(inventoryPath({ product: event.target.value, state: view.state })),
    },
    el('option', { value: '' }, '全部自有商品'),
    choices.map((item) => el('option', { value: item.id, selected: item.id === view.product }, productTitle(item))),
  )
}

function batchList(ctx, view, data) {
  const { product } = view
  const restock = product
    ? link('补货', '#products/' + product + '/stock', 'upload')
    : link('商品库存', '#products', 'box')
  return stack(
    titleBar('卡密批次', '每次提交新增的卡密归为一批。重复导入保留原批次。', restock),
    panel(lookup(ctx)),
    panel(
      div('spread', productFilter(ctx, view), stateFilter(view)),
      data.batches.length
        ? div(
            'records',
            data.batches.map((batch) =>
              el(
                'a',
                { class: 'record inventory-batch', href: href({ ...view, batch: batch.id }) },
                div(
                  'tight',
                  label(productTitle(batch)),
                  hint('批次 #' + batch.id + ' · ' + batch.total + ' 条 · ' + imported(batch.createdAt)),
                ),
                summary(batch),
                icon('right'),
              ),
            ),
          )
        : empty('box', '没有符合条件的批次', '可切换筛选条件，或到商品库存补货。'),
      pages(view, data.next),
    ),
  )
}

function batchDetail(ctx, view, data) {
  const { batch, items } = data
  return stack(
    row(link('返回批次列表', href({ ...view, batch: null }), 'back', 'button compact quiet')),
    titleBar(
      productTitle(batch),
      '批次 #' + batch.id + ' · ' + batch.total + ' 条 · ' + imported(batch.createdAt),
      link('补货', '#products/' + validId(batch.productId) + '/stock', 'upload'),
    ),
    panel(
      summary(batch),
      (!!batch.free || !!batch.disabled) &&
        row(!!batch.free && stockAction(ctx, batch, true), !!batch.disabled && stockAction(ctx, batch, false)),
      hint('整批操作覆盖所有页。订单占用的卡密会继续保留，订单过期释放后可重新出售。'),
    ),
    panel(
      heading('卡密明细', stateFilter(view)),
      items.length
        ? div(
            'records',
            items.map((item) =>
              div(
                'record spread inventory-item',
                div(
                  'tight',
                  row(label('卡密 #' + item.seq), badge(states.get(item.state), tone(item.state))),
                  orderLink(item),
                ),
                ['free', 'disabled'].includes(item.state) &&
                  stockAction(ctx, batch, item.state === 'free', item.seq),
              ),
            ),
          )
        : empty('key', '没有符合条件的卡密', '可切换状态查看本批次的其他卡密。'),
      pages(view, data.next),
    ),
  )
}

export async function inventory(ctx, id, action) {
  const view = {
    product: id,
    batch: action || ctx.params.get('batch'),
    state: ctx.params.get('state'),
    cursor: ctx.params.get('cursor'),
    page: ctx.params.get('page'),
  }
  inventoryPath(view)
  const params = new URLSearchParams()
  if (view.product) params.set('product', view.product)
  if (view.batch) params.set('batch', view.batch)
  if (states.has(view.state)) params.set('state', view.state)
  const cursor = view.batch ? view.page : view.cursor
  if (cursor) params.set('cursor', cursor)
  const data = await api('/inventory' + (params.size ? '?' + params : ''))
  return view.batch ? batchDetail(ctx, view, data) : batchList(ctx, view, data)
}
