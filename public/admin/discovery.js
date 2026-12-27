import { api } from './api.js'
import { Problem } from './values.js'
import {
  badge, button, div, el, empty, fold, heading, hint, icon, label, link, panel, row, stack,
  storefront, titleBar,
} from './ui.js'

const issues = {
  demo: ['演示店不生成公开目录', '演示内容不会列入站点地图。', '查看抓取规则', '/robots.txt'],
  unconfigured: ['尚未开店', '完成店铺设置并上架商品后，才能生成公开目录。', '设置店铺', '#settings'],
  paused: ['已暂停接单', '分类页和帮助文章已隐藏。已上架商品仍可查看。', '店铺设置', '#settings'],
  no_products: ['暂无上架商品', '上架首件商品后，首页和商品页才会列入站点地图。', '管理商品', '#products'],
  no_help: ['暂无公开帮助文章', '可发布购买指南，说明使用条件、交付方式和售后流程。', '管理文章', '#articles'],
}

const types = {
  home: ['店铺首页', '店铺设置', '#settings', /^\/$/],
  product: ['商品', '编辑商品', '#products/', /^\/p\/([a-z0-9_]{1,64})$/],
  category: ['中文分类页', '编辑分类页', '#discovery/categories?target=', /^\/c\/((?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*)$/],
  en_category: ['英文分类页', '编辑分类页', '#discovery/categories?target=', /^\/en\/c\/((?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*)$/],
  en_home: ['英文首页', '管理译文', '#discovery/english', /^\/en\/$/],
  en_product: ['英文商品', '编辑译文', '#discovery/english?target=', /^\/en\/p\/(p_[a-f0-9]{32})$/],
  en_help: ['英文帮助目录', '管理文章', '#articles', /^\/en\/help\/$/],
  en_article: ['英文帮助文章', '编辑英文版', '#articles/', /^\/en\/help\/((?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*)$/],
  help: ['帮助目录', '管理文章', '#articles', /^\/help\/$/],
  article: ['帮助文章', '编辑文章', '#articles/', /^\/help\/([a-z0-9]+(?:-[a-z0-9]+)*)$/],
}

const filters = [
  ['', '全部页面'],
  ['product', '商品页'],
  ['en_product', '英文商品页'],
  ['en_home', '英文首页'],
  ['category', '中文分类页'],
  ['en_category', '英文分类页'],
  ['article', '帮助文章'],
  ['en_help', '英文帮助目录'],
  ['en_article', '英文帮助文章'],
  ['suggestions', '有可选建议'],
  ['duplicate_title', '标题重复'],
  ['description', '说明待补充'],
  ['cover', '缺商品封面'],
]
const size = 6

function check({ code, level }) {
  const [text, note, action, href] = issues[code]
  return div(
    'spread record discovery-check',
    div('tight', row(level === 'blocker' ? badge('当前限制', 'amber') : badge('可选建议'), label(text)), hint(note)),
    href.startsWith('#') ? link(action, href, 'right', 'button compact') : storefront(action, href, 'button compact'),
  )
}

function suggestion(code, edit, id) {
  const [text, href] = {
    duplicate_title: ['标题重复，补充区别信息', edit],
    description: ['补充用途或使用条件', edit],
    cover: ['添加商品封面', '#media?target=' + id],
    headline: ['写一句店铺简介', edit],
    logo: ['添加店标', '#media'],
  }[code]
  return link(text, href, 'right', 'text-link')
}

function preview(page) {
  const [kind, action, prefix, pattern] = types[page.kind]
  const match = pattern.exec(page.path)
  if (!match) throw new Problem('unavailable')
  const id = match[1] || ''
  const edit = prefix + id + (page.kind === 'en_article' ? '?lang=en' : '')
  const image = page.image
  const hasImage = /^\/media\/(logo|p_[a-f0-9]{32})\/[a-f0-9]{32}\.png$/.test(image?.url)
  return el(
    'article', { class: 'record discovery-preview' },
    div(
      'spread',
      row(badge(kind), label(el('bdi', {}, page.name))),
      row(storefront('查看公开页', page.path, 'button compact quiet'), link(action, edit, 'edit', 'button compact')),
    ),
    div(
      'discovery-snippet tight',
      hint(['规范网址 ', el('bdi', { dir: 'ltr' }, page.canonical)]),
      el('h3', {}, el('bdi', {}, page.title)),
      el('p', {}, el('bdi', {}, page.description)),
    ),
    page.suggestions.length > 0 && div(
      'row discovery-actions', hint('可选建议'), page.suggestions.map((code) => suggestion(code, edit, id)),
    ),
    fold(
      '结构化数据摘录 · ' + page.schema['@type'],
      el('pre', { class: 'discovery-schema' }, JSON.stringify(page.schema, null, 2)),
      hasImage && row(storefront('查看分享图', image.url, 'button compact'), hint(image.alt)),
    ),
  )
}

function matches(page, filter) {
  if (filter === 'suggestions') return page.suggestions.length > 0
  return !filter || page.kind === filter || page.suggestions.includes(filter)
}

function directory(pages, initial) {
  const records = div('records')
  const status = el('span', { class: 'muted', role: 'status' })
  const search = el('input', {
    type: 'search', 'aria-label': '搜索公开页面', placeholder: '搜索名称、标题或网址',
    autocomplete: 'off', maxlength: 180, oninput: () => render(0),
  })
  const options = filters.map(([value, name]) => ({
    value, name, count: pages.filter((page) => matches(page, value)).length,
  }))
  const select = el(
    'select', { 'aria-label': '筛选页面', onchange: () => render(0) },
    options.map(({ value, name, count }) => el('option', { value }, name + ' · ' + count)),
  )
  if (filters.some(([value]) => value === initial)) select.value = initial
  const shortcuts = new Map()
  for (const { value, name, count } of options) {
    if (!count || !['duplicate_title', 'description', 'cover'].includes(value)) continue
    shortcuts.set(value, button(name + ' ' + count + ' 页', null, () => {
      select.value = select.value === value ? '' : value
      render(0)
    }, 'compact'))
  }
  const clear = button('清除筛选', 'refresh', () => {
    search.value = ''
    select.value = ''
    render(0)
    search.focus()
  })
  let start = 0
  const previous = button('上一页', 'back', () => render(start - size), 'compact')
  const next = button('下一页', 'right', () => render(start + size), 'compact')
  const navigation = row(previous, next)
  const index = pages.map((page) =>
    [page.name, page.title, page.canonical].join(' ').normalize('NFKC').toLowerCase(),
  )
  function render(offset) {
    const q = search.value.normalize('NFKC').trim().toLowerCase()
    const items = pages.filter((page, i) => matches(page, select.value) && index[i].includes(q))
    start = offset
    const end = Math.min(start + size, items.length)
    for (const [value, control] of shortcuts) control.setAttribute('aria-pressed', String(select.value === value))
    previous.disabled = start === 0
    next.disabled = end === items.length
    navigation.hidden = items.length <= size
    status.textContent = items.length ? (start + 1) + '–' + end + ' / ' + items.length + ' 页' : '0 页'
    if (items.length) records.replaceChildren(...items.slice(start, end).map(preview))
    else records.replaceChildren(empty('search', '没有匹配的页面', '请调整关键词或筛选条件。', clear))
  }
  render(0)
  return panel(
    heading('页面预览', row(status, navigation)),
    div('filters discovery-filters', div('search', icon('search'), search), select),
    shortcuts.size > 0 && div('row discovery-shortcuts', hint('按建议筛选'), ...shortcuts.values()),
    records,
  )
}

export async function discoveryPage(ctx) {
  const { counts, checks, pages } = await api('/discovery')
  const stats = [counts.products + ' 件商品', counts.articles + ' 篇帮助文章', counts.sitemap + ' 条站点地图记录']
  const demo = ctx.demo || checks.some(({ code }) => code === 'demo')
  if (counts.englishArticles) stats.splice(-1, 0, counts.englishArticles + ' 篇英文帮助文章')
  if (counts.categories) stats.splice(1, 0, counts.categories + ' 个分类页')
  if (counts.english) stats.splice(1, 0, counts.english + ' 个英文商品页')
  return stack(
    titleBar(
      '搜索展示',
      '根据店内公开内容生成预览。未检查公网抓取、搜索收录或 AI 引用。',
      row(
        !demo && link('分类页', '#discovery/categories', 'grid'),
        !demo && link('英文商品页', '#discovery/english', 'article'),
        link('旧商品链接', '#discovery/redirects', 'link'),
      ),
    ),
    panel(
      heading('公开目录', hint(stats.join(' · '))),
      checks.length > 0 && div('records', checks.map(check)),
      row(
        storefront('站点地图', '/sitemap.xml', 'button compact'),
        !demo && storefront('抓取规则', '/robots.txt', 'button compact'),
        counts.sitemap > 0 && storefront('AI 阅读清单', '/llms.txt', 'button compact'),
      ),
    ),
    pages.length > 0 && directory(pages, ctx.params?.get('filter')),
  )
}
