import { fileManager, validFileId } from './digital-files.js'
import { questionEditor, questionPayload } from './manual-fields.js'
import { message, Problem } from './values.js'
import { badge, banner, control, div, el, field, heading, hint, panel, read } from './ui.js'

export const digitalLabels = new Map([
  ['file', '文件下载'],
  ['content', '付费内容'],
  ['api', 'API 交付'],
])

export const isDigital = (item) => item?.source === 'local' && digitalLabels.has(item.fulfillment)
export const requiresApi = (item) => isDigital(item) && item.fulfillment === 'api'
export const apiBlocked = (item, ready = true) => requiresApi(item) && (!ready || item.apiAvailable === false)
export const apiHasQuestions = (item) => requiresApi(item) && !!(item.prompt || item.fields?.length)
export const validContent = (value) => typeof value === 'string' && !!value.trim() && value.length <= 20000 &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value)

export function digitalPayload(target, item, mode) {
  const data = { fulfillment: mode, codes: [] }
  if (mode === 'api') {
    const apiSku = read(target, 'apiSku')
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(apiSku)) throw new Problem('invalid_api_sku')
    return { ...data, apiSku, ...questionPayload(target, item) }
  }
  if (mode !== 'content' && mode !== 'file') throw new Problem('invalid_digital')
  const fileId = control(target, 'fileId')?.value
  if (!(mode === 'content' && fileId === '') && !validFileId(fileId)) throw new Problem('file_unavailable')
  data.fileId = fileId || null
  if (mode === 'content') {
    if (item && !validContent(item.content)) throw new Problem('conflict')
    const content = read(target, 'content')
    if (!validContent(content)) throw new Problem('invalid_content')
    if (!item || content !== item.content.replace(/\r\n?/g, '\n')) data.content = content
  }
  return data
}

function apiEditor(ctx, item) {
  const ready = ctx.data.deliveryApiReady === true
  const sku = field('接口商品编码（SKU）', 'apiSku', {
    value: item?.apiSku, required: true, maxlength: 80, autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', readonly: !ready, placeholder: '例如，member.monthly',
    pattern: '[A-Za-z0-9][A-Za-z0-9._:\\-]{0,79}', title: message({ code: 'invalid_api_sku' }),
  }, '填写交付服务能识别的商品编码。请勿填写网址或密钥。')
  const view = panel(
    heading('API 交付', badge('每单 1 份')),
    !ready && banner((item ? '接口未配置，只能保留原编码并下架保存。' : '接口未配置，暂时无法创建 API 商品。') +
      message({ code: 'api_not_configured' })),
    ready && apiBlocked(item) && banner('交付接口已更换，店面暂时显示售罄。核对新接口和商品编码后，开启「上架销售」并保存商品，即可重新接单。'),
    hint('收款后，店铺会将商品编码和买家填写的需求发送至交付服务。请先核对服务端的商品设置。'),
    sku,
    questionEditor(item, '例如，请填写要开通会员的 ID'),
    hint('设置买家需求后仅提供中文商品页。添加或清除需求后，原英文译文需重新核对。'),
  )
  return {
    view,
    blocked: (active) => !ready && (!item || active || sku.querySelector('input').value !== item.apiSku),
    changed: () => !!sku.querySelector('input').value.trim(),
  }
}

export function digitalPanel(ctx, item, mode, update) {
  if (mode === 'api') return apiEditor(ctx, item)
  const paid = mode === 'content'
  const manager = fileManager(ctx, { item, required: !paid, update })
  const count = el('small', { class: 'muted' })
  const body = paid && field('付费正文', 'content', {
    value: item?.content, rows: 10, required: true, maxlength: 20000, placeholder: '填写买家付款后才能看到的纯文本内容',
    autocomplete: 'off', spellcheck: 'false', translate: 'no',
  }, count)
  const input = paid && body.querySelector('textarea')
  if (input) {
    const measure = () => {
      count.textContent = input.value.length.toLocaleString('zh-CN') + ' / 20,000 字 · 仅支持纯文本'
      input.setCustomValidity(input.value && !validContent(input.value.trim()) ? message({ code: 'invalid_content' }) : '')
    }
    input.addEventListener('input', measure)
    measure()
  }
  return {
    ...manager,
    view: panel(
      heading(digitalLabels.get(mode), badge('每单 1 份')),
      hint(paid ? '每位买家付款后都能阅读相同的正文。可附一个文件，如音频或视频。'
        : '每位买家付款后都能下载同一份文件。请勿上传一次性卡密。'),
      body,
      manager.view,
    ),
    changed: () => manager.changed() || !!input?.value.trim(),
  }
}

export function deliveryNotice(item, product, file) {
  if (!isDigital(item)) return ''
  const changes = []
  if (requiresApi(item)) {
    if (item.apiSku !== product.apiSku) changes.push('接口商品编码将改为 ' + product.apiSku + '。')
    if (apiBlocked(item) && (product.active || item.apiSku !== product.apiSku))
      changes.push('新订单的商品编码和买家需求将发送到当前配置的交付接口，旧订单仍使用原接口。')
  } else {
    if (product.content !== undefined) changes.push('付费正文将更新。')
    if ((item.fileId || null) !== product.fileId) changes.push(product.fileId
      ? '交付文件将改为「' + file.name + '」（编号末尾 ' + file.id.slice(-8) + '）。' : '新订单将不再附带文件。')
  }
  return changes.length ? div('tight', ...changes, hint('保存后仅对新订单生效，已创建的订单仍按下单时的内容交付。')) : ''
}
