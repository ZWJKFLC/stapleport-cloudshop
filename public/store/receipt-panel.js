import { box, dateText, h, icon, locale, message, note, t, warning } from './ui.js'
import { exportReceipt, validPassphrase } from './receipt-file.js'
import { restoreReceipt } from './receipts.js'
import { marketHistory } from './market-picker.js'

const shortDate = new Intl.DateTimeFormat(locale, {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
const passwordHint = t(
  '请用 12 至 128 个字符，首尾空格不计入最短长度。',
  'Use 12–128 characters. Leading and trailing spaces do not count toward the minimum.',
)
const errors = {
  file_password: passwordHint,
  file_device: t(
    '此浏览器无法安全处理凭证。请用新版浏览器打开原店铺的 HTTPS 网址。',
    'Open the original store over HTTPS in a browser that supports local encryption.',
  ),
  file_invalid: t(
    '凭证格式不正确。请选择本店导出的原始 JSON 文件。',
    'Select the original JSON receipt exported from this store.',
  ),
  file_version: t(
    '本店暂不支持这个凭证版本。请在原浏览器重新导出或联系商家。',
    'This file version is unsupported. Export it again in the original browser or contact the merchant.',
  ),
  file_expired: t(
    '查单凭证已过期。请凭订单号和付款记录联系商家核实。',
    'Order access has expired. Contact the merchant with your order ID and payment record.',
  ),
  file_origin: t(
    '这份凭证属于其他网址。请在下单时使用的店铺网址导入。',
    'This receipt belongs to another site. Import it at the exact store address used to place the order.',
  ),
  file_order: t(
    '这份凭证与当前订单号不符。要找回其他订单，请前往「本机订单」导入。',
    'This file is for a different order. Go to Orders to import it.',
  ),
  file_decrypt: t(
    '口令不正确或文件已损坏。请核对口令和原始文件后重试。',
    'Incorrect passphrase or damaged file. Check both and try again.',
  ),
  not_found: t(
    '本店未找到有效订单。请核对凭证是否已过期，或联系商家。',
    'No matching order was found. Check whether access has expired or contact the merchant.',
  ),
}

function passwordField(id, creating) {
  return h('input', {
    type: 'password',
    id,
    'data-testid': id,
    autocomplete: creating ? 'new-password' : 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
    required: true,
    minlength: 12,
    maxlength: 128,
  })
}

function field(text, input) {
  return h('label', { class: 'receipt-field' }, text, input)
}

export function receiptPanel(records, expectedId, onTemporary) {
  const actions = box('receipt-actions')
  const area = h('div', { id: 'receipt-form' })
  const panel = box(
    'sheet receipt-panel',
    box(
      'receipt-head',
      box(
        '',
        h('h2', {}, icon('safe'), t('换设备查单', 'Access on another device')),
        note(t('仅限原店铺网址，下单后 7 天内有效。', 'Use the original store address within 7 days of ordering.')),
      ),
      actions,
    ),
    area,
  )
  let active
  let cleanup
  let busy = false

  function close() {
    cleanup?.()
    cleanup = null
    active?.setAttribute('aria-expanded', 'false')
    active = null
    area.replaceChildren()
  }
  function toggle(exporting, trigger) {
    if (busy) return
    const collapse = trigger === active
    close()
    if (collapse) return
    active = trigger
    trigger.setAttribute('aria-expanded', 'true')
    const choices = records.filter((record) => record.id)
    if (exporting && !choices.length) {
      area.append(note(t('请先找回原单，再导出凭证。', 'Recover your order before exporting its receipt.')))
      return
    }
    const passwordInput = passwordField('receipt-password', exporting)
    const confirm = exporting && passwordField('receipt-confirm', true)
    const input = exporting
      ? h(
          'select',
          { id: 'receipt-select', 'data-testid': 'receipt-select' },
          choices.map((record) =>
            h('option', { value: record.id }, '…' + record.id.slice(-8) + ' · ' + shortDate.format(record.createdAt)),
          ),
        )
      : h('input', {
          type: 'file',
          accept: '.json,application/json',
          required: true,
          'data-testid': 'receipt-file',
        })
    const selected = () => choices.find((item) => item.id === (expectedId || input.value))
    const expiry = h('div', { class: 'note', 'aria-live': 'polite' })
    function showSelection() {
      const record = selected()
      if (!record) return
      expiry.replaceChildren(
        h('code', { translate: 'no', dir: 'ltr' }, record.id),
        marketHistory(record),
        note(t('查单截止 ', 'Access until ') + dateText(record.accessUntil, true)),
      )
    }
    if (exporting) {
      input.addEventListener('change', showSelection)
      showSelection()
    }
    const feedback = h('div', { class: 'feedback', 'aria-live': 'polite' })
    const action = exporting ? t('下载加密凭证', 'Download encrypted file') : t('核对并找回订单', 'Verify and restore')
    const submit = h('button', {
      type: 'submit',
      class: 'btn primary',
      'data-testid': exporting ? 'receipt-export' : 'receipt-import',
    })
    const form = h(
      'form',
      { autocomplete: 'off', class: 'stack receipt-transfer' },
      exporting
        ? !expectedId && field(t('选择要备份的订单', 'Choose an order to back up'), input)
        : field(t('加密凭证文件（JSON）', 'Encrypted receipt file (JSON)'), input),
      exporting && expiry,
      box(
        'receipt-fields',
        field(exporting ? t('设置口令', 'Create passphrase') : t('导出时设置的口令', 'Original passphrase'), passwordInput),
        exporting && field(t('再次输入口令', 'Repeat passphrase'), confirm),
      ),
      note(exporting
        ? t(
            '口令至少 12 个字符，仅在本机加密，忘记后无法找回。文件不含卡密。请分开保管文件和口令，切勿发给他人。',
            'Use at least 12 characters. Encryption is local. Lost passphrases cannot be recovered. The file contains no codes. Keep it and the passphrase separate and private.',
          )
        : t(
            '仅在本机解密，核对成功后保存到此浏览器。请勿在公共设备导入。',
            'Decrypted here and saved in this browser after verification. Use a private device.',
          )),
      feedback,
      submit,
    )
    area.append(form)
    let url
    function reset() {
      if (url) URL.revokeObjectURL(url)
      url = null
      feedback.replaceChildren()
    }
    cleanup = () => {
      reset()
      passwordInput.value = ''
      if (confirm) confirm.value = ''
      else input.value = ''
    }
    function update() {
      const ready = validPassphrase(passwordInput.value) &&
        (exporting ? passwordInput.value === confirm.value : !!input.files?.length)
      submit.disabled = busy || !ready
      submit.hidden = !!url
      submit.textContent = !busy ? action : exporting ? t('正在加密…', 'Encrypting…') : t('正在核对…', 'Verifying…')
      for (const node of [input, passwordInput, confirm, ...actions.children]) {
        if (node) node.disabled = busy
      }
    }
    function edited() {
      reset()
      if (passwordInput.value && !validPassphrase(passwordInput.value)) feedback.append(note(passwordHint))
      else if (confirm?.value && confirm.value !== passwordInput.value)
        feedback.append(note(t('两次输入的口令不一致。', 'The passphrases do not match.')))
      update()
    }
    form.addEventListener('input', edited)
    input.addEventListener('change', edited)
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (busy || submit.disabled) return
      busy = true
      reset()
      update()
      try {
        if (!exporting) {
          const result = await restoreReceipt(input.files[0], passwordInput.value, expectedId)
          if (active !== trigger || !panel.isConnected) return
          close()
          if (result.stored) location.assign('/order/' + result.id)
          else onTemporary(result)
          return
        }
        const text = await exportReceipt(selected(), passwordInput.value)
        if (active !== trigger || !panel.isConnected) return
        passwordInput.value = confirm.value = ''
        url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
        const link = h(
          'a',
          { href: url, download: 'cloudshop-order.json', class: 'btn primary', 'data-testid': 'receipt-download' },
          t('重新下载', 'Download again'),
        )
        feedback.append(
          note(t(
            '已生成加密文件。请确认下载完成，在新设备打开本店「本机订单」导入。有效期不变。',
            'Check that the download finished. Import the file from Orders on your new device. The expiry stays the same.',
          )),
          link,
        )
        link.click()
      } catch (error) {
        const reason = Object.hasOwn(errors, error?.code) ? errors[error.code] : exporting
          ? errors.file_device : message(error)
        feedback.replaceChildren(warning(reason))
      } finally {
        busy = false
        update()
      }
    })
    update()
  }
  function add(exporting) {
    const button = h(
      'button',
      {
        type: 'button',
        class: 'btn',
        'aria-expanded': 'false',
        'aria-controls': area.id,
        'data-testid': exporting ? 'receipt-export-open' : 'receipt-import-open',
        click: () => toggle(exporting, button),
      },
      exporting ? t('导出凭证', 'Export receipt') : t('导入凭证', 'Import receipt'),
    )
    actions.append(button)
  }
  if (records.length) add(true)
  add(false)
  window.addEventListener('pagehide', close, { once: true })
  return panel
}
