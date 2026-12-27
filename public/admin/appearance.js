import { api } from './api.js'
import { svg } from './icons.js'
import { Problem } from './values.js'
import {
  badge, banner, button, div, el, form, heading, hint, icon, label, link, panel, read, row,
  stack, storefront, submit, titleBar,
} from './ui.js'

const themes = new Map([
  ['night', ['夜幕薄荷', '深色背景 · 薄荷绿']],
  ['paper', ['晴蓝纸面', '浅色背景 · 深蓝色']],
  ['plum', ['暮色黑李', '深紫背景 · 淡紫色']],
])
const route = 'settings/appearance'

function swatch(theme, current, demo, select) {
  const [name, description] = themes.get(theme)
  return el(
    'label',
    { class: 'appearance-choice' },
    el('input', {
      type: 'radio', name: 'theme', value: theme, checked: current === theme,
      'aria-label': name, disabled: demo, onchange: () => select(theme),
    }),
    el('span', { class: 'appearance-swatch', 'data-palette': theme, 'aria-hidden': 'true' }),
    div('tight', label(name), hint(description)),
  )
}

function coast() {
  return svg(
    'svg',
    { viewBox: '0 0 320 96', width: 320, height: 96, 'aria-hidden': 'true', class: 'appearance-coast' },
    svg('circle', { cx: 207, cy: 36, r: 23, fill: 'var(--sample-sun)' }),
    svg('path', { fill: 'currentColor', opacity: '.22', d: 'M0 64 57 26 91 47 141 19 211 60 292 28 320 44V96H0Z' }),
    svg('path', { fill: 'currentColor', opacity: '.48', d: 'M0 65 42 44 72 58 127 35 202 72 269 46 320 65V96H0Z' }),
    svg('path', { fill: 'var(--sample-bg)', d: 'M0 66Q100 60 152 66T320 64V96H0Z' }),
    svg('path', {
      stroke: 'currentColor', fill: 'none', opacity: '.67', 'stroke-linecap': 'round',
      d: 'M151 72h72m7 0h13m-55 6h38m-64 0h14m21 7h15M69 18q5-3 9 1 4-6 10-5M92 25q3-2 6 1 3-4 6-3',
    }),
    svg('path', { fill: 'currentColor', opacity: '.8', d: 'm0 51 49 12 21 9 28 4 35 20H0Zm320 16-56 21-29 8h85Z' }),
  )
}

function sample(shop) {
  return div(
    'appearance-sample',
    row(icon('shop'), label(shop)),
    div(
      'appearance-product',
      coast(),
      div(
        'tight',
        label('海岸摄影预设'),
        el('p', {}, '适合海边人像和日落风景。'),
      ),
      div(
        'spread',
        el('strong', { class: 'appearance-price' }, '9.90 ', el('small', {}, 'USDT')),
        el('span', { class: 'appearance-buy', 'aria-hidden': 'true' }, '立即购买', icon('arrow')),
      ),
    ),
  )
}

export async function appearancePage(ctx) {
  const { theme: current, version } = await api('/appearance')
  if (!themes.has(current) || !Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER)
    throw new Problem('unavailable')
  const preview = sample(ctx.data.shop.name)
  const live = hint('当前使用 ' + themes.get(current)[0])
  const selection = el('span', { class: 'badge mint', role: 'status' })
  const save = submit('保存外观')
  const actions = div('appearance-actions', ctx.demo ? hint('演示店只能查看当前配色。') : save)
  let stale = false
  function select(theme) {
    if (stale || (ctx.demo && theme !== current)) return
    preview.setAttribute('data-palette', theme)
    selection.textContent = themes.get(theme)[0] + (theme === current ? ' · 使用中' : ' · 未保存')
    save.disabled = ctx.demo || theme === current
  }
  select(current)
  async function apply(target) {
    if (ctx.demo || stale) return
    const theme = read(target, 'theme')
    if (!themes.has(theme)) throw new Problem('bad_request')
    if (theme === current) return
    try {
      const result = await api('/appearance', { theme, version })
      if (result.version !== version + 1) throw new Problem('uncertain')
    } catch (error) {
      const conflict = error.status === 409
      if (!conflict && error.code !== 'uncertain' && error.status < 500) throw error
      stale = true
      live.textContent = '请刷新核对当前配色'
      if (!conflict) selection.textContent = themes.get(theme)[0] + ' · 待确认'
      for (const input of target.querySelectorAll('input')) input.disabled = true
      const issue = banner(conflict ? '其他页面已修改外观，请刷新后重新选择。' : '未能确认保存结果，请刷新核对店面外观。')
      issue.setAttribute('role', 'alert')
      actions.replaceChildren(
        issue,
        button('刷新外观', 'refresh', () => ctx.sync(route)),
      )
      return
    }
    await ctx.sync(route, '店面外观已更新')
  }
  const options = el(
    'div',
    { class: 'appearance-options', role: 'radiogroup', 'aria-label': '店面配色' },
    Array.from(themes.keys(), (key) => swatch(key, current, ctx.demo, select)),
  )
  return stack(
    titleBar(
      '店面外观',
      '配色用于公开店铺、支付页、查单页和帮助页。商家后台保持原样。',
      row(link('返回店铺设置', '#settings', 'back', 'button compact'), storefront('打开店面', '/', 'button compact')),
    ),
    panel(
      form(
        'appearance',
        apply,
        stack(heading('选择配色', live), options),
        div('appearance-preview stack', heading('商品示例', selection), preview),
        actions,
      ),
    ),
  )
}
