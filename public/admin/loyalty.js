import { api } from './api.js'
import { money, Problem, retailMinimum } from './values.js'
import {
  badge,
  button,
  checked,
  control,
  decision,
  div,
  el,
  field,
  fieldError,
  form,
  heading,
  hint,
  label,
  panel,
  priceAttrs,
  read,
  row,
  stack,
  submit,
  titleBar,
  toggle,
} from './ui.js'

const firstLevel = { name: '普通会员', minimum: '1', percent: '5' }
const isCount = (n) => Number.isSafeInteger(n) && n >= 0
const maxLevels = 5

function units(value, format, places) {
  if (typeof value !== 'string' || !format.test(value)) return 0n
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(places, '0'))
}

export function loyaltyPayload({ active, version, levels }) {
  if (typeof active !== 'boolean' || !isCount(version)) throw new Error('请刷新后再设置会员折扣。')
  if (!Array.isArray(levels) || !levels.length || levels.length > maxLevels)
    throw new Error('请设置 1 至 5 个会员等级。')
  const names = new Set()
  let spent = 0n
  let discount = 0n
  const rules = levels.map((level, index) => {
    const prefix = '第 ' + (index + 1) + ' 级'
    const name = typeof level?.name === 'string' ? level.name.trim() : ''
    if (!name || name.length > 32 || /[\x00-\x1f\x7f\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(name))
      throw new Error(prefix + '名称需为 1 至 32 个字，限单行。')
    if (names.has(name)) throw new Error(prefix + '名称与其他等级重复。')
    names.add(name)
    const { minimum, percent } = level
    if (!index && minimum !== '1') throw new Error('首级门槛固定为 1 USDT。')
    const threshold = units(minimum, /^(0|[1-9]\d{0,7})(?:\.\d{1,6})?$/, 6)
    const reduction = units(percent, /^(0|[1-9]\d?)(?:\.\d{1,2})?$/, 2)
    if (!threshold || threshold > 10000000000000n)
      throw new Error(prefix + '门槛最高 10,000,000 USDT，最多六位小数。')
    if (threshold <= spent) throw new Error(prefix + '累计实付门槛应高于上一级。')
    if (!reduction) throw new Error(prefix + '减免比例须在 0.01% 至 99.99% 之间，最多两位小数。')
    if (reduction <= discount) throw new Error(prefix + '减免比例应高于上一级。')
    spent = threshold
    discount = reduction
    return { name, minimum, percent }
  })
  return { active, version, levels: rules }
}

function settings(data) {
  if (!isCount(data.issued) || !isCount(data.repeatOrders)) throw new Problem('unavailable')
  try {
    const empty = data.active === false && Array.isArray(data.levels) && !data.levels.length
    return loyaltyPayload({ ...data, levels: empty ? [firstLevel] : data.levels })
  } catch {
    throw new Problem('unavailable')
  }
}

function overview({ issued, repeatOrders }) {
  return panel(
    heading('领取与复购'),
    el(
      'dl',
      { class: 'loyalty-stats' },
      div('', el('dt', {}, '已领会员码'), el('dd', {}, issued)),
      div('', el('dt', {}, '复购订单'), el('dd', {}, repeatOrders)),
    ),
    div(
      'tight',
      label('首次领取'),
      hint('首单交付后，买家可在查单期内主动领取以 VIP- 开头的会员码。该单实付金额计入累计实付。'),
    ),
    div(
      'tight',
      label('复购升级'),
      hint('买家在优惠码栏填写同一个会员码。订单交付后，系统累计本次实付，达到下一档门槛即自动升级。'),
    ),
    div(
      'tight',
      label('适用范围'),
      hint('支持本店自动发卡和人工交付商品的单品订单，以及自有自动发卡商品合单。上游商品和分销订单不参与。'),
      hint('初次领卡须单笔实付满 1 USDT。先算阶梯价，再按会员等级减免。每单限用一个码，实付至少 ' + retailMinimum + ' USDT。'),
    ),
    div(
      'tight',
      label('会员码保管'),
      hint('持码即可享受对应折扣。会员码不用于登录或存放余额，后台无法查看完整码。请提醒买家自行保管。'),
    ),
  )
}

function confirmChanges(previous, data) {
  const closing = previous.active && !data.active
  const title = data.active ? (previous.active ? '更新会员折扣？' : '启用会员折扣？')
    : closing ? '关闭会员折扣？' : '保存会员等级？'
  const impact = data.active
    ? '买家可领取和使用会员码。新规则适用于后续订单，已下单的金额不变。'
    : '买家将无法领取和使用会员码。保留以下等级设置，已下单的金额不变。'
  const preview = data.levels.map((level) => div(
    'record spread',
    label(level.name),
    '满 ' + money(level.minimum) + ' 减 ' + level.percent + '%',
  ))
  return decision(title, stack(impact, div('records', preview)), closing ? '确认关闭' : '确认保存', closing)
}

function editor(ctx, previous) {
  const entries = div('loyalty-levels stack')
  const number = badge('')
  const add = button('添加等级', 'plus', () => draw([...draft(), {}], size + 1), 'compact')
  const save = submit('保存设置', null)
  let size
  const target = form(
    'loyalty',
    async () => {
      let data
      try {
        data = loyaltyPayload({ active: checked(target, 'active'), version: previous.version, levels: draft() })
      } catch (error) {
        return fieldError(target, error.message)
      }
      if (!(await confirmChanges(previous, data))) return
      try {
        const result = await api('/loyalty', data)
        if (!isCount(result.version) || result.version <= data.version) throw new Problem('uncertain')
      } catch (error) {
        if (error.status === 409)
          return fieldError(target, '会员折扣已在其他页面更改。本次设置未保存，请刷新核对后再操作。')
        throw error
      }
      await ctx.sync('coupons/loyalty', data.active ? '会员折扣已生效' : '等级已保存，会员折扣已关闭')
    },
    toggle('启用会员折扣', 'active', previous.active, '确认保存后生效。关闭会暂停领取和使用会员码，保留等级设置。'),
    div(
      'tight',
      label('会员等级'),
      hint('首级固定满 1 USDT。累计实付门槛和减免比例须逐级提高，填 5 表示减免 5%。'),
    ),
    entries,
    div('spread', row(add, number), save),
  )

  function draft() {
    return Array.from({ length: size }, (_, index) => ({
      name: read(target, 'name' + (index + 1)),
      minimum: read(target, 'minimum' + (index + 1)),
      percent: read(target, 'percent' + (index + 1)),
    }))
  }

  function draw(levels, focus) {
    size = levels.length
    number.textContent = size + ' / ' + maxLevels
    add.disabled = size === maxLevels
    entries.replaceChildren(...levels.map((level, index) => {
      const n = index + 1
      const remove = () => draw(draft().filter((_, i) => i !== index), Math.min(n, size - 1))
      return el(
        'div',
        { class: 'loyalty-level', role: 'group', 'aria-label': '第 ' + n + ' 级' },
        div('spread', label('第 ' + n + ' 级'), index > 0 && button('移除', 'close', remove, 'compact quiet')),
        div(
          'loyalty-fields',
          field('等级名称', 'name' + n, { required: true, maxlength: 32, value: level.name }),
          field('累计实付满', 'minimum' + n, {
            ...priceAttrs, readonly: index === 0, required: index !== 0, placeholder: '门槛金额', value: level.minimum,
          }),
          field('减免比例', 'percent' + n, {
            ...priceAttrs, suffix: '%', placeholder: '比例', value: level.percent,
          }),
        ),
      )
    }))
    if (focus) control(target, 'name' + focus).focus()
  }

  function action() {
    save.textContent = checked(target, 'active') ? (previous.active ? '保存设置' : '启用并保存')
      : previous.active ? '关闭并保存' : '保存等级'
  }
  draw(previous.levels)
  control(target, 'active').addEventListener('change', action)
  action()
  return panel(heading('回购优惠码', previous.active ? badge('当前已启用', 'mint') : badge('当前未启用')), target)
}

export async function loyaltyPage(ctx, tabs) {
  const data = await api('/loyalty')
  const current = settings(data)
  return stack(
    titleBar('会员折扣', '按已交付订单的累计实付金额，为回购顾客提供分级折扣。', tabs),
    div('split', editor(ctx, current), overview(data)),
  )
}
