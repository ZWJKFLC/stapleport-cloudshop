import { api } from './api.js'
import { isManual } from './product-editor.js'
import { apiHasQuestions, digitalLabels, isDigital } from './digital.js'
import { Problem } from './values.js'
import {
  badge, banner, button, code, div, el, empty, field, fieldError, form, heading, hint, icon,
  label, link, panel, perform, row, stack, storefront, submit, titleBar,
} from './ui.js'

const route = '#discovery/english'
const idPattern = /^p_[a-f0-9]{32}$/
const path = (id) => '/en/p/' + id
const size = 10
const fields = [
  ['name', '商品名称', 80, true],
  ['variant', '规格', 32, true],
  ['category', '分类', 32],
  ['description', '商品说明', 800, true],
  ['seoTitle', '搜索标题', 80],
  ['seoDescription', '搜索摘要', 180],
]
const states = {
  new: ['未翻译'],
  draft: ['未启用'],
  review: ['待复核', 'amber'],
  waiting: ['待上架', 'amber'],
  live: ['已公开', 'mint'],
}
const stateBadge = (key) => badge(...states[key])
const titleOf = (item) => [item.name, item.variant].filter(Boolean).join(' · ')
const normalize = (value) => value.normalize('NFKC').trim().toLowerCase()

function stateOf(product, item) {
  if (!item) return 'new'
  if (item.stale) return 'review'
  if (!item.enabled) return 'draft'
  return product.active ? 'live' : 'waiting'
}

function entry({ product, item, state }) {
  return el(
    'article', { class: 'record english-item' },
    div('tight',
      row(label(el('bdi', {}, titleOf(product))), !product.active && badge('已下架')),
      hint([isDigital(product) ? digitalLabels.get(product.fulfillment) : product.source === 'local' ? '自有库存' : '上游供货',
        product.category, product.group].filter(Boolean).join(' · ')),
      hint(code(product.id)),
    ),
    div('tight', row(stateBadge(state)), item && el('bdi', { lang: 'en' }, titleOf(item))),
    link(item ? '编辑译文' : '添加译文', route + '?target=' + product.id, 'edit', 'button compact'),
  )
}

function directory(products, translations) {
  if (!products.length) return panel(
    empty('box', '暂无可翻译的商品', '请先添加支持英文页的商品或导入上游商品。', link('管理商品', '#products', 'box')),
  )
  const rows = products.map((product) => {
    const item = translations.get(product.id)
    const index = normalize([
      product.id, product.migrationSku, product.group, product.name, product.variant, product.category,
      item?.name, item?.variant, item?.category, item?.seoTitle,
    ].join(' '))
    return { product, item, index, state: stateOf(product, item) }
  })
  const counts = (key) => rows.filter(({ state }) => state === key).length
  const search = el('input', {
    type: 'search', 'aria-label': '搜索商品或译文', placeholder: '搜索商品名、译名、规格或编号',
    autocomplete: 'off', maxlength: 180, oninput: () => render(0),
  })
  const select = el('select', { 'aria-label': '筛选译文状态', onchange: () => render(0) },
    el('option', { value: '' }, '全部状态 · ' + rows.length),
    Object.entries(states).map(([value, [name]]) => el('option', { value }, name + ' · ' + counts(value))),
  )
  const clear = button('清除筛选', 'refresh', () => {
    search.value = ''
    select.value = ''
    render(0)
    search.focus()
  })
  const status = el('span', { class: 'muted', role: 'status' })
  const records = div('records')
  let start = 0
  const previous = button('上一页', 'back', () => render(start - size), 'compact')
  const next = button('下一页', 'right', () => render(start + size), 'compact')
  const navigation = row(previous, next)
  function render(offset) {
    const query = normalize(search.value)
    const items = rows.filter(({ state, index }) => (!select.value || select.value === state) && index.includes(query))
    start = offset
    const end = Math.min(start + size, items.length)
    previous.disabled = start === 0
    next.disabled = end === items.length
    navigation.hidden = items.length <= size
    status.textContent = items.length ? (start + 1) + '–' + end + ' / ' + items.length + ' 款' : '0 款'
    if (items.length) records.replaceChildren(...items.slice(start, end).map(entry))
    else records.replaceChildren(empty('search', '没有匹配的商品', '请调整关键词或译文状态。', clear))
  }
  render(0)
  return panel(
    heading('选择商品', row(status, navigation)),
    div('filters discovery-filters', div('search', icon('search'), search), select),
    records,
  )
}

const line = (value) => value.replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim()

function preview(product, shop, value) {
  const title = line(value.seoTitle || [value.name, value.variant, shop.name].filter(Boolean).join(' · '))
  return [
    heading('发布预览', hint('价格、库存和交付方式沿用原商品。')),
    div('duo align-top',
      el('section', { class: 'tight english-sample', lang: 'en' },
        value.category && hint(value.category),
        value.name ? el('h3', {}, titleOf(value)) : hint(el('span', { lang: 'zh-CN' }, '填写英文名称后预览商品。')),
        value.description && el('p', {}, value.description),
      ),
      div('discovery-snippet tight',
        hint(el('bdi', { dir: 'ltr' }, location.origin + path(product.id))),
        (value.name || value.seoTitle) && el('h3', { lang: 'en' }, title),
        value.seoDescription ? el('p', { lang: 'en' }, line(value.seoDescription))
          : hint('搜索摘要根据价格、促销、库存、交付方式和英文商品资料自动生成，最多 180 个字符。'),
      ),
    ),
  ]
}

function issueOf(visible, value) {
  for (const [name, text, limit, required] of visible) {
    if (required && !value[name]) return '请填写英文' + text + '。'
    if (value[name].length > limit) return '英文' + text + '最多 ' + limit + ' 个字符。'
    if (name !== 'description' && /[\n\r\u2028\u2029]/u.test(value[name])) return '只有商品说明可以换行。'
    const content = name === 'description' ? value[name].replaceAll('\n', '') : value[name]
    if (/[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(content)) return '请清除英文' + text + '中的控制字符。'
  }
  if (!/[a-z]/i.test(value.description)) return '英文商品说明中至少要有一个英文字母。'
}

function editor(ctx, product, item) {
  const state = stateOf(product, item)
  const status = stateBadge(state)
  status.setAttribute('id', 'english-status')
  const previewBox = el('div', { id: 'english-preview', class: 'panel stack' })
  const visible = fields.filter(([name]) => name !== 'variant' || product.variant)
  const controls = new Map()
  const pairs = visible.map(([name, text, maxlength, required]) => {
    const translation = field('英文' + text + (required ? '' : '（选填）'), name, {
      value: item?.[name] || '', maxlength, required, lang: 'en', dir: 'ltr',
      rows: name === 'description' ? 5 : undefined, oninput: update,
    }, '最多 ' + maxlength + ' 个字符')
    controls.set(name, translation.querySelector(name === 'description' ? 'textarea' : 'input'))
    return div('record english-pair',
      div('tight', hint('原' + text), el('bdi', {}, product[name] || '未填写')),
      translation,
    )
  })
  const publish = submit(!product.active ? '保存并启用' : state === 'live' ? '更新英文页' : '保存并发布')
  publish.setAttribute('data-action', 'publish')
  const draft = button(item?.enabled ? '保存并停用' : '保存草稿', item?.enabled ? 'pause' : 'edit',
    () => perform(target, async () => {
      publish.classList.remove('working')
      draft.classList.add('working')
      try {
        await save(false)
      } finally {
        draft.classList.remove('working')
      }
    }))
  draft.setAttribute('data-action', item?.enabled ? 'disable' : 'draft')
  const guidance = el('small', { class: 'muted', role: 'status' })
  const target = form('english-editor', () => save(true),
    panel(
      heading(el('span', { class: 'row' }, '对照原文', status), link('编辑原商品', '#products/' + product.id, 'edit', 'button compact')),
      row(hint(code(product.id)), product.group && hint('规格组沿用「' + product.group + '」')),
      isDigital(product) && hint('译文仅用于公开商品页，实际交付内容沿用原商品。请勿在译文中填写付费正文或私有资料。'),
      item?.stale && banner('原商品资料已变更，英文页暂不公开。请对照当前原文复核译文后重新发布。'),
      !product.active && banner('原商品已下架。启用译文后，英文页会在商品重新上架时公开。', 'neutral'),
      div('records', pairs),
    ),
    previewBox,
    div('stack english-save',
      hint('只填写可以公开的内容，勿写入卡密、私有交付说明或买家信息。'),
      guidance,
      row(publish, draft),
    ),
  )
  target.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.target.tagName === 'INPUT') event.preventDefault()
  })
  function read() {
    const value = { variant: '' }
    for (const [name, control] of controls) value[name] = control.value.trim()
    return value
  }
  function update() {
    const value = read()
    const issue = issueOf(visible, value)
    const unchanged = item && !item.stale && fields.every(([name]) => value[name] === item[name])
    publish.disabled = !!issue || !!(unchanged && item.enabled)
    draft.disabled = !!issue || !!(unchanged && !item.enabled)
    guidance.textContent = issue || ''
    previewBox.replaceChildren(...preview(product, ctx.data.shop, value))
  }
  async function save(enabled) {
    const value = read()
    const issue = issueOf(visible, value)
    if (issue) return fieldError(target, issue)
    if ((enabled ? publish : draft).disabled) return
    const version = item?.version ?? 0
    try {
      const result = await api('/english', { id: product.id, version, productVersion: product.version, enabled, ...value })
      if (result.version !== version + 1) throw new Problem('uncertain')
    } catch (error) {
      if (error.code === 'conflict') {
        ctx.invalidate?.()
        return fieldError(target, '商品或译文已变更。请先复制要保留的修改，再刷新核对。')
      }
      if (error.code === 'invalid_translation') return fieldError(target, '请核对英文名称、说明、规格和各项长度，只有商品说明可以换行。')
      throw error
    }
    const notice = enabled ? (product.active ? '英文商品页已发布' : '译文已启用，等待商品上架')
      : item?.enabled ? '英文商品页已停用' : '英文草稿已保存'
    return ctx.sync(null, notice)
  }
  update()
  return stack(
    titleBar('英文商品页', titleOf(product), row(
      link('返回商品列表', route, 'back'),
      state === 'live' && storefront('查看英文页', path(product.id)),
    )),
    target,
  )
}

export async function englishPage(ctx) {
  const back = link('返回搜索展示', '#discovery', 'back')
  if (ctx.demo) return titleBar('英文商品页', '演示店不开放译文编辑。', back)
  const products = ctx.data.products.filter((product) => !isManual(product) && !apiHasQuestions(product))
  const { items } = await api('/english')
  if (!Array.isArray(items) || products.some((product) => !idPattern.test(product.id) || !Number.isSafeInteger(product.version)))
    throw new Problem('unavailable')
  const translations = new Map()
  for (const item of items) {
    if (!idPattern.test(item?.id) || translations.has(item.id) || !Number.isSafeInteger(item.version) || item.version < 1 ||
      !Number.isSafeInteger(item.productVersion) || typeof item.enabled !== 'boolean' || typeof item.stale !== 'boolean' ||
      fields.some(([name]) => typeof item[name] !== 'string')) throw new Problem('unavailable')
    translations.set(item.id, item)
  }
  if (products.some((product) => translations.has(product.id) && translations.get(product.id).productVersion !== product.version))
    throw new Problem('conflict')
  const target = ctx.params?.get('target')
  if (target != null) {
    const product = products.find(({ id }) => id === target)
    if (!product) return stack(
      titleBar('英文商品页', '商品不存在，或属于人工交付、有买家需求的 API 商品。', link('返回商品列表', route, 'back')),
    )
    return editor(ctx, product, translations.get(target))
  }
  const live = products.some((product) => stateOf(product, translations.get(product.id)) === 'live')
  return stack(
    titleBar('英文商品页', '按规格独立发布译文。人工交付和设有买家需求的 API 商品暂不支持英文页。',
      row(back, live && storefront('查看英文首页', '/en/'))),
    directory(products, translations),
  )
}
