import { api } from './api.js'
import { money, Problem, timestamp } from './values.js'
import {
  act, badge, button, checked, control, copy, decision, div, el, empty, field, fieldError, fold,
  form, heading, hint, label, link, panel, read, row, stack, submit, titleBar, toggle,
} from './ui.js'
import { downloadButton, validSource } from './referrals-csv.js'

const limit = 100
const path = 'dealers/referrals'
const attribution = '仅记录同一标签页内最近一次格式有效的推广链接，24 小时内下单可计入。关闭标签页、清除数据或使用隐私模式可能丢失记录。'
const rate = /^(?:0|[1-9]\d?)(?:\.\d{1,2})?$/
const count = (value) => Number.isSafeInteger(value) && value >= 0
const amount = (value) => typeof value === 'string' && /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)
const listed = (item) => item?.active === true && typeof item.id === 'string' && /^p_[a-f0-9]{32}$/.test(item.id)
const nameKey = (name) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

export function referralPayload({ name, percent, active }, source = null) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 48 ||
    /[\x00-\x1f\x7f\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(name))
    throw new Error('渠道名称限 1 至 48 个字，请使用单行文字。')
  if (typeof percent !== 'string' || !rate.test(percent))
    throw new Error('佣金比例可填 0 至 99.99，最多两位小数。')
  if (typeof active !== 'boolean' || (source &&
    (!validSource(source.id) || !count(source.version) || !source.version)))
    throw new Error('渠道资料已失效，请刷新后重试。')
  const data = { name: name.trim(), percent, active }
  if (source) return { ...data, id: source.id, version: source.version }
  return data
}

function checkedSources(sources) {
  if (!Array.isArray(sources) || sources.length > limit) throw new Problem('unavailable')
  const seen = new Set()
  for (const item of sources) {
    try {
      referralPayload(item, item)
    } catch {
      throw new Problem('unavailable')
    }
    if (seen.has(item.id) || !count(item.orders) || !count(item.delivered) || item.delivered > item.orders ||
      !amount(item.amount) || !amount(item.estimate) || !count(item.createdAt))
      throw new Problem('unavailable')
    seen.add(item.id)
  }
  return sources
}

export function referralUrl(sources, products, source, product = '') {
  if (!validSource(source) || !sources.some((item) => item.id === source && item.active === true))
    throw new Problem('bad_request')
  if (product !== '' && !products.some((item) => listed(item) && item.id === product))
    throw new Problem('bad_request')
  const url = new URL(product ? '/p/' + product : '/', location.origin)
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== location.origin)
    throw new Problem('bad_request')
  url.hash = 'ref=' + source
  return url.href
}

function productName(item) {
  const parts = item.name.split(' · ')
  const options = [item.group, item.variant].filter((value) => value && !parts.includes(value))
  return [item.name, ...options].join(' · ')
}

function linkBuilder(ctx, sources) {
  const active = sources.filter((item) => item.active)
  if (!active.length) return null
  const products = ctx.data.products.filter(listed)
  const selected = active.find((item) => item.id === ctx.receipt?.referral) ?? active[0]
  const source = field('推广渠道', 'source', {
    value: selected.id,
    choices: active.map((item) => [item.id, item.name + ' · ' + item.percent + '%']),
  })
  const product = field('推广页面', 'product', {
    value: '',
    choices: [['', '店铺首页'], ...products.map((item) => [item.id, productName(item)])],
  })
  const channel = source.querySelector('select')
  const page = product.querySelector('select')
  const output = el('textarea', {
    id: 'referral-url', class: 'mono', readonly: true, rows: 3, spellcheck: 'false', 'aria-label': '推广链接',
    onfocus: (event) => event.target.select(),
  })
  function update() {
    output.value = ''
    output.value = referralUrl(active, products, channel.value, page.value)
  }
  const duplicate = button('复制', 'copy', () => {
    update()
    output.select()
    return copy(output.value)
  }, 'primary')
  channel.addEventListener('change', update)
  page.addEventListener('change', update)
  update()
  return panel(
    heading('生成推广链接', badge(active.length + ' 个渠道启用中', 'mint')),
    div('referral-links', source, product, div('copy-line', output, duplicate)),
    hint(attribution),
  )
}

async function save(ctx, data, close) {
  if (ctx.demo) throw new Problem('demo_only')
  const result = await api('/referrals', data)
  if (!validSource(result.id) || !count(result.version) || result.version <= (data.version ?? 0) ||
    (data.id && result.id !== data.id))
    throw new Problem('uncertain')
  close?.()
  const notice = data.id ? '推广渠道已更新' : '推广渠道已创建'
  await ctx.sync(path, notice, { referral: result.id })
}

function editor(ctx, sources) {
  const dialog = el('dialog', { 'aria-labelledby': 'referral-title' })
  const close = () => dialog.close()
  function open(source) {
    if (ctx.demo) return
    const target = form(
      'referral-source',
      async () => {
        let data
        try {
          data = referralPayload({
            name: read(target, 'name'), percent: read(target, 'percent'), active: checked(target, 'active'),
          }, source)
        } catch (error) {
          return fieldError(target, error.message)
        }
        if (sources.some((item) => item.id !== data.id && nameKey(item.name) === nameKey(data.name)))
          return fieldError(target, '已有同名渠道，请换一个名称。')
        try {
          await save(ctx, data, close)
        } catch (error) {
          if (error.code === 'shop_limit') return fieldError(target, '最多可建 100 个渠道，请编辑已有渠道。')
          if (error.status === 409)
            return fieldError(target, '名称重复或渠道已在其他页面更改。本次未保存，请刷新后核对。')
          throw error
        }
      },
      el('h2', { id: 'referral-title' }, source ? '编辑推广渠道' : '新增推广渠道'),
      field('渠道名称', 'name', {
        value: source?.name ?? '', required: true, maxlength: 48, placeholder: '如「社群周刊」',
      }),
      field('预计佣金比例', 'percent', {
        value: source?.percent ?? '0', inputmode: 'decimal', maxlength: 16, required: true, suffix: '%',
      }, '填 0 只追踪来源。比例最高 99.99%，最多两位小数。'),
      toggle('启用渠道', 'active', source?.active ?? true, '停用后不再计入新订单，历史订单保留原比例。'),
      div('row end', button('取消', null, close), submit(source ? '保存修改' : '创建渠道')),
    )
    dialog.replaceChildren(target)
    dialog.showModal()
    control(target, 'name').focus()
  }
  return { dialog, open }
}

function switchChannel(ctx, source) {
  const action = source.active ? '停用' : '启用'
  const note = source.active
    ? '停用后，新订单不再计入该渠道。历史订单仍按下单时的比例统计。'
    : '已有推广链接将重新生效，新订单按 ' + source.percent + '% 估算佣金。'
  return act(action, source.active ? 'pause' : 'run', async () => {
    if (!await decision(action + '推广渠道？', stack(label(source.name), note), '确认' + action, source.active)) return
    await save(ctx, referralPayload({ ...source, active: !source.active }, source))
  }, 'compact')
}

function stat(title, value) {
  return div('', el('dt', {}, title), el('dd', {}, value))
}

function record(ctx, source, edit) {
  const status = source.active ? badge('启用中', 'mint') : badge('已停用')
  return div(
    'record referral-record',
    div(
      'spread',
      row(el('h3', {}, source.name), status, hint('当前比例 ' + source.percent + '%')),
      !ctx.demo && row(button('编辑', 'edit', () => edit(source), 'compact'), switchChannel(ctx, source)),
    ),
    el(
      'dl',
      { class: 'referral-stats' },
      stat('累计订单', source.orders),
      stat('已交付订单', source.delivered),
      stat('已交付金额 (USDT)', money(source.amount, '')),
      stat('预计佣金 (USDT)', money(source.estimate, '')),
    ),
    div('spread', hint('创建于 ' + timestamp(source.createdAt)), source.orders > 0 && downloadButton(ctx, source)),
  )
}

export async function referralsPage(ctx) {
  const sources = checkedSources((await api('/referrals')).sources)
  const { dialog, open } = editor(ctx, sources)
  const add = !ctx.demo && sources.length < limit && button('新增渠道', 'plus', () => open(), 'primary')
  const links = linkBuilder(ctx, sources)
  return stack(
    row(link('返回分销授权', '#dealers', 'back', 'text-link referral-back')),
    titleBar('推广渠道', '按链接来源估算佣金。系统不会自动结算或转账。', add),
    links,
    panel(
      heading('渠道对账', badge(sources.length + ' / ' + limit)),
      div(
        'tight',
        !links && hint(attribution),
        hint('推广链接可被转发或人为指定。来源和预计佣金仅供核对，不能作为付款凭证。'),
        fold('统计和导出说明',
          hint('统计本店零售和已授权的上游代售订单，排除分销商预存和店间批发。'),
          hint('只按已交付订单的优惠后应付金额计算，溢付不计入。按下单时的比例逐笔估算佣金，向下取到小数点后 6 位，再汇总。0% 适合只追踪渠道。'),
          hint('CSV 包含全部订单状态，未交付订单的预计佣金为 0。每批最多 500 笔，按导出时的数据读取。'),
        ),
      ),
      sources.length === limit && hint('已达到 100 个渠道上限，仍可编辑或停用已有渠道。'),
      sources.length > 0 && !links && hint('启用渠道后即可生成推广链接。'),
      sources.length
        ? div('records', sources.map((source) => record(ctx, source, open)))
        : empty('link', '还没有推广渠道', ctx.demo ? '演示店只读。' : '新增渠道后，可以复制店铺或已上架商品的推广链接。'),
    ),
    dialog,
  )
}
