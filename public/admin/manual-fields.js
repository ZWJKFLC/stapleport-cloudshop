import { Problem } from './values.js'
import { button, control, div, el, field, fold, hint, label, read, row, toggle } from './ui.js'

const limit = 5
const types = [
  ['text', '单行文本 · 80 字'],
  ['textarea', '多行文本 · 240 字'],
  ['select', '下拉单选'],
]
const clean = (value) => value.trim().normalize('NFC')
const sensitive = /[a-f\d]{64}|VIP-[a-f\d]{20}|dj_[a-f\d]{32}|\b\d{5,16}:[a-z\d_-]{20,}/i
const singleLine = (value, max) =>
  value.length > 0 && value.length <= max && !/[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(value)

function parseQuestions(form) {
  const count = Number(read(form, 'questionCount'))
  if (!Number.isInteger(count) || count < 0 || count > limit) return null
  const labels = new Set()
  const fields = []
  let valid = true
  for (let i = 0; i < count; i++) {
    const title = control(form, 'questionLabel' + i)
    const type = read(form, 'questionType' + i)
    const required = control(form, 'questionRequired' + i).checked
    const name = clean(title.value)
    const issue = sensitive.test(name) ? '请勿在问题中填写密钥、会员码等敏感资料。'
      : !singleLine(name, 48) ? '请输入 1 至 48 字的单行问题。'
      : labels.has(name) ? '问题不能重复。' : ''
    title.setCustomValidity(issue)
    labels.add(name)
    if (issue || !types.some(([key]) => key === type) || typeof required !== 'boolean') valid = false
    const item = { label: name, type, required }
    if (type === 'select') {
      const input = control(form, 'questionOptions' + i)
      const options = input.value.trim().split(/\r\n?|\n/).map(clean)
      const error = options.some((value) => sensitive.test(value)) ? '请勿在选项中填写密钥、会员码等敏感资料。'
        : options.length < 2 || options.length > 10 ? '请填写 2 至 10 个选项，每行一个。'
        : options.some((value) => !singleLine(value, 32)) ? '每个选项需 1 至 32 字，请检查空行和长度。'
        : new Set(options).size !== options.length ? '选项不能重复。' : ''
      input.setCustomValidity(error)
      if (error) valid = false
      item.options = options
    }
    fields.push(item)
  }
  return valid ? fields : null
}

export function questionPayload(form, item) {
  const mode = control(form, 'questionMode')?.value
  if (mode === 'prompt' || (mode == null && !item?.fields?.length))
    return { prompt: read(form, 'prompt'), ...(item?.fields?.length && { fields: [] }) }
  const fields = mode === 'fields' && parseQuestions(form)
  if (!fields) throw new Problem('invalid_fields')
  return { prompt: '', fields }
}

function discardedQuestions(group, selected, dropped) {
  const useFields = selected && group.querySelector('[name=questionMode]').value === 'fields'
  if ((!selected || useFields) && group.querySelector('[name=prompt]').value.trim())
    dropped.push('单个问题的提示')
  const questions = [...group.querySelectorAll('.manual-question')]
  if (!useFields && questions.some((node) => node.querySelector('input[type=text]').value.trim() ||
    node.querySelector('textarea').value.trim())) dropped.push('自定义表单中的问题')
  if (useFields && questions.some((node) => node.querySelector('select').value !== 'select' &&
    node.querySelector('textarea').value.trim())) dropped.push('已改为文本题的单选选项')
}

export function discardNotice(product, manual, automatic, editor, digital = new Map()) {
  const byHand = product.fulfillment === 'manual'
  const dropped = []
  if (product.fulfillment && automatic) {
    const codes = automatic.querySelector('[name=codes]')
    if (codes.readOnly) throw new Problem('file_pending')
    if (codes.value.trim() || automatic.querySelector('[name=wholesale]').value.trim())
      dropped.push('自动发卡的库存或分销价')
    const quantity = control(editor, 'maxQuantity')
    if (!quantity.selectedOptions[0].defaultSelected) dropped.push('自动发卡的每单限购设置')
  }
  if (manual) {
    if (!byHand && manual.querySelector('[name=capacity]').value) dropped.push('人工接单量')
    discardedQuestions(manual, byHand, dropped)
  }
  for (const [mode, draft] of digital) {
    const selected = mode === product.fulfillment
    if (!selected && draft.changed()) dropped.push({ api: 'API 商品编码', file: '文件选择', content: '付费正文或附件选择' }[mode])
    if (mode === 'api') discardedQuestions(draft.view, selected, dropped)
  }
  return dropped.length ? '保存后将舍弃' + [...new Set(dropped)].join('、') + '。取消可切回原设置继续编辑。' : ''
}

function show(group, visible) {
  group.hidden = !visible
  group.disabled = !visible
}

function questionRow(index, move, remove) {
  const number = '问题 ' + (index + 1)
  const up = button('上移', null, () => move(index, -1), 'compact')
  const down = button('下移', null, () => move(index, 1), 'compact')
  up.disabled = index === 0
  const options = el('fieldset', {}, field(
    '单选选项', 'questionOptions' + index,
    { rows: 3, required: true, placeholder: '中文\n英文' },
    '每行一项，填 2 至 10 项，每项最多 32 字。',
  ))
  const node = el(
    'div',
    { class: 'manual-question stack', role: 'group', 'aria-label': number },
    div(
      'spread',
      label(number),
      row(up, down, button('移除', null, () => remove(index), 'compact quiet')),
    ),
    div(
      'manual-controls',
      field('问题内容（最多 48 字）', 'questionLabel' + index, { required: true, placeholder: '例如，目标语言' }),
      field('回答方式', 'questionType' + index, { choices: types }),
      toggle('必填', 'questionRequired' + index, true),
    ),
    options,
  )
  const title = node.querySelector('input[type=text]')
  const type = node.querySelector('select')
  const required = node.querySelector('input[type=checkbox]')
  const choices = options.querySelector('textarea')
  const switchType = () => show(options, type.value === 'select')
  type.addEventListener('change', switchType)
  return {
    node,
    focus: () => title.focus(),
    draft: () => ({ label: title.value, type: type.value, required: required.checked, options: choices.value }),
    fill(data, last) {
      title.value = data.label ?? ''
      type.value = data.type ?? 'text'
      required.checked = data.required ?? true
      choices.value = data.options ?? ''
      down.disabled = last
      switchType()
    },
  }
}

export function questionEditor(item, example = '例如，请填写需要翻译的目标语言') {
  const initial = (item?.fields ?? []).map((data) => ({ ...data, options: data.options?.join('\n') }))
  const picker = field('买家需求', 'questionMode', {
    value: initial.length ? 'fields' : 'prompt',
    choices: [['prompt', '单个问题'], ['fields', '自定义表单']],
  })
  const mode = picker.querySelector('select')
  const simple = el('fieldset', {}, field(
    '买家需求提示（可选）',
    'prompt',
    { maxlength: 80, value: item?.prompt, placeholder: example },
    '填写后，买家下单时必须回答。留空则无需回答。',
  ))
  const count = el('input', { type: 'hidden', name: 'questionCount' })
  const list = div('stack manual-questions')
  const status = el('small', { class: 'muted', 'aria-live': 'polite' })
  const add = button('添加问题', 'plus', () => draw([...draft(), {}], size), 'compact')
  const group = el('fieldset', { class: 'stack' }, count, list, row(add, status))
  const rows = []
  let size = 0

  function draft() {
    return rows.slice(0, size).map((entry) => entry.draft())
  }

  function move(index, delta) {
    const data = draft()
    const next = index + delta
    data.splice(next, 0, ...data.splice(index, 1))
    draw(data, next)
  }

  function remove(index) {
    const data = draft()
    data.splice(index, 1)
    draw(data, Math.min(index, data.length - 1))
  }

  function draw(data, focus) {
    size = data.length
    list.replaceChildren(...data.map((value, i) => {
      const entry = rows[i] ??= questionRow(i, move, remove)
      entry.fill(value, i === size - 1)
      return entry.node
    }))
    count.value = String(size)
    status.textContent = size ? size + ' / ' + limit + ' 个问题' : '未设置问题，买家无需回答。'
    add.disabled = size >= limit
    list.hidden = !size
    parseQuestions(group)
    if (focus != null) (rows[focus] ?? add).focus()
  }

  function switchMode() {
    const custom = mode.value === 'fields'
    show(simple, !custom)
    show(group, custom)
    if (custom && !rows.length) draw([{}])
  }

  group.addEventListener('input', () => parseQuestions(group))
  mode.addEventListener('change', switchMode)
  draw(initial)
  switchMode()
  return div(
    'stack',
    picker,
    simple,
    group,
    hint('问题和选项会公开展示。只询问交付所需的信息，切勿索取密码、验证码、私钥或助记词等敏感资料。'),
  )
}

export function buyerRequirements(order) {
  if (order.state !== 'paid' && order.state !== 'delivered') return null
  if (!order.answers?.length)
    return order.answer && fold('查看买家需求', label(order.prompt), el('p', { translate: 'no' }, order.answer))
  return fold('查看买家需求', el(
    'dl',
    { class: 'manual-answers', translate: 'no' },
    order.answers.map(({ label, value }) => div(
      'tight',
      el('dt', {}, label),
      el('dd', { dir: 'auto' }, value || hint('未填写')),
    )),
  ))
}
