import { api } from './api.js'
import { Problem, timestamp } from './values.js'
import {
  badge, banner, checked, control, div, el, empty, field, fieldError, form, hint, link,
  panel, read, row, stack, storefront, titleBar, toggle,
} from './ui.js'

const kinds = new Map([['notice', '店铺公告'], ['guide', '购买指南'], ['faq', '常见问题']])
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const productLabel = (p) => [p.name, p.variant].filter(Boolean).join(' · ')
const englishLink = (slug) => link('英文版', '#articles/' + slug + '?lang=en', null, 'button compact')

function status(data, entry) {
  if (!entry.published) return '草稿'
  if (!data.shop.open) return '暂停接单，已隐藏'
  const available = data.products.filter((p) => p.active)
  if (entry.productId && !available.some((p) => p.id === entry.productId)) return '商品下架，已隐藏'
  if (!available.length) return '暂无上架商品，已隐藏'
  return '已发布'
}

function listing({ data }, articles) {
  const rows = articles.map((entry) => {
    const state = status(data, entry)
    const product = data.products.find((p) => p.id === entry.productId)
    return div(
      'article-entry',
      div(
        'tight',
        row(badge(state, state === '已发布' ? 'good' : ''), hint(kinds.get(entry.kind))),
        el('h2', {}, entry.title),
        hint([timestamp(entry.version), product && productLabel(product)].filter(Boolean).join(' · ')),
      ),
      row(
        state === '已发布' && storefront('查看', '/help/' + entry.slug, 'button compact quiet'),
        link('编辑', '#articles/' + entry.slug, 'edit', 'button compact'),
        englishLink(entry.slug),
      ),
    )
  })
  const directory = articles.some((entry) => status(data, entry) === '已发布')
  return stack(
    titleBar(
      '内容管理',
      '撰写公告、购买指南和常见问题。已发布的文章会出现在店铺帮助里。',
      row(
        directory && storefront('查看店铺帮助', '/help/'),
        articles.length < 200 && link('新建文章', '#articles?new=1', 'plus', 'button primary'),
      ),
    ),
    articles.length === 200 && banner('已保存 200 篇文章。可以继续编辑现有文章。'),
    rows.length ? panel(rows) : panel(empty('support', '还没有文章', '从买家常问的第一个问题开始。')),
  )
}

function preview(editor) {
  const title = el('h2')
  const summary = el('p', { class: 'muted' })
  const body = el('p', { class: 'article-prose' })
  const render = () => {
    title.textContent = read(editor, 'title') || '文章标题'
    summary.textContent = read(editor, 'summary')
    summary.hidden = !summary.textContent
    body.textContent = read(editor, 'body') || '正文保留换行'
  }
  editor.addEventListener('input', render)
  render()
  return el('details', {}, el('summary', {}, '预览正文'), div('article-preview stack', title, summary, body))
}

function articleValues(target, entry) {
  return {
    slug: read(target, 'slug'),
    kind: read(target, 'kind'),
    title: read(target, 'title'),
    summary: read(target, 'summary'),
    body: read(target, 'body'),
    productId: read(target, 'productId') || null,
    published: checked(target, 'published'),
    version: entry?.version,
  }
}

async function save(ctx, target, entry) {
  const values = articleValues(target, entry)
  if (!values.title || !values.body) return fieldError(target, '请填写文章标题和正文。')
  try {
    await api('/articles', values)
  } catch (error) {
    const messages = {
      invalid_article_text: '请使用纯文本，移除链接、网页标签、订单号和凭据。标题和摘要请各写一行。',
      invalid_article_slug: '请用小写英文字母、数字及中间的连字符填写网址。',
      conflict: entry ? '文章已更新。请先复制你的改动，再刷新核对最新内容。' : '这个网址已使用，请换一个。',
      sku_unavailable: '关联商品已下架。请选择在售商品，或取消关联。',
    }
    return fieldError(target, messages[error.code] || error)
  }
  const note = values.published ? status(ctx.data, values) : '已保存为草稿'
  ctx.markChanged?.(false)
  return ctx.sync('articles', note)
}

function editor(ctx, entry) {
  const products = ctx.data.products.filter((p) => p.active)
  const choices = [['', '不关联商品'], ...products.map((p) => [p.id, productLabel(p)])]
  const missing = entry?.productId && !products.some((p) => p.id === entry.productId)
  if (missing) choices.push([entry.productId, '原商品已下架'])
  const back = link('文章列表', '#articles', 'back', 'button quiet')
  const send = el('button', { type: 'submit', class: 'button primary' })
  const target = form(
    'article-editor',
    (target) => save(ctx, target, entry),
    div(
      'article-fields',
      field('文章类型', 'kind', { choices: [...kinds], value: entry?.kind ?? 'notice' }),
      field('关联商品', 'productId', { choices, value: entry?.productId || '' }, '关联商品下架时，文章也会隐藏。'),
    ),
    field('标题', 'title', { maxlength: 80, required: true, value: entry?.title }),
    field(
      '网址后缀',
      'slug',
      {
        readonly: !!entry, maxlength: 64, pattern: '[a-z0-9]+(-[a-z0-9]+)*',
        placeholder: 'how-to-order', spellcheck: 'false', autocapitalize: 'none', value: entry?.slug,
      },
      entry ? '/help/' + entry.slug : '小写字母、数字和连字符。留空自动生成，保存后固定。',
    ),
    field('摘要', 'summary', { maxlength: 180, value: entry?.summary }, '可选。留空时目录会摘录正文开头。'),
    field(
      '正文',
      'body',
      { rows: 10, required: true, maxlength: 6000, value: entry?.body },
      '最多 6000 字。仅支持纯文本和换行。请勿填写外链、卡密、订单凭据或付费交付资料。',
    ),
    toggle('公开发布', 'published', !!entry?.published, '发布后，搜索引擎可以收录文章。关闭并保存即可撤回。'),
    entry && hint('更新或撤回原文后，英文版会暂停公开。请对照最新原文复核后重新启用。'),
    row(send, link('取消', '#articles', null, 'button quiet')),
  )
  const initial = articleValues(target, entry)
  function track() {
    const values = articleValues(target, entry)
    ctx.markChanged?.(Object.keys(initial).some((key) => initial[key] !== values[key]))
  }
  target.addEventListener('input', track)
  target.addEventListener('change', track)
  const publication = control(target, 'published')
  const refresh = () => {
    if (publication.checked) send.textContent = entry?.published ? '更新公开文章' : '发布文章'
    else send.textContent = entry?.published ? '撤回并保存草稿' : '保存草稿'
  }
  publication.addEventListener('change', refresh)
  refresh()
  return stack(
    titleBar(entry ? '编辑文章' : '新建文章', '文章保存在本店，草稿仅商家可见。', entry ? row(back, englishLink(entry.slug)) : back),
    (!ctx.data.shop.open || !products.length) && banner('店铺开始接单并上架商品后，已发布文章才会显示。'),
    missing && banner('关联商品已下架，文章已隐藏。可以保存草稿。发布前请上架商品、重新选择或取消关联。'),
    panel(target, preview(target)),
  )
}

export async function articlesPage(ctx, slug, action) {
  const query = ctx.params?.toString() || ''
  if (action !== undefined) throw new Problem('not_found')
  if (slug !== undefined) {
    if (typeof slug !== 'string' || slug.length > 64 || !slugPattern.test(slug)) throw new Problem('not_found')
    if (query === 'lang=en') return (await import('./article-english.js')).articleEnglishPage(ctx, slug)
    if (query) throw new Problem('not_found')
    const { article } = await api('/articles/' + slug)
    return editor(ctx, article)
  }
  if (query === 'new=1') return editor(ctx)
  if (query) throw new Problem('not_found')
  return listing(ctx, (await api('/articles')).articles)
}
