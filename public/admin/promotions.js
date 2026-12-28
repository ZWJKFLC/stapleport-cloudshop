import { api } from './api.js'
import { amount, money, Problem, retailMinimum, retailMicros } from './values.js'
import {
  badge,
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
  toggle,
} from './ui.js'

const productTitle = (p) => [p.name, p.variant, money(p.price), p.id.slice(-6)].filter(Boolean).join(' · ')
const productChoices = (items) => items.map((p) => [p.id, productTitle(p)])
const reduction = (item) => '减 ' + (item.percent ? item.percent + '%' : money(item.discount))
const micros = (value) => {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(6, '0'))
}

export function disabledTiers(tiers = [], price, maxQuantity) {
  return tiers.filter((t) => t.quantity > maxQuantity || micros(t.price) >= micros(price))
}

export function localTime(value) {
  if (value == null) return ''
  const local = new Date(value - new Date(value).getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, -1).replace(/0+$/, '').replace(/\.$/, '').replace(/:00$/, '')
}

export function couponStatus(item, now) {
  if (!item.active) return '已停用'
  if (item.endsAt != null && now >= item.endsAt) return '已结束'
  if (item.startsAt != null && now < item.startsAt) return '未开始'
  return item.used >= item.limit ? '已用完' : '已启用'
}

function validity(item) {
  if (item.startsAt == null && item.endsAt == null) return ''
  const start = localTime(item.startsAt).replace('T', ' ') || '即刻'
  const end = localTime(item.endsAt).replace('T', ' ') || '长期有效'
  return start + ' 至 ' + end
}

function couponEditor(ctx, products) {
  const editorTitle = el('h2', {}, '创建优惠券')
  const fixed = div('', field('每单减免', 'discount', priceAttrs))
  const percent = div(
    '',
    field(
      '减免比例',
      'percent',
      { ...priceAttrs, maxlength: 5, suffix: '%', placeholder: '10' },
      '填 10 表示减 10%，最多两位小数。',
    ),
  )
  const editor = form(
    'coupon',
    async (target) => {
      const code = read(target, 'code').toUpperCase()
      const current = ctx.data.coupons.find((item) => item.code === code)
      const limit = Number(read(target, 'limit'))
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 999999 || limit < (current?.used || 0))
        throw new Problem('invalid_limit')
      const data = { code, limit, active: checked(target, 'active') }
      if (read(target, 'kind') === 'percent') {
        data.percent = read(target, 'percent')
        if (!/^(0|[1-9]\d?)(?:\.\d{1,2})?$/.test(data.percent) || Number(data.percent) === 0)
          return fieldError(target, '减免比例须在 0.01% 至 99.99% 之间，最多两位小数。')
      } else data.discount = amount(read(target, 'discount'), 'discount')
      const minimum = read(target, 'minimum')
      if (minimum) {
        if (!/^(0|[1-9]\d{0,7})(?:\.\d{1,6})?$/.test(minimum) || micros(minimum) > 10000000000000n)
          return fieldError(target, '消费门槛最多 10,000,000 USDT，支持六位小数。')
        data.minimum = minimum
      }
      const product = read(target, 'productId')
      if (product) data.productId = product
      for (const key of ['startsAt', 'endsAt']) {
        const value = read(target, key)
        if (!value) continue
        const ms = value === localTime(current?.[key]) ? current[key] : new Date(value).getTime()
        if (!Number.isFinite(ms) || ms < 0 || ms > 253402300799999 || localTime(ms).slice(0, 16) !== value.slice(0, 16))
          return fieldError(target, '请按本地时间填写有效的起止日期。')
        data[key] = ms
      }
      if (data.startsAt != null && data.endsAt != null && data.startsAt >= data.endsAt)
        return fieldError(target, '结束时间应晚于开始时间。')
      if (current) {
        const summary = [
          code + (data.active ? ' 启用' : ' 停用'),
          product ? products.get(product) : '全部商品',
          minimum && '满 ' + money(minimum),
          reduction(data),
          '共 ' + limit + ' 次',
          validity(data),
        ].filter(Boolean)
        if (!(await decision('更新已有优惠券？', summary.join(' · '), '确认更新'))) return
      }
      await api('/coupon', data)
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
    field('适用商品', 'productId', { choices: [['', '全部商品'], ...products] }),
    field('优惠方式', 'kind', { choices: [['fixed', '固定金额'], ['percent', '按比例减免']], onchange: switchKind }),
    fixed,
    percent,
    field('消费门槛', 'minimum', { ...priceAttrs, required: false, placeholder: '不限' }, '按阶梯价结算后的小计判断。'),
    field('可用总次数', 'limit', { required: true, type: 'number', value: 1, min: 1, max: 999999, step: 1 }),
    field('开始时间', 'startsAt', { type: 'datetime-local', step: 'any' }),
    field('结束时间', 'endsAt', { type: 'datetime-local', step: 'any' }, '使用本地时间，留空不限。到结束时间即失效。'),
    toggle('启用优惠券', 'active', true),
    row(submit('保存优惠券'), button('重置', null, () => edit(), 'quiet')),
  )
  function switchKind() {
    const relative = read(editor, 'kind') === 'percent'
    fixed.hidden = control(editor, 'discount').disabled = relative
    percent.hidden = control(editor, 'percent').disabled = !relative
  }
  function edit(item) {
    editorTitle.textContent = item ? '编辑优惠券' : '创建优惠券'
    editor.querySelector('[role=alert]').replaceChildren()
    control(editor, 'code').readOnly = !!item
    for (const name of ['code', 'discount', 'percent', 'productId', 'minimum'])
      control(editor, name).value = item?.[name] ?? ''
    for (const name of ['startsAt', 'endsAt']) control(editor, name).value = localTime(item?.[name])
    control(editor, 'kind').value = item?.percent ? 'percent' : 'fixed'
    control(editor, 'limit').value = item?.limit ?? 1
    control(editor, 'active').checked = item?.active ?? true
    switchKind()
    editorTitle.scrollIntoView({ block: 'center' })
    control(editor, item ? 'kind' : 'code').focus()
  }
  switchKind()
  return { view: panel(editorTitle, editor), edit }
}

export function tierSchedule(base, values) {
  let last = micros(amount(base))
  const tiers = []
  for (const [index, value] of values.entries()) {
    if (!value) continue
    const quantity = index + 2
    const price = micros(amount(value, 'discount'))
    if (quantity > 10 || price >= last || price * BigInt(quantity) < retailMicros) throw new Problem('invalid_coupon')
    tiers.push({ quantity, price: value })
    last = price
  }
  return tiers
}

function tiersPage(ctx) {
  const items = ctx.data.products.filter((p) => p.source === 'local' && p.maxQuantity > 1)
  const title = titleBar(
    '数量阶梯价',
    '达到指定件数时，整单每份都用该档单价，可再使用一个优惠码。',
    promotionTabs('tiers'),
  )
  const selected = ctx.params?.get('product')
  const item = selected ? items.find((p) => p.id === selected) : items[0]
  if (!item) {
    const action = items.length ? link('选择其他商品', '#coupons/tiers') : link('管理商品', '#products')
    const reason = selected ? '该商品暂不支持阶梯价' : '暂无可设置的商品'
    return stack(title, panel(empty('box', reason, '请将自有库存商品的每单限购设为两件或以上。', action)))
  }
  const configured = items.filter((p) => p.tiers?.length)
  const path = (id) => 'coupons/tiers?product=' + id
  const inputs = Array.from({ length: item.maxQuantity - 1 }, (_, index) => {
    const qty = index + 2
    return field('满 ' + qty + ' 件单价', 'tier' + qty, {
      ...priceAttrs,
      required: false,
      placeholder: '不设置',
      value: item.tiers?.find((tier) => tier.quantity === qty)?.price,
    })
  })
  const editor = form(
    'tiers',
    async (target) => {
      let tiers
      try {
        tiers = tierSchedule(item.price, inputs.map((_, i) => read(target, 'tier' + (i + 2))))
      } catch {
        return fieldError(target, '单价应随件数递减，最多六位小数。每档按起购件数计算的合计须满 ' + retailMinimum + ' USDT。')
      }
      if (!tiers.length && !item.tiers?.length) return fieldError(target, '请至少填写一档单价。')
      if (item.tiers?.length) {
        const detail = tiers.length ? tierText(tiers) : '停用全部阶梯价，恢复按标价销售。'
        if (!(await decision('更新数量阶梯价？', productTitle(item) + ' · ' + detail, '确认更新'))) return
      }
      await api('/tiers', { productId: item.id, tiers })
      await ctx.sync(path(item.id), tiers.length ? '阶梯价已更新' : '阶梯价已停用')
    },
    field('自有库存商品', 'productId', {
      value: item.id,
      choices: productChoices(items),
      onchange: (event) => ctx.go(path(event.target.value)),
    }),
    hint('原价 ' + money(item.price) + '。只填需要的档位，件数越多，单价越低。'),
    div('duo', inputs),
    hint('留空的档位将停用。每档起购总价至少 ' + retailMinimum + ' USDT。'),
    row(submit('保存阶梯价')),
  )
  return stack(
    title,
    div(
      'split',
      panel(heading('设置阶梯价'), editor),
      panel(
        heading('已设置商品', badge(configured.length)),
        configured.length
          ? div('records', configured.map((p) => div(
              'tight record',
              label(productTitle(p)),
              hint(tierText(p.tiers)),
              row(link('编辑', '#' + path(p.id), 'edit', 'button compact')),
            )))
          : empty('coupon', '暂无阶梯价', '保存后买家可以在商品页查看。'),
      ),
    ),
  )
}

const tierText = (tiers) => tiers.map((t) => '满 ' + t.quantity + ' 件每份 ' + money(t.price)).join(' · ')

function promotionTabs(current = '') {
  const paths = [['', '优惠券'], ['tiers', '数量阶梯价'], ['loyalty', '会员折扣']]
  return el(
    'nav',
    { class: 'filters-nav', 'aria-label': '优惠管理' },
    paths.map(([id, title]) =>
      el('a', { href: id ? '#coupons/' + id : '#coupons', 'aria-current': id === current ? 'page' : null }, title),
    ),
  )
}

export function couponsPage(ctx, id) {
  if (id === 'tiers') return tiersPage(ctx)
  if (id === 'loyalty') return import('./loyalty.js').then(({ loyaltyPage }) => loyaltyPage(ctx, promotionTabs(id)))
  const { coupons, products } = ctx.data
  const names = new Map(productChoices(products))
  const { view, edit } = couponEditor(ctx, names)
  const now = Date.now()
  const records = coupons.map((item) => {
    const status = couponStatus(item, now)
    return div(
      'spread record',
      div(
        'tight',
        row(code(item.code), badge(status, status === '已启用' ? 'mint' : '')),
        label((item.minimum ? '满 ' + money(item.minimum) + ' ' : '') + reduction(item)),
        hint(item.productId ? names.get(item.productId) ?? item.productId : '全部商品'),
        validity(item) && hint(validity(item)),
        hint('已用 ' + item.used + ' / ' + item.limit + ' 次'),
      ),
      row(
        button('复制', 'copy', () => copy(item.code), 'compact quiet'),
        button('编辑', 'edit', () => edit(item), 'compact'),
      ),
    )
  })
  return stack(
    titleBar('优惠券', '每单可用一个优惠码，优惠后实付至少 ' + retailMinimum + ' USDT。', promotionTabs()),
    div(
      'duo align-top',
      view,
      panel(
        heading('全部优惠券', badge(coupons.length)),
        coupons.length ? div('records', records) : empty('coupon', '暂无优惠券', '创建后可复制优惠码发给买家。'),
        hint('已用次数含待付款订单。未收到款项的订单确认过期后释放次数。'),
      ),
    ),
  )
}
