import { api } from './api.js'
import { isManual } from './product-editor.js'
import { apiHasQuestions } from './digital.js'
import { Problem } from './values.js'
import {
  badge, banner, checked, code, control, div, el, field, fieldError, fold, form, hint, link,
  panel, read, row, stack, storefront, titleBar, toggle,
} from './ui.js'

const fields = [
  ['title', '英文标题', 80],
  ['summary', '英文摘要', 180],
  ['body', '英文正文', 6000],
]
const plainText = '请使用纯文本，移除链接、网页标签、订单号和凭据。标题和摘要请各写一行。'
const validVersion = (value) => Number.isSafeInteger(value) && value > 0

function validate(slug, { article, translation, available }) {
  const valid = (item) => item?.slug === slug && validVersion(item.version) &&
    fields.every(([key]) => typeof item[key] === 'string')
  if (!valid(article) || typeof article.published !== 'boolean' || typeof available !== 'boolean' ||
    (available && !article.published)) throw new Problem('unavailable')
  if (translation === null) return
  if (!valid(translation) || typeof translation.enabled !== 'boolean' || typeof translation.stale !== 'boolean' ||
    !validVersion(translation.articleVersion)) throw new Problem('unavailable')
  if (!translation.stale && translation.articleVersion !== article.version) throw new Problem('conflict')
}

function issueOf(value) {
  for (const [name, label, max] of fields) {
    const text = value[name]
    if (name !== 'summary' && !/[a-z]/i.test(text)) return label + '至少要有一个英文字母。'
    if (text.length > max) return label + '最多 ' + max + ' 个字符。'
    if (name !== 'body' && /[\r\n\t\u2028\u2029]/u.test(text)) return label + '请写在一行内。'
    const plain = text.normalize('NFKC').replace(/[\u200B-\u200F\uFEFF]/gu, '')
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text))
      return '请移除' + label + '中的控制字符。'
    if (/[<>]|(?:https?|ftp|file|javascript|mailto|data):|\/\/|www\.|\]\s*\(|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(plain))
      return plainText
    if (/(?:admin|shop|wc|claim|dealer|staff|djs)_[a-f0-9]{64}|dj_[a-f0-9]{32}|VIP-[a-f0-9]{20}|o_[a-f0-9]{32}|\/(?:admin|basket|orders?|api)\b/i.test(plain))
      return plainText
  }
}

function sample(value, english) {
  return el('div', { class: 'article-preview stack', lang: english ? 'en' : 'zh-CN' },
    el('h2', {}, value.title || 'Article title'),
    value.summary && el('p', { class: 'muted' }, value.summary),
    el('p', { class: 'article-prose' }, value.body || 'Article body'),
  )
}

function conditions(article, product) {
  if (!article.published) return '原文尚未发布，只能保存英文草稿。请先发布原文，再复核并启用英文版。'
  if (product && isManual(product)) return '关联的人工交付商品没有英文页。要公开英文版，请先编辑原文，更换或取消关联。'
  if (apiHasQuestions(product)) return '关联的 API 商品设置了买家需求，无法提供英文页。请先更换或取消关联。'
  return article.productId
    ? '启用后，店铺营业、关联规格上架且该规格的英文商品页公开时才会展示。'
    : '启用后，店铺营业且至少有一款上架商品的英文页公开时才会展示。'
}

function editor(ctx, { article, translation, available }) {
  const { slug, published, productId } = article
  const product = productId && ctx.data.products.find((p) => p.id === productId)
  const path = '/en/help/' + slug
  const stale = translation?.stale
  const enabled = !!(published && translation?.enabled && !stale)
  const live = enabled && available
  const status = stale ? badge('待复核', 'amber') : !translation ? badge('未翻译')
    : !enabled ? badge('英文草稿') : live ? badge('已公开', 'mint') : badge('已启用，暂未公开', 'amber')
  const source = fold('对照原文', sample(article, false))
  source.setAttribute('class', 'article-source')
  const preview = div('tight')
  const previewFold = fold('预览英文版', preview)
  previewFold.setAttribute('class', 'article-translation-preview')
  const send = el('button', { type: 'submit', class: 'button primary' })
  const guidance = el('small', { class: 'muted', role: 'status' })
  const target = form('article-english-editor', save,
    div('spread', row(status, code(path)), live && storefront('查看英文版', path, 'button compact')),
    stale && banner('原文已变更，旧译文已隐藏。请对照最新原文复核，确认后再启用英文版。'),
    productId && row(hint('关联规格'), product ? [product.name, product.variant].filter(Boolean).join(' · ') : code(productId),
      product && !isManual(product) && !apiHasQuestions(product) &&
        link('英文商品页', '#discovery/english?target=' + product.id, null, 'text-link')),
    source,
    fields.map(([name, label, maxlength]) => field(label, name, {
      lang: 'en', dir: 'ltr', value: translation?.[name], maxlength,
      required: name !== 'summary', rows: name === 'body' ? 10 : null,
    }, name === 'summary' ? '选填，最多 180 个字符。留空时目录会摘录正文开头。'
      : name === 'body' ? '最多 6000 个字符，支持纯文本和换行。请勿填写链接、卡密、订单凭据或付费资料。'
        : '最多 80 个字符。标题和正文都要包含英文字母。')),
    previewFold,
    toggle(stale && published ? '我已复核，启用英文版' : '启用英文版', 'enabled', enabled, conditions(article, product)),
    guidance,
    row(send, link('取消', '#articles', null, 'button quiet')),
  )
  control(target, 'enabled').disabled = !published
  function values() {
    return {
      slug, articleVersion: article.version, version: translation?.version ?? 0,
      enabled: published && checked(target, 'enabled'),
      title: read(target, 'title'), summary: read(target, 'summary'), body: read(target, 'body'),
    }
  }
  const initial = values()
  const changed = (value) => Object.keys(initial).some((key) => initial[key] !== value[key])
  function update() {
    const value = values()
    const issue = issueOf(value)
    const dirty = changed(value)
    ctx.markChanged?.(dirty)
    send.disabled = !!issue || (!dirty && !stale)
    send.textContent = value.enabled ? !available ? '保存并启用' : live ? '更新英文版' : '保存并发布'
      : enabled ? '停用并保存草稿' : '保存英文草稿'
    guidance.textContent = dirty && issue ? issue : ''
    guidance.hidden = !guidance.textContent
    preview.replaceChildren(sample(value, true))
  }
  async function save() {
    const value = values()
    const issue = issueOf(value)
    if (issue) return fieldError(target, issue)
    if (!changed(value) && !stale) return
    try {
      const result = await api('/article-english', value)
      if (!validVersion(result.version) || result.version <= value.version || result.version < value.articleVersion)
        throw new Problem('uncertain')
    } catch (error) {
      if (error.status === 409 || error.code === 'uncertain') ctx.invalidate?.()
      if (error.status === 409 || error.code === 'conflict')
        return fieldError(target, '原文或英文版已变更。请先复制要保留的修改，再刷新核对最新内容。')
      if (error.code === 'invalid_article_text') return fieldError(target, plainText)
      if (error.code === 'invalid_translation') return fieldError(target, '请核对英文标题、正文和各项长度。标题和正文都要包含英文字母。')
      throw error
    }
    ctx.markChanged?.(false)
    return ctx.sync(null, value.enabled ? '英文版已保存并启用' : enabled ? '英文版已停用，草稿已保存' : '英文草稿已保存')
  }
  target.addEventListener('input', update)
  target.addEventListener('change', update)
  target.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.target.tagName === 'INPUT') event.preventDefault()
  })
  update()
  return stack(
    titleBar('帮助文章 · 英文版', article.title, row(
      link('文章列表', '#articles', 'back', 'button quiet'),
      link('编辑原文', '#articles/' + slug, 'edit'),
    )),
    panel(target),
  )
}

export async function articleEnglishPage(ctx, slug) {
  if (ctx.demo) return titleBar('帮助文章 · 英文版', '演示店不开放译文编辑。', link('文章列表', '#articles', 'back'))
  const data = await api('/article-english/' + slug)
  validate(slug, data)
  return editor(ctx, data)
}
