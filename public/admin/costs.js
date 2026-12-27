import { api } from './api.js'
import { productName } from './margin.js'
import { money, Problem } from './values.js'
import {
  act, badge, button, decision, div, el, empty, field, fieldError, form, heading,
  hint, label, link, panel, row, submit, toast,
} from './ui.js'

const limit = 50
const pageSize = 8
const invalidAmount = '成本须为 0 至 1,000,000 USDT，最多 6 位小数。'
const versionOK = (value) => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER

export function costAmount(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text) return null
  if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,6})?$/.test(text)) return undefined
  const [whole, fraction = ''] = text.split('.')
  if (BigInt(whole + fraction.padEnd(6, '0')) > 1_000_000_000_000n) return undefined
  const decimals = fraction.replace(/0+$/, '')
  return decimals ? whole + '.' + decimals : whole
}

export function costProducts(items) {
  if (!Array.isArray(items)) throw new Problem('unavailable')
  const ids = new Set()
  return items.map((p) => {
    if (
      typeof p?.id !== 'string' || !/^p_[a-f0-9]{32}$/.test(p.id) || ids.has(p.id) ||
      !versionOK(p.version) || !versionOK(p.productVersion) || typeof p.name !== 'string' ||
      (p.unitCost !== null && costAmount(p.unitCost) == null)
    ) throw new Problem('unavailable')
    ids.add(p.id)
    return { ...p, unitCost: p.unitCost === null ? null : costAmount(p.unitCost) }
  })
}

export function costPlan(products, drafts) {
  const items = []
  const invalid = []
  for (const { id, version, productVersion, unitCost } of products) {
    if (!drafts.has(id)) continue
    const next = costAmount(drafts.get(id))
    if (next === undefined) invalid.push(id)
    else if (next !== unitCost) items.push({ id, version, productVersion, unitCost: next })
  }
  const count = items.length + invalid.length
  return { items, invalid, count, ready: count > 0 && count <= limit && !invalid.length }
}

function editor(ctx, products, close, reload) {
  if (!products.length) return panel(
    heading('本店成本', button('关闭', 'close', close, 'compact')),
    empty('box', '暂无本店商品', '可为自有库存和人工交付商品设置成本。', link('前往商品库存', '#products', 'box')),
  )
  const drafts = new Map()
  let page = 0
  let stale = false
  let query = ''
  let filter = 'all'
  const search = field('搜索商品', 'costSearch', {
    type: 'search', maxlength: 128, placeholder: '名称、分类、规格、ID',
    oninput(event) {
      query = event.target.value.trim().toLowerCase()
      show(0)
    },
    onkeydown(event) {
      if (event.key === 'Enter') event.preventDefault()
    },
  })
  const choices = [['all', '全部商品'], ['missing', '未设置成本'], ['changed', '已修改']]
  const scope = field('成本状态', 'costFilter', {
    choices,
    onchange(event) {
      filter = event.target.value
      show(0)
    },
  })
  const list = div('records')
  const pagination = div('spread')
  const note = el('small', { class: 'muted', role: 'status' })
  const save = submit('保存成本')
  const retry = act('重新读取', 'refresh', async () => {
    if (await discard()) await reload()
  })
  retry.hidden = true
  const cancel = act('取消', null, async () => {
    if (await discard()) close()
  }, 'quiet')
  const target = form(
    'report-costs',
    commit,
    heading('本店成本', badge('单件 · USDT')),
    div('tight',
      hint('只影响保存后创建的新订单。上游商品自动采用下单时的报价。'),
      hint('留空表示未设置，零成本请填 0。每次最多保存 50 款，包含其他页的修改。'),
    ),
    div('margin-cost-search', search, scope),
    list,
    pagination,
    div('spread margin-cost-actions', note, row(cancel, retry, save)),
  )

  function discard() {
    if (!costPlan(products, drafts).count) return true
    return decision('放弃未保存的成本？', '本次修改尚未保存，放弃后将恢复已保存的数值。', '放弃修改')
  }

  function update() {
    const { ready, count, invalid } = costPlan(products, drafts)
    save.disabled = ctx.demo || !ready || stale
    save.hidden = stale
    note.textContent = ctx.demo ? '演示店只读' : '已修改 ' + count + ' / ' + limit + ' 款' +
      (invalid.length ? ' · ' + invalid.length + ' 款金额有误' : count > limit ? ' · 请减少修改项' : '')
    if (!stale) target.querySelector('[role=alert]').replaceChildren()
  }

  function costRow(p) {
    const name = productName(p)
    const status = el('small')
    const input = el('input', {
      type: 'text', name: 'unitCost', inputmode: 'decimal', autocomplete: 'off',
      'data-product-id': p.id, 'aria-label': name + ' 单件成本 (USDT)',
      'aria-describedby': 'cost-' + p.id, placeholder: '未设置',
      value: drafts.get(p.id) ?? p.unitCost ?? '', readonly: ctx.demo || stale,
      oninput() {
        drafts.set(p.id, input.value)
        describe()
        update()
      },
    })
    status.id = 'cost-' + p.id
    function describe() {
      const value = costAmount(input.value)
      input.setAttribute('aria-invalid', String(value === undefined))
      status.className = value === undefined ? 'bad-text' : 'warn-text'
      status.textContent = value === undefined ? invalidAmount : value === p.unitCost ? ''
        : value === null ? '将清空原成本 ' + money(p.unitCost)
        : p.unitCost == null ? '将设置成本' : '原成本 ' + money(p.unitCost)
    }
    describe()
    return div('margin-cost-row record',
      div('tight', label(name), hint((p.category || '未分类') + ' · 售价 ' + money(p.price)), hint(p.id)),
      div('tight', input, status),
    )
  }

  function show(index) {
    const rows = products.filter((p) => {
      if (filter === 'missing' && p.unitCost !== null) return false
      if (filter === 'changed' && (!drafts.has(p.id) || costAmount(drafts.get(p.id)) === p.unitCost)) return false
      return !query || [p.name, p.category, p.group, p.variant, p.id].some((v) => v?.toLowerCase().includes(query))
    })
    const pages = Math.ceil(rows.length / pageSize)
    page = Math.max(0, Math.min(index, pages - 1))
    const start = page * pageSize
    list.replaceChildren(...(rows.length ? rows.slice(start, start + pageSize).map(costRow)
      : [empty('search', '没有匹配的商品', '请更换关键词或成本状态。')]))
    const go = (page) => {
      show(page)
      target.scrollIntoView({ block: 'start' })
    }
    const back = button('上一页', 'back', () => go(page - 1), 'compact')
    const next = button('下一页', 'right', () => go(page + 1), 'compact')
    back.disabled = page === 0
    next.disabled = page + 1 >= pages
    pagination.replaceChildren(hint('共 ' + rows.length + ' 款'))
    if (pages > 1) pagination.append(row(back, hint(page + 1 + ' / ' + pages), next))
    update()
  }

  async function commit() {
    const { items, ready } = costPlan(products, drafts)
    if (ctx.demo || stale || !ready) return
    try {
      const result = await api('/costs', { items })
      if (result.updated !== items.length) throw new Problem('uncertain')
    } catch (error) {
      if (error.status === 409 || error.code === 'uncertain') {
        stale = true
        retry.hidden = false
        show(page)
        return fieldError(target, error.status === 409 ? '商品或成本已变更，整批未保存。请重新读取并核对。' : error)
      }
      throw error
    }
    if (!target.isConnected) return
    close()
    toast('已保存 ' + items.length + ' 款商品成本')
  }
  show(page)
  return panel(target)
}

export function costSettings(ctx) {
  const content = el('section', { id: 'report-cost-panel', 'aria-label': '本店成本', hidden: true })
  const open = act('设置本店成本', 'coins', load)
  open.setAttribute('aria-controls', content.id)

  function close() {
    content.replaceChildren()
    content.hidden = true
    open.hidden = false
    open.focus()
  }

  async function load() {
    const result = await api('/costs')
    if (!content.isConnected) return
    content.replaceChildren(editor(ctx, costProducts(result.items), close, load))
    open.hidden = true
    content.hidden = false
    content.scrollIntoView({ block: 'start' })
  }
  return { open, content }
}
