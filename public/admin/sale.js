import { api } from './api.js'
import { amount, money, Problem, validId, retailMinimum, retailMicros } from './values.js'
import {
  badge,
  button,
  control,
  decision,
  div,
  el,
  field,
  fieldError,
  form,
  heading,
  hint,
  panel,
  perform,
  priceAttrs,
  read,
  row,
  submit,
} from './ui.js'

const offset = 8 * 3600000
const lastTime = 253402300799999
const invalidPrice = () => '活动单价须至少 ' + retailMinimum + ' USDT 且低于零售价，最多六位小数。'
class SaleIssue extends Error {}

export function beijingTime(ms) {
  if (ms == null) return ''
  return new Date(ms + offset).toISOString().slice(0, -1).replace(/^\+0/, '')
    .replace(/0+$/, '').replace(/\.$/, '').replace(/:00$/, '')
}

function parseTime(value) {
  const invalid = () => new SaleIssue('请按北京时间填写有效的开始时间和结束时间。')
  if (typeof value !== 'string' || !/^(?:\d{4}|10000)-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(value))
    throw invalid()
  const ms = Date.parse(value.replace(/^10000-/, '+010000-') + '+08:00')
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > lastTime ||
    beijingTime(ms).split('T')[0] !== value.split('T')[0]) throw invalid()
  return ms
}

function micros(value) {
  const [whole, fraction = ''] = amount(value).split('.')
  return BigInt(whole + fraction.padEnd(6, '0'))
}

export function salePayload(item, values, now = Date.now()) {
  if (item?.source !== 'local' || !Number.isSafeInteger(item.version) ||
    item.version < 0 || item.version >= Number.MAX_SAFE_INTEGER) throw new Problem('conflict')
  const data = { productId: validId(item.id), version: item.version, sale: null }
  if (values === null) return data
  const { price } = values
  if (micros(price) >= micros(item.price)) throw new SaleIssue(invalidPrice())
  const startsAt = parseTime(values.startsAt)
  const endsAt = parseTime(values.endsAt)
  if (endsAt <= startsAt) throw new SaleIssue('结束时间必须晚于开始时间。')
  if (endsAt <= now) throw new SaleIssue('结束时间必须晚于当前时间。')
  return { ...data, sale: { price, startsAt, endsAt } }
}

export function stopsSale(item, price, now = Date.now()) {
  return item?.source === 'local' && item.sale?.endsAt > now && micros(item.price) !== micros(price)
}

export function saleStatus(sale, now = Date.now()) {
  if (!sale) return '未设置'
  if (now < sale.startsAt) return '未开始'
  return now < sale.endsAt ? '进行中' : '已结束'
}

const indicators = new WeakMap()
let timer
let deadline = Infinity

function refreshIndicators() {
  deadline = Infinity
  for (const node of document.querySelectorAll('[data-sale-status]')) indicators.get(node)?.()
}

function indicator(sale, summary = false) {
  if (!sale) return badge('未设置')
  const node = el(summary ? 'small' : 'span', { 'data-sale-status': true })
  const update = () => {
    const now = Date.now()
    const status = saleStatus(sale, now)
    const active = status === '进行中'
    node.textContent = (summary ? '活动价 ' + money(sale.price) + ' · ' : '') + status
    node.className = summary ? (active ? 'sale-current' : 'muted') : (active ? 'badge mint' : 'badge')
    const next = now < sale.startsAt ? sale.startsAt : sale.endsAt
    if (next <= now || next >= deadline || typeof window === 'undefined') return
    deadline = next
    clearTimeout(timer)
    timer = setTimeout(refreshIndicators, Math.min(next - now, 2147483647))
  }
  indicators.set(node, update)
  update()
  return node
}

export function saleSummary(item) {
  return item.source === 'local' && item.sale ? indicator(item.sale, true) : null
}

function trackChanges(target) {
  const value = (input) => input.type === 'checkbox' ? input.checked : input.value
  const fields = Array.from(target.elements).filter((input) => input.name)
  const initial = fields.map(value)
  return () => fields.some((input, index) => value(input) !== initial[index])
}

export function saleEditor(ctx, item, product) {
  const { sale } = item
  const productChanged = trackChanges(product)
  const dates = { type: 'datetime-local', required: true, min: beijingTime(0), step: 'any' }
  const floor = micros(item.price) === retailMicros
  const start = sale ? sale.startsAt : Math.floor(Date.now() / 60000) * 60000
  const cancel = button('取消活动价', null, () => perform(editor, (target) => save(target, true)), 'danger')
  const editor = form(
    'sale',
    save,
    field('活动单价', 'price', { ...priceAttrs, value: sale?.price, 'aria-label': '活动单价' },
      floor ? '零售价已是最低价 ' + retailMinimum + ' USDT。请先调高并保存零售价。'
        : '须低于零售价 ' + money(item.price) + '，最低 ' + retailMinimum + ' USDT，最多六位小数。'),
    div(
      'duo',
      field('开始时间（北京时间）', 'startsAt', { ...dates, value: beijingTime(start) }),
      field('结束时间（北京时间）', 'endsAt', { ...dates, value: beijingTime(sale?.endsAt) }),
    ),
    div('tight',
      hint('按下单时间计价，从开始时刻生效，到结束时刻即失效。已创建的订单价格不变。'),
      hint('活动价与阶梯价取较低价。买家还可使用优惠券或会员码，二选一。'),
    ),
    row(submit('保存活动价'), sale && cancel),
  )
  if (floor || ctx.demo) editor.querySelector('fieldset').disabled = true

  async function save(target, remove = false) {
    if (ctx.demo) throw new Problem('demo_only')
    if (control(product, 'codes')?.readOnly) throw new Problem('file_pending')
    let data
    try {
      data = salePayload(item, remove ? null : {
        price: read(target, 'price'),
        startsAt: read(target, 'startsAt'),
        endsAt: read(target, 'endsAt'),
      })
    } catch (error) {
      if (error instanceof SaleIssue) return fieldError(target, error.message)
      if (error.code === 'invalid_amount') return fieldError(target, invalidPrice())
      throw error
    }
    const discard = productChanged() ? '继续会放弃上方尚未保存的商品资料和库存修改。' : ''
    if (remove) {
      const detail = '取消后，新订单不再使用 ' + money(sale.price) + ' 的活动价。已创建的订单价格不变。' + discard
      if (!(await decision('取消这款商品的活动价？', detail, '确认取消活动价'))) return
    } else if (discard && !(await decision('仅保存活动价？', discard, '仅保存活动价'))) return
    if (!target.isConnected) return
    const group = product.querySelector('fieldset')
    group.disabled = true
    try {
      await api('/sale', data)
      await ctx.sync('products/' + data.productId, remove ? '活动价已取消' : '活动价已保存')
    } catch (error) {
      if (error.status === 409 || error.code === 'uncertain') ctx.invalidate?.()
      if (error.status === 409) return fieldError(target, '商品已变更，活动设置未保存。请刷新后重新核对。')
      if (error.status === 400) return fieldError(target, '请核对活动单价和北京时间，结束时间必须晚于当前时间。')
      throw error
    } finally {
      group.disabled = false
    }
  }

  const view = panel(heading('限时活动价', indicator(sale)), editor)
  return {
    view,
    changed: trackChanges(editor),
    focus() {
      view.scrollIntoView({ block: 'start' })
      control(editor, 'price').focus({ preventScroll: true })
    },
  }
}
