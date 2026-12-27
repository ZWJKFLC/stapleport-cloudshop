import { api } from './api.js'
import { legacyPath } from './legacy-path.js'
import { MigrationFault } from './migration.js'
import { maximum, nameOf, readRedirectsFile, redirectCsv } from './redirects-file.js'
import { Problem } from './values.js'
import {
  act, badge, banner, button, control, div, el, empty, field, fieldError, fold, form, heading, hint, icon, label,
  link, panel, perform, row, stack, storefront, submit, titleBar, toggle,
} from './ui.js'

const route = 'discovery/redirects'
const perPage = 10
const productId = /^p_[a-f0-9]{32}$/
const targetOf = (product) => '/p/' + product.id
const sourceHint = '例如 /buy/123 或 /products/商品名。可粘贴编码路径。保留大小写，不含域名、参数、片段或末尾斜线。'
const invalidPath = '请在 /buy/ 后填 1 至 20 位不以 0 开头的数字，或在 /products/ 后填 1 至 96 个字符。商品路径以字母或数字开头，可含组合标记、点、下划线和短横线。'
const errors = {
  bad_request: '请检查旧路径和目标商品。',
  conflict: '旧路径已存在、规则已更新或商品已下架。请刷新后重新核对。',
  shop_limit: '已保存 400 条规则，停用仍占用名额。可编辑现有规则。',
  uncertain: '未能确认保存结果，请刷新核对后再操作。',
}

function address(title, path, live) {
  const url = el('bdi', { dir: 'ltr' }, location.origin + path)
  return div(
    'redirect-url',
    hint(title),
    live ? storefront(url, path, 'redirect-preview') : url,
  )
}

function editor(products, rules, rule, enabled, cancel, sync) {
  const choices = [['', '请选择对应的同一款商品和规格']]
  for (const product of products.values()) {
    const state = product.active ? '已上架' : '未上架'
    choices.push([product.id, state + ' · ' + nameOf(product) + ' · ' + product.id.slice(-8)])
  }
  const preview = el('div', { class: 'redirect-destination tight', role: 'status' })
  const send = el('button', { class: 'button primary', type: 'submit' })
  const target = form(
    'redirect-editor', save,
    div(
      'redirect-fields',
      field('旧商品路径', 'path', {
        required: true, value: rule?.path, readonly: !!rule, spellcheck: 'false', autocapitalize: 'none',
        autocorrect: 'off', placeholder: '/buy/123', dir: 'ltr',
      }, rule ? '保存后旧路径固定，只能修改目标或停用。' : sourceHint),
      field('目标商品', 'productId', {
        choices, required: true, value: rule?.productId || '',
      }, '请核对商品和规格，切勿将不同商品的旧链接指到这里。'),
    ),
    preview,
    toggle('启用跳转', 'enabled', enabled, '目标商品下架或规则停用时，旧链接返回 404。'),
    row(send, button('取消', null, cancel, 'quiet')),
  )
  const source = control(target, 'path')
  const select = control(target, 'productId')
  const active = control(target, 'enabled')
  const resolve = () => rule?.path ?? legacyPath(source.value)
  function update() {
    const path = resolve()
    const product = products.get(select.value)
    const inactive = !!product && !product.active
    active.disabled = inactive
    if (inactive) active.checked = false
    const info = []
    if (path) info.push(address('旧网址', path, false))
    else if (source.value) info.push(hint('无法识别旧路径，请按示例填写。'))
    if (product) {
      info.push(address('新网址', targetOf(product), product.active))
      info.push(inactive
        ? row(badge('未上架', 'amber'), hint('只能保存为停用。'), link('管理商品', '#products/' + product.id, 'right', 'text-link'))
        : row(badge('已上架', 'mint'), label(el('bdi', {}, nameOf(product)))))
    }
    preview.replaceChildren(...info)
    send.disabled = !!rule && select.value === rule.productId && active.checked === rule.enabled
    send.textContent = active.checked ? '保存并启用跳转' : rule?.enabled ? '确认停用' : '保存为停用'
  }
  async function save() {
    const path = resolve()
    if (!path) return fieldError(target, invalidPath)
    if (!rule && rules.some((item) => item.path === path))
      return fieldError(target, '这条旧路径已保存，请在列表里编辑原规则。')
    const product = products.get(select.value)
    if (!product || (active.checked && !product.active)) return fieldError(target, '请选择可用的目标商品。')
    if (send.disabled) return
    const body = { path, productId: product.id, enabled: active.checked, version: rule?.version ?? 0 }
    try {
      const result = await api('/redirects', body)
      if (result.version !== body.version + 1) throw new Problem('uncertain')
    } catch (error) {
      return fieldError(target, errors[error.code] || error)
    }
    return sync(route, body.enabled ? '已启用旧商品链接' : '已保存为停用', { redirectPath: path })
  }
  source.addEventListener('input', update)
  select.addEventListener('change', update)
  active.addEventListener('change', update)
  update()
  return panel(
    heading(rule ? '修改旧商品链接' : '新增旧商品链接'),
    hint('旧路径保存后不可更改或删除。启用后使用 301 永久跳转，浏览器可能会缓存原目标。'),
    target,
  )
}

function entry(rule, product, open, demo) {
  const live = rule.enabled && product.active
  const state = live ? badge('跳转中 · 301', 'mint')
    : rule.enabled ? badge('等待上架 · 404', 'amber') : badge('已停用 · 404')
  const actions = !demo && row(
    button('编辑', 'edit', () => open(rule, rule.enabled), 'compact'),
    rule.enabled
      ? button('停用', 'pause', () => open(rule, false), 'compact quiet')
      : product.active && button('恢复', 'run', () => open(rule, true), 'compact quiet'),
  )
  return el(
    'article', { class: 'record redirect-entry' },
    div('spread', row(state, label(el('bdi', {}, nameOf(product))), hint(product.active ? '已上架' : '未上架')), actions),
    address('旧网址', rule.path, live),
    address('新网址', targetOf(product), product.active),
    !product.active && row(
      link('管理商品', '#products/' + product.id, 'right', 'text-link'),
      hint(rule.enabled ? '重新上架后自动恢复跳转。' : '上架后才可启用。'),
    ),
  )
}

function download(products, rules) {
  const data = new Blob([redirectCsv(products, rules)], { type: 'text/csv;charset=utf-8' })
  const href = URL.createObjectURL(data)
  const download = rules ? 'cloudshop-redirects.csv' : 'cloudshop-redirects-template.csv'
  const anchor = el('a', { download, href, hidden: true })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
}

const kinds = { add: '新增', edit: '修改', same: '不变', conflict: '冲突' }
const tone = (kind) => kind === 'conflict' ? 'amber' : kind === 'same' ? '' : 'mint'

function previewTarget(products, rule, prefix) {
  const product = products.get(rule.productId)
  const status = !rule.enabled ? '停用' : product.active ? '启用' : '等待上架'
  return div(
    'tight',
    row(hint(prefix + status), label(el('bdi', {}, nameOf(product)))),
    hint(el('bdi', { dir: 'ltr' }, targetOf(product))),
  )
}

function previewRow(item, products) {
  const { kind, path, line, previous, rule, issue } = item
  return div(
    'record redirect-change',
    div('tight',
      row(badge(kinds[kind], tone(kind)), hint('第 ' + line + ' 行')),
      path && el('bdi', { dir: 'ltr' }, path),
    ),
    div('redirect-targets',
      previous && kind !== 'same' && previewTarget(products, previous, '原规则 · '),
      issue ? el('span', { class: 'warn-text' }, issue) : previewTarget(products, rule, kind === 'edit' ? '修改后 · ' : ''),
    ),
  )
}

function previewFile({ counts, items, changes }, products) {
  const sorted = [...items].sort((a, b) => Number(b.kind === 'conflict') - Number(a.kind === 'conflict'))
  return stack(
    el('div', { class: 'row redirect-summary', role: 'status' },
      Object.entries(kinds).map(([key, text]) => badge(text + ' ' + counts[key], counts[key] ? tone(key) : '')),
      counts.skipped > 0 && hint('已跳过 ' + counts.skipped + ' 条空路径'),
    ),
    counts.conflict ? banner('整批尚未写入。请按行号修正全部冲突，再选择文件。')
      : changes.length ? hint('请逐行核对预览。确认后仅保存 ' + changes.length + ' 条变更，其他规则保持原样。')
      : hint(items.length ? '所有规则与本店一致，无需导入。' : '请在模板的 path 列填写旧路径，再选择文件。'),
    !!items.length && el('div', {
      class: 'records redirect-changes', tabindex: 0, role: 'region', 'aria-label': '旧链接导入预览',
    }, sorted.map((item) => previewRow(item, products))),
  )
}

function bulkEditor(products, rules, cancel, ctx) {
  let changes = []
  const file = el('input', {
    type: 'file', name: 'redirectFile', class: 'visually-hidden', accept: '.csv',
    'aria-label': '选择旧链接 CSV', onchange: choose,
  })
  const preview = div('redirect-results')
  const consent = el('input', { type: 'checkbox', name: 'confirm301', required: true, onchange: update })
  const send = submit('确认导入')
  const refresh = button('刷新规则', 'refresh', () => ctx.sync(route))
  refresh.hidden = true
  const target = form(
    'redirect-bulk', save,
    div('spread',
      div('tight', label('准备旧链接 CSV'), hint('模板已填入本店商品和规格。修改已有规则请先导出。')),
      row(
        act('下载模板', 'receipt', () => download(products), 'compact'),
        rules.length > 0 && act('导出规则', 'receipt', () => download(products, rules), 'compact'),
      ),
    ),
    fold('如何填写五列？',
      hint('path 填旧商品路径，留空的行会跳过。' + sourceHint),
      hint('product_id 决定目标商品和规格。product_name 仅供参考，预览以本店实际商品为准。'),
      hint('enabled 填 1 启用或 0 停用。未上架的商品只能停用。'),
      hint('version 新增填 0，修改保留导出时的版本。旧路径不能更名或删除，停用也占名额。'),
    ),
    el('label', { class: 'redirect-upload' }, file, icon('upload'),
      div('tight', label('在本机预检'), hint('UTF-8 · 最大 1 MiB · 每批和每店各限 400 条')),
      el('span', { class: 'button' }, '选择文件'),
    ),
    preview,
    el('label', { class: 'choice migration-check' }, consent,
      div('tight', label('我已核对商品和规格，确认启用的链接使用 301 永久跳转。'),
        hint('旧路径保存后不能删除。浏览器可能会缓存原目标。')),
    ),
    row(send, refresh, button('取消', null, cancel, 'quiet')),
  )
  function update() {
    consent.disabled = !changes.length
    send.disabled = consent.disabled || !consent.checked
  }
  function choose() {
    const selected = file.files[0]
    file.value = ''
    if (!selected) return
    return perform(file, async () => {
      changes = []
      consent.checked = false
      refresh.hidden = true
      update()
      target.querySelector('[role=alert]').replaceChildren()
      preview.replaceChildren()
      try {
        const plan = await readRedirectsFile(selected, products, rules)
        if (!file.isConnected) return
        preview.replaceChildren(previewFile(plan, products))
        changes = plan.changes
        update()
      } catch (error) {
        if (file.isConnected) fieldError(target, error instanceof MigrationFault ? error.message : error)
      }
    })
  }
  async function save() {
    if (ctx.demo || !changes.length || !consent.checked) return
    const batch = changes
    changes = []
    consent.checked = false
    update()
    try {
      const result = await api('/redirects/bulk', { rules: batch })
      if (result.updated !== batch.length) throw new Problem('uncertain')
    } catch (error) {
      refresh.hidden = false
      return fieldError(target, error.code === 'shop_limit'
        ? '整批将超过本店 400 条上限，请刷新规则并减少新增条数。' : errors[error.code] || error)
    }
    return ctx.sync(route, '已导入 ' + batch.length + ' 条旧商品链接', { redirectPath: batch[0].path })
  }
  update()
  return panel(heading('批量迁移旧商品链接', badge('已保存 ' + rules.length + ' / 400 条')), target)
}

function listing(products, rules, open, bulk, ctx) {
  const canCreate = !ctx.demo && rules.length < maximum && products.size > 0
  const add = canCreate && button('新增链接', 'plus', () => open(null, true), 'primary')
  const actions = !ctx.demo && products.size > 0 && row(button('批量迁移', 'upload', bulk), add)
  const header = heading('跳转规则', hint('已保存 ' + rules.length + ' / 400 条，包含已停用规则'))
  if (!rules.length) return panel(
    header,
    empty(
      'link', '尚无旧商品链接', '已有商品才能设置旧链接跳转。',
      actions || (!ctx.demo && link('添加商品', '#products/new', 'plus')),
    ),
  )
  const index = rules.map((rule) => {
    const product = products.get(rule.productId)
    if (!product || !rule.path || legacyPath(rule.path) !== rule.path || typeof rule.enabled !== 'boolean' ||
      !Number.isSafeInteger(rule.version) || rule.version < 1) throw new Problem('unavailable')
    return (location.origin + rule.path + ' ' + nameOf(product) + ' ' + product.id).toLowerCase()
  })
  const search = el('input', {
    type: 'search', 'aria-label': '搜索旧路径或商品', placeholder: '搜索旧路径、商品名称或编号',
    autocomplete: 'off', spellcheck: 'false', oninput: () => render(0),
  })
  const records = div('records')
  const status = el('span', { class: 'muted', role: 'status' })
  const saved = rules.findIndex((item) => item.path === ctx.receipt?.redirectPath)
  let start = saved > 0 ? Math.floor(saved / perPage) * perPage : 0
  const previous = button('上一页', 'back', () => render(start - perPage), 'compact')
  const next = button('下一页', 'right', () => render(start + perPage), 'compact')
  const navigation = row(previous, next)
  const reset = button('清除搜索', 'refresh', () => {
    search.value = ''
    render(0)
    search.focus()
  })
  function render(offset) {
    const raw = search.value.trim()
    const q = (legacyPath(raw) || raw).normalize('NFC').toLowerCase()
    const matches = rules.filter((_, i) => index[i].includes(q))
    start = offset
    const end = Math.min(start + perPage, matches.length)
    previous.disabled = start === 0
    next.disabled = end === matches.length
    navigation.hidden = matches.length <= perPage
    status.textContent = matches.length ? (start + 1) + '–' + end + ' / ' + matches.length + ' 条' : '0 条'
    if (!matches.length) return records.replaceChildren(empty('search', '没有匹配的旧链接', '', reset))
    records.replaceChildren(...matches.slice(start, end).map((rule) => entry(rule, products.get(rule.productId), open, ctx.demo)))
  }
  render(start)
  return panel(
    header,
    rules.length >= maximum && banner(errors.shop_limit),
    div('spread redirect-filters', div('search', icon('search'), search), row(status, navigation), actions),
    records,
  )
}

export async function redirectsPage(ctx) {
  const { rules } = await api('/redirects')
  if (!Array.isArray(rules) || rules.length > maximum) throw new Problem('unavailable')
  const products = new Map(ctx.data.products.filter((item) => productId.test(item.id)).map((item) => [item.id, item]))
  const region = div('redirect-region')
  const list = listing(products, rules, open, bulk, ctx)
  region.append(list)
  function show(view) {
    region.replaceChildren(view)
    region.scrollIntoView({ block: 'start' })
  }
  const cancel = () => show(list)
  function bulk() {
    const view = bulkEditor(products, rules, cancel, ctx)
    show(view)
    control(view.querySelector('form'), 'redirectFile').focus({ preventScroll: true })
  }
  function open(rule, enabled) {
    const view = editor(products, rules, rule, enabled, cancel, ctx.sync)
    show(view)
    const form = view.querySelector('form')
    control(form, rule ? 'productId' : 'path').focus({ preventScroll: true })
  }
  return stack(
    titleBar('旧商品链接', '请先将旧域名指向本店。仅限你有权管理的站点，不得劫持他人链接。', link('搜索展示', '#discovery', 'back')),
    banner('仅迁移同款商品的公开链接。查单和付款链接不能迁移。', 'neutral'),
    region,
  )
}
