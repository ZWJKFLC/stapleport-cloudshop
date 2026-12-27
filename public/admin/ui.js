import { icon, mark } from './icons.js'
import { message } from './values.js'

export { icon }

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key === 'value') node.value = value
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat(Infinity)) {
    if (child != null && child !== false) node.append(child instanceof Node ? child : String(child))
  }
  return node
}

export const div = (css, ...items) => el('div', { class: css }, ...items)
export const row = (...items) => div('row', ...items)
export const stack = (...items) => div('stack', ...items)
export const panel = (...items) => div('panel stack', ...items)
export const hint = (text) => el('small', { class: 'muted' }, text)
export const label = (text) => el('strong', {}, text)
export const code = (text) => el('bdi', { class: 'mono' }, text ?? '—')
export const badge = (text, css = '') => el('span', { class: 'badge ' + css }, text)
export const banner = (text, css = 'warn') =>
  div(
    'banner ' + css,
    icon(css === 'good' ? 'checkRing' : css === 'neutral' ? 'info' : 'alert'),
    div('', text),
  )
export const brand = () => el('a', { href: '#overview', class: 'brand' }, mark(), 'CloudShop')
export const skeleton = () => div('skeleton', ...Array.from({ length: 4 }, () => div('sk')))
export const summary = (name, value) => div('pair', el('dt', {}, name), el('dd', {}, value ?? '—'))
export const facts = (...pairs) => el('dl', { class: 'facts' }, ...pairs)
export const heading = (title, ...actions) => div('spread', el('h2', {}, title), ...actions)
export const titleBar = (title, sub, ...actions) =>
  div('spread page-title', div('tight', el('h1', {}, title), sub && hint(sub)), ...actions)
export const empty = (name, text, note, action) =>
  div('blank', icon(name), label(text), note && hint(note), action)
export const link = (text, href, symbol, css = 'button') =>
  el('a', { href, class: css }, symbol && icon(symbol), text)
export const storefront = (text = '查看店铺', href = '/', css = 'button') =>
  el('a', { href, class: css, target: '_blank', rel: 'noopener noreferrer' }, text, icon('external'))
export const button = (text, name, onclick, css = '') =>
  el('button', { type: 'button', onclick, class: 'button ' + css }, name && icon(name), text)
export const submit = (text, name = 'check', css = 'primary') =>
  el('button', { type: 'submit', class: 'button ' + css }, name && icon(name), text)
export const fold = (text, ...contents) =>
  el('details', {}, el('summary', {}, text, icon('down')), stack(...contents))

export function field(text, name, attrs = {}, helper) {
  const { suffix, rows, choices, ...options } = attrs
  const props = { name, ...options }
  let control
  if (rows) control = el('textarea', { rows, ...props })
  else if (choices) {
    control = el(
      'select',
      props,
      choices.map(([value, title]) => el('option', { value, selected: value === props.value }, title)),
    )
  } else control = el('input', { type: 'text', ...props })
  return el(
    'label',
    { class: 'field' },
    el('span', {}, text),
    suffix ? div('suffix', control, hint(suffix)) : control,
    helper && hint(helper),
  )
}

export function toggle(text, name, checked, sub) {
  return el(
    'label',
    { class: 'toggle' },
    el('input', { type: 'checkbox', name, checked }),
    el('span', { class: 'switch' }),
    div('tight', label(text), sub && hint(sub)),
  )
}

export const secretAttrs = {
  type: 'password',
  required: true,
  spellcheck: 'false',
  autocomplete: 'off',
  autocapitalize: 'off',
  autocorrect: 'off',
}
export const feeHint = '按期支付订单金额，链上确认即发货，无需等待归集。收款方承担归集费。'
export const priceAttrs = {
  required: true,
  inputmode: 'decimal',
  maxlength: 32,
  suffix: 'USDT',
  placeholder: '1.00',
  autocomplete: 'off',
}
export const keyField = () =>
  field('管理钥匙', 'key', { ...secretAttrs, placeholder: 'admin_…', class: 'mono', maxlength: 72 })
export const treasuryField = (text = '收款地址') =>
  field(
    text,
    'treasury',
    {
      required: true,
      autocomplete: 'off',
      placeholder: '0x…',
      minlength: 42,
      maxlength: 128,
      spellcheck: 'false',
      class: 'mono',
      autocapitalize: 'off',
    },
    '填写你能控制的 EVM 钱包地址，用于接收 BSC 上的 USDT。',
  )

export const control = (form, name) => form.elements.namedItem(name)
export const read = (form, name) => control(form, name).value.trim()
export const checked = (form, name) => control(form, name).checked

let toastTimer
export function toast(text, tone = 'good') {
  const container = document.querySelector('#feedback')
  if (!container) return
  clearTimeout(toastTimer)
  container.replaceChildren(banner(text, tone))
  toastTimer = setTimeout(() => container.replaceChildren(), 4200)
}

export function fieldError(form, err) {
  const region = form.querySelector('[role=alert]')
  const content = typeof err === 'string' ? err : message(err)
  if (!region) return toast(content, 'bad')
  region.replaceChildren(banner(content, 'bad'))
  region.focus({ preventScroll: true })
  region.scrollIntoView({ block: 'nearest' })
}

export async function perform(target, task) {
  if (target.getAttribute('aria-busy') === 'true') return
  if (document.querySelector('#app [aria-busy=true]')) return toast('请等待当前操作完成。', 'warn')
  const form = target.tagName === 'FORM'
  const lock = form ? target.querySelector('fieldset') : target
  const submitter = form ? target.querySelector('[type=submit]') : target
  target.setAttribute('aria-busy', 'true')
  target.querySelector('[role=alert]')?.replaceChildren()
  submitter?.classList.add('working')
  lock.disabled = true
  try {
    await task(target)
  } catch (error) {
    if (target.isConnected) fieldError(target, error)
  } finally {
    lock.disabled = false
    submitter?.classList.remove('working')
    target.removeAttribute('aria-busy')
  }
}

export function form(id, handle, ...items) {
  const target = el(
    'form',
    {
      id,
      method: 'post',
      autocomplete: 'off',
      onsubmit: (event) => {
        event.preventDefault()
        perform(target, handle)
      },
    },
    el('fieldset', { class: 'stack' }, ...items),
    el('div', { role: 'alert', tabindex: '-1' }),
  )
  return target
}

export function act(text, name, handle, css = '') {
  return button(text, name, (event) => perform(event.currentTarget, handle), css)
}

export function decision(title, content, action, danger = true) {
  return new Promise((resolve) => {
    const cancel = button('取消', null, () => dialog.close('cancel'))
    const confirm = button(action, null, () => dialog.close('allow'), danger ? 'danger' : 'primary')
    const dialog = el(
      'dialog',
      { 'aria-label': title },
      div('stack', heading(title), div('dialog-text', content), div('row end', cancel, confirm)),
    )
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove()
        resolve(dialog.returnValue === 'allow')
      },
      { once: true },
    )
    document.body.append(dialog)
    dialog.showModal()
    cancel.focus()
  })
}

export async function copy(value) {
  try {
    await navigator.clipboard.writeText(value)
    toast('已复制到剪贴板')
  } catch {
    toast('无法使用剪贴板，请长按或选中文字复制。', 'warn')
  }
}

export function copyLine(text, value, id, wrap = false) {
  const input = el(wrap ? 'textarea' : 'input', {
    id,
    rows: wrap ? 2 : null,
    readonly: true,
    class: 'mono',
    value,
    'aria-label': text,
    onfocus: (event) => event.target.select(),
  })
  return div(
    'tight',
    hint(text),
    div(
      'copy-line',
      input,
      button('复制', 'copy', () => {
        input.select()
        return copy(value)
      }),
    ),
  )
}

export function errorPage(error, retry) {
  return panel(banner(message(error), 'bad'), row(button('重试', 'refresh', retry)))
}
