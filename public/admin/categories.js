import { api } from './api.js'
import { Problem } from './values.js'
import {
  badge, banner, button, checked, code, div, el, empty, field, fieldError, form,
  heading, hint, icon, label, link, panel, read, row, stack, storefront, titleBar, toggle,
} from './ui.js'

const route = '#discovery/categories'
const limit = 50
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const validSlug = (slug) => typeof slug === 'string' && slug.length <= 64 && slugPattern.test(slug)
const normalize = (text) => text.normalize('NFKC').trim().toLowerCase()
const pagePath = (slug, english = false) => (english ? '/en/c/' : '/c/') + slug
const states = [
  ['', '全部状态'], ['draft', '草稿'], ['live', '已公开'], ['english', '英文已公开'],
  ['hidden', '已发布但隐藏'], ['missing', '分类已失效'],
]

function checkedItems(items) {
  if (!Array.isArray(items) || items.length > limit) throw new Problem('unavailable')
  const slugs = new Set()
  const categories = new Set()
  for (const item of items) {
    if (!validSlug(item?.slug) || slugs.has(item.slug) || categories.has(item.category) ||
      !['category', 'title', 'description', 'enTitle', 'enDescription'].every((name) => typeof item[name] === 'string') ||
      !item.category.trim() || !item.title.trim() || !item.description.trim() || !!item.enTitle !== !!item.enDescription ||
      !Number.isSafeInteger(item.version) || item.version < 1 || typeof item.published !== 'boolean' ||
      !Number.isInteger(item.rank) || item.rank < 0 || item.rank > 9999 ||
      !Number.isSafeInteger(item.count) || !Number.isSafeInteger(item.englishCount) ||
      item.englishCount < 0 || item.englishCount > item.count) throw new Problem('unavailable')
    slugs.add(item.slug)
    categories.add(item.category)
  }
  return items.sort((a, b) => b.rank - a.rank || Number(a.slug > b.slug) - Number(a.slug < b.slug))
}

function visibility(item, open) {
  const live = item.published && open && item.count > 0
  const english = live && !!item.enTitle && item.englishCount > 0
  return { live, english, draft: !item.published, hidden: item.published && !live }
}

function publicLinks(item, { live, english }) {
  return [
    live && storefront('查看中文页', pagePath(item.slug), 'button compact quiet'),
    english && storefront('查看英文页', pagePath(item.slug, true), 'button compact quiet'),
  ]
}

function entry({ item, state }) {
  const { live, english, draft, missing } = state
  const status = draft ? badge('草稿') : live ? badge(english ? '中英文已公开' : '中文已公开', 'mint')
    : badge(item.count ? '暂停接单，已隐藏' : '暂无上架商品，已隐藏', 'amber')
  return el('article', { class: 'record category-item' },
    div('tight',
      row(status, missing && badge('分类已失效', 'amber'), hint('排序 ' + item.rank)),
      label(el('bdi', {}, item.title)),
      item.enTitle && el('bdi', { lang: 'en' }, item.enTitle),
      hint(code(pagePath(item.slug))),
    ),
    div('tight',
      label(el('bdi', {}, item.category)),
      hint('上架 ' + item.count + ' 款 · 其中英译 ' + item.englishCount + ' 款'),
      !item.enTitle ? hint('未填写英文资料') : live && !english && hint('待发布英文商品页'),
    ),
    div('row category-actions',
      publicLinks(item, state),
      link('编辑分类页', route + '?target=' + item.slug, 'edit', 'button compact'),
    ),
  )
}

function directory(items, open, categories) {
  const rows = items.map((item) => ({
    item,
    state: { ...visibility(item, open), missing: !categories.has(item.category) },
    index: normalize([item.category, item.title, item.enTitle, pagePath(item.slug, true)].join(' ')),
  }))
  const records = div('records')
  const status = el('span', { class: 'muted', role: 'status' })
  const search = el('input', {
    type: 'search', 'aria-label': '搜索分类页', placeholder: '搜索分类、标题或网址',
    autocomplete: 'off', maxlength: 180, oninput: render,
  })
  const select = el('select', { 'aria-label': '筛选分类页状态', onchange: render },
    states.map(([value, text]) => el('option', { value },
      text + ' · ' + rows.filter(({ state }) => !value || state[value]).length)),
  )
  const clear = button('清除筛选', 'refresh', () => {
    search.value = ''
    select.value = ''
    render()
    search.focus()
  })
  function render() {
    const query = normalize(search.value)
    const results = rows.filter(({ index, state }) => (!select.value || state[select.value]) && index.includes(query))
    status.textContent = results.length + ' / ' + rows.length + ' 个分类'
    if (results.length) records.replaceChildren(...results.map(entry))
    else records.replaceChildren(empty('search', '没有匹配的分类页', '请调整关键词或筛选条件。', clear))
  }
  render()
  return panel(
    heading('已保存的分类页', status),
    div('filters discovery-filters', div('search', icon('search'), search), select),
    records,
  )
}

function contentIssue(value) {
  if (!value.title || !value.description) return '请填写中文标题和选购说明。'
  if (!!value.enTitle !== !!value.enDescription) return '英文标题和英文选购说明请一起填写，或都留空。'
  for (const [name, text] of Object.entries({
    title: '中文标题', description: '中文选购说明', enTitle: '英文标题', enDescription: '英文选购说明',
  })) {
    const title = name === 'title' || name === 'enTitle'
    const max = title ? 80 : 800
    const str = value[name]
    if (str.length > max) return text + '最多 ' + max + ' 个字符。'
    if (title && /[\n\r\t\u2028\u2029]/u.test(str)) return text + '请写在一行内。'
    const plain = str.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu, '')
    if ((str && !plain.trim()) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(str))
      return '请移除' + text + '中的控制字符。'
    if (/[<>]|(?:https?|ftp|file|javascript|mailto|data):|\/\/|www\.|\]\s*\(|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(plain))
      return text + '仅支持纯文本，请移除链接和网页标签。'
    if (/(?:admin|shop|wc|claim|dealer|staff|djs)_[a-f0-9]{64}|dj_[a-f0-9]{32}|VIP-[a-f0-9]{20}|o_[a-f0-9]{32}|\/(?:admin|basket|orders?|api)\b/i.test(plain))
      return '请移除' + text + '中的订单号、凭据或内部地址。'
  }
  if (value.enDescription && !/[a-z]/i.test(value.enDescription)) return '英文选购说明中至少要有一个英文字母。'
}

function preview(value, item, categories, shop) {
  const { count, englishCount } = item?.category === value.category ? item : categories.get(value.category) || {}
  function sample(english) {
    const title = english ? value.enTitle : value.title
    const description = english ? value.enDescription : value.description
    const path = pagePath(validSlug(value.slug) ? value.slug : '…', english)
    const condition = english
      ? !title && !description ? '未填写英文资料' : englishCount == null ? '只展示已发布英文页的商品'
        : englishCount ? englishCount + ' 款商品有正式英译' : '等待英文商品页发布'
      : count == null ? '请选择分类' : count ? '已上架 ' + count + ' 款商品' : '等待商品上架'
    return div('discovery-snippet tight category-sample',
      row(badge(english ? '英文页' : '中文页'), hint(condition)),
      hint(el('bdi', { dir: 'ltr' }, location.origin + path)),
      title && el('h3', { lang: english ? 'en' : 'zh-CN' }, title),
      description && el('p', { lang: english ? 'en' : 'zh-CN' }, description),
    )
  }
  const note = !value.published ? '草稿仅在后台可见。' : !shop.open ? '店铺已暂停接单，两种语言均暂时隐藏。'
    : '分类中有对应语言的上架商品时，页面才会公开。'
  return [heading('内容预览', hint(note)), div('duo', sample(false), sample(true))]
}

function editor(ctx, items, categories, available, item) {
  const missing = item && !categories.has(item.category)
  const choices = [['', '请选择商品分类'], ...available.map((name) => [name, name])]
  if (missing) choices.push([item.category, item.category + '（已失效）'])
  const guidance = el('small', { class: 'muted', role: 'status' })
  const send = el('button', { type: 'submit', class: 'button primary' })
  const previewBox = el('section', { id: 'category-preview', class: 'panel stack' })
  function copyFields(english) {
    const lang = english ? 'en' : 'zh-CN'
    const title = english ? 'enTitle' : 'title'
    const description = english ? 'enDescription' : 'description'
    const name = english ? '英文' : '中文'
    return div('stack',
      heading(name + '分类页', hint(english ? '选填，两项一起填写' : '必填')),
      field(name + '标题', title, { lang, value: item?.[title], maxlength: 80, required: !english }),
      field(name + '选购说明', description, {
        lang, rows: 5, value: item?.[description], maxlength: 800, required: !english,
        placeholder: english ? 'Who is this for? How do the options differ?' : '适合谁？不同商品怎么选？有哪些使用条件？',
      }, '最多 800 个字符，支持换行。'),
    )
  }
  const target = form('category-editor', save,
    panel(
      heading('关联商品', link('管理商品', '#products', 'box', 'text-link')),
      missing && banner('已没有商品使用原分类。请改选现有分类，或关闭公开发布后保存。'),
      div('category-settings',
        field('商品分类', 'category', { choices, value: item?.category || '', required: true }, '每个分类只能关联一个页面。'),
        field('网址后缀', 'slug', {
          value: item?.slug, required: true, readonly: !!item, maxlength: 64, placeholder: 'digital-books',
          spellcheck: 'false', autocapitalize: 'none', dir: 'ltr',
        }, item ? '已保存的网址后缀不能修改。' : '小写字母、数字和单个连字符。保存后固定。'),
        field('排序', 'rank', {
          value: String(item?.rank ?? 0), type: 'number', min: 0, max: 9999, step: 1, inputmode: 'numeric', required: true,
        }, '0–9999，大的优先。'),
      ),
    ),
    panel(
      div('duo align-top', copyFields(false), copyFields(true)),
      hint('仅填写可公开的纯文本。请勿写入链接、网页标签、卡密、订单号或凭据。'),
    ),
    previewBox,
    div('spread category-save',
      toggle('公开发布', 'published', !!item?.published, '关闭并保存会同时隐藏中英文页，保留分类资料。'),
      row(link('取消', route, null, 'button quiet'), send),
    ),
    guidance,
  )
  function values() {
    const rank = read(target, 'rank')
    return {
      slug: item?.slug ?? read(target, 'slug'), category: read(target, 'category'),
      title: read(target, 'title'), description: read(target, 'description'),
      enTitle: read(target, 'enTitle'), enDescription: read(target, 'enDescription'),
      rank: /^\d{1,4}$/.test(rank) ? Number(rank) : NaN,
      published: checked(target, 'published'), version: item?.version ?? 0,
    }
  }
  const initial = values()
  const changed = (value) => Object.keys(initial).some((key) => value[key] !== initial[key])
  function issueOf(value) {
    if (!value.category) return '请选择商品分类。'
    if (!available.includes(value.category) && (value.category !== item?.category || value.published))
      return '请改选现有分类，或关闭公开发布。'
    if (!validSlug(value.slug)) return '网址后缀为 1–64 位小写字母或数字，可用单个连字符分隔。'
    if (!item && items.some(({ slug }) => slug === value.slug)) return '这个网址已被使用，请换一个。'
    if (!Number.isInteger(value.rank)) return '排序须为 0 至 9999 的整数。'
    return contentIssue(value)
  }
  function update() {
    const value = values()
    const dirty = changed(value)
    const issue = issueOf(value)
    ctx.markChanged?.(dirty)
    send.textContent = value.published ? item?.published ? '更新分类页' : '发布分类页'
      : item?.published ? '停用并保存' : '保存草稿'
    send.disabled = !!issue || !dirty
    guidance.textContent = issue || ''
    previewBox.replaceChildren(...preview(value, item, categories, ctx.data.shop))
  }
  async function save() {
    const value = values()
    const issue = issueOf(value)
    if (issue) return fieldError(target, issue)
    if (!changed(value)) return
    try {
      const result = await api('/categories', value)
      if (result.slug !== value.slug || result.version !== value.version + 1) throw new Problem('uncertain')
    } catch (error) {
      if (error.status === 409 || error.code === 'uncertain') ctx.invalidate?.()
      const messages = {
        conflict: '网址或分类已被使用，或分类资料已经变更。请先复制要保留的修改，再刷新核对。',
        shop_limit: '每店最多保存 50 个分类页。请编辑已有页面。',
        invalid_category: '请核对分类、网址、排序和纯文本内容，移除链接、网页标签、订单号及凭据。',
      }
      return fieldError(target, messages[error.code] || error)
    }
    const notice = value.published ? item?.published ? '分类页已更新' : '分类页已发布'
      : item?.published ? '分类页已停用' : '分类页草稿已保存'
    ctx.markChanged?.(false)
    return ctx.sync(route.slice(1), notice)
  }
  target.addEventListener('input', update)
  target.addEventListener('change', update)
  target.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.target.tagName === 'INPUT') event.preventDefault()
  })
  update()
  return stack(
    titleBar(item ? '编辑分类页' : '新建分类页', '分类中的上架商品会自动列出。英文页只展示已发布英文译文的商品。',
      div('row category-links', link('返回分类页', route, 'back'), item && publicLinks(item, visibility(item, ctx.data.shop.open)))),
    target,
  )
}

export async function categoriesPage(ctx) {
  const back = link('返回搜索展示', '#discovery', 'back')
  if (ctx.demo) return titleBar('分类页', '演示店不开放分类页编辑。', back)
  const response = await api('/categories')
  const items = checkedItems(response.items)
  const { shop } = ctx.data
  const categories = new Map()
  const groups = response.availability ?? []
  if (!Array.isArray(groups) || groups.length > 200) throw new Problem('unavailable')
  for (const entry of groups) {
    const { category, count, englishCount } = entry || {}
    if (typeof category !== 'string' || !category.trim() || categories.has(category) ||
      !Number.isInteger(count) || count < 0 || count > 200 ||
      !Number.isInteger(englishCount) || englishCount < 0 || englishCount > count) throw new Problem('unavailable')
    categories.set(category, entry)
  }
  const target = ctx.params?.get('target')
  const item = items.find(({ slug }) => slug === target)
  if (target != null && !item) return titleBar('分类页', '没有找到这个分类页。', link('返回分类页', route, 'back'))
  const used = new Set(items.filter((entry) => entry !== item).map(({ category }) => category))
  const available = [...categories.keys()].filter((name) => !used.has(name)).sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const canCreate = items.length < limit && available.length > 0
  if (item || (ctx.params?.get('new') === '1' && canCreate)) return editor(ctx, items, categories, available, item)
  const note = items.length === limit ? '已保存 50 个分类页，可继续编辑已有页面。'
    : !categories.size ? '请先在商品库存中填写商品分类。' : '现有商品分类均已关联页面，可继续编辑或添加商品分类。'
  return stack(
    titleBar('分类页', '为商品分类撰写选购说明。每店最多保存 50 个分类页，排序数字大的优先展示。',
      row(back, canCreate && link('新建分类页', route + '?new=1', 'plus', 'button primary'))),
    !canCreate && items.length > 0 && banner(note, 'neutral'),
    items.length ? directory(items, shop.open, categories)
      : panel(empty('grid', '还没有分类页', canCreate ? '选择一个商品分类，填写标题与选购说明。' : note,
        !canCreate && link('管理商品', '#products', 'box'))),
  )
}
