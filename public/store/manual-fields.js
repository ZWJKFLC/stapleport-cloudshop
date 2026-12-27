import { h, t, box } from './ui.js'
import { fieldAnswer } from './model.js'

function control(field, index, changed) {
  const { type, required, label, options } = field
  const id = 'answer-' + index
  const attrs = {
    id,
    required,
    autocomplete: 'off',
    dir: 'auto',
    'data-testid': 'manual-field-' + index,
    'aria-describedby': id + '-hint ' + id + '-error manual-privacy',
  }
  const max = type === 'text' ? 80 : 240
  const input = type === 'select'
    ? h('select', attrs,
        h('option', { value: '' }, t('请选择', 'Choose an option')),
        options.map((value) => h('option', { value, dir: 'auto' }, value)),
      )
    : h(type === 'text' ? 'input' : 'textarea', {
        ...attrs,
        type: type === 'text' ? 'text' : undefined,
        maxlength: max,
        spellcheck: 'false',
        autocapitalize: 'off',
        autocorrect: 'off',
      })
  const error = h('p', { id: id + '-error', class: 'manual-error', role: 'status' })
  const read = () => fieldAnswer(field, input.value)
  function validate() {
    const invalid = read() === null
    input.setAttribute('aria-invalid', String(invalid))
    error.textContent = !invalid ? '' : type === 'select'
      ? t('请从列表中选择。', 'Choose an option from the list.')
      : !input.value.trim()
        ? t('请填写此项。', 'Fill in this field.')
        : t('请核对字数，移除敏感信息或特殊控制字符。', 'Check the length and remove sensitive details or control characters.')
  }
  input.addEventListener('input', () => {
    validate()
    changed()
  })
  input.addEventListener('blur', validate)
  const hint = required ? t('必填', 'Required') : t('选填', 'Optional')
  const node = box(
    'manual-field',
    box(
      'row',
      h('label', { for: id, dir: 'auto' }, label),
      h('span', { id: id + '-hint', class: 'note' }, hint,
        type !== 'select' && t(' · 最多 ' + max + ' 字', ' · Up to ' + max + ' characters')),
    ),
    input,
    error,
  )
  return { input, node, read }
}

export function manualFields(fields, changed) {
  const controls = fields.map((field, index) => control(field, index, changed))
  const node = h(
    'section',
    { class: 'stack manual-fields', 'aria-labelledby': 'manual-title' },
    box(
      '',
      h('h3', { id: 'manual-title' }, t('交付需求', 'Delivery details')),
      h('p', { id: 'manual-privacy', class: 'note' }, t(
        '仅填写交付所需信息。请勿提供密码、私钥、助记词、验证码或会员码。',
        'Provide only what the seller needs for delivery. Never share passwords, private keys, seed phrases, verification codes or member codes.',
      )),
    ),
    controls.map(({ node }) => node),
  )
  function read(busy) {
    const values = controls.map(({ input, read }) => {
      input.disabled = busy
      return read()
    })
    return values.includes(null) ? null : values
  }
  function clear() {
    for (const { input } of controls) input.value = ''
  }
  return { node, read, clear }
}

export function answerList(answers) {
  return h(
    'dl',
    { class: 'address manual-answers', 'data-nosnippet': true, 'data-testid': 'order-answer' },
    answers.map(({ label, value }, index) =>
      h('div', { 'data-testid': 'order-answer-' + index },
        h('dt', { dir: 'auto' }, label),
        value
          ? h('dd', { class: 'multiline', translate: 'no', dir: 'auto' }, value)
          : h('dd', { class: 'note' }, t('未填写', 'Not provided')),
      ),
    ),
  )
}
