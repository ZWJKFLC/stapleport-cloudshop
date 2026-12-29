import { api } from './api.js'
import { apiBlocked, isDigital } from './digital.js'
import { Problem, parseCodes, sendBatches, validId, validateCodes, message } from './values.js'
import {
  banner,
  button,
  control,
  copyLine,
  div,
  el,
  field,
  heading,
  hint,
  icon,
  label,
  link,
  panel,
  row,
  stack,
  storefront,
} from './ui.js'

const maxBytes = 5 * 1024 * 1024

export function stockInput(required = false) {
  const count = el('span', { class: 'stock-count', 'aria-live': 'polite' })
  const file = el('input', {
    type: 'file',
    accept: '.txt,text/plain',
    class: 'visually-hidden',
    'aria-label': '选择库存文件',
  })
  const entry = field(required ? '卡密库存' : '添加库存（可选）', 'codes', {
    required,
    rows: 5,
    class: 'inventory mono',
    placeholder: '每行一条卡密，支持粘贴或导入 TXT',
    autocomplete: 'off',
    spellcheck: 'false',
    autocorrect: 'off',
    autocapitalize: 'off',
  })
  const input = entry.querySelector('textarea')
  const reveal = button(
    '显示卡密',
    null,
    () => {
      const visible = input.classList.toggle('exposed')
      reveal.textContent = visible ? '隐藏卡密' : '显示卡密'
      reveal.setAttribute('aria-pressed', String(visible))
    },
    'compact quiet',
  )
  function mask() {
    input.classList.remove('exposed')
    reveal.textContent = '显示卡密'
    reveal.setAttribute('aria-pressed', 'false')
  }
  mask()
  const update = () => {
    const { codes, duplicates, invalid, blank } = parseCodes(input.value)
    input.dataset.count = String(codes.length)
    reveal.hidden = !input.value
    if (reveal.hidden) mask()
    count.replaceChildren(
      label(codes.length + ' 条可导入'),
      (duplicates > 0 && hint('忽略重复 ' + duplicates + ' 条')) || '',
      (blank > 0 && hint('忽略空行 ' + blank + ' 条')) || '',
      (invalid > 0 && div('bad-text', invalid + ' 条格式有误')) || '',
    )
    input.setCustomValidity(invalid ? message(new Problem('invalid_codes')) : '')
  }
  file.addEventListener('change', async () => {
    const picked = file.files[0]
    if (!picked) return
    file.value = ''
    input.readOnly = true
    file.disabled = true
    try {
      if (picked.size > maxBytes) throw new Problem('invalid_file')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await picked.arrayBuffer())
      if (text.includes('\0')) throw new Problem('invalid_file')
      input.value += (input.value ? '\n' : '') + text
      input.dispatchEvent(new Event('input', { bubbles: true }))
    } catch {
      count.replaceChildren(div('bad-text', message(new Problem('invalid_file'))))
    } finally {
      input.readOnly = false
      file.disabled = false
    }
  })
  input.addEventListener('input', update)
  update()
  const group = div(
    'stock-entry',
    el('label', { class: 'file-load' }, file, icon('upload'), '导入 TXT'),
    entry,
    div('spread stock-actions', count, reveal),
    hint('仅导入本店独占的未售卡密。每条不超过 500 字，按每批 25 条提交。'),
  )
  group.addEventListener('focusout', (event) => {
    if (!group.contains(event.relatedTarget)) mask()
  })
  return group
}

export function progressArea() {
  return div(
    'progress-area',
    el('progress', { max: 1, value: 0, hidden: true }),
    el('small', { role: 'status' }),
  )
}

export function stockOf(target, mandatory = false) {
  const input = control(target, 'codes')
  if (input.readOnly) throw new Problem('file_pending')
  return validateCodes(input.value, mandatory)
}

export async function saveWithStock(ctx, target, { stock, create, id, share, active, title }) {
  const progress = target.querySelector('progress')
  const status = target.querySelector('[role=status]')
  const total = stock.codes.length
  let saved
  const showProgress = ({ id, added, processed }) => {
    saved = { id, added, processed }
    progress.hidden = total <= 25
    progress.max = total || 1
    progress.value = processed
    status.textContent = total ? '已处理 ' + processed + ' / ' + total + ' 条，新增 ' + added + ' 条' : ''
  }
  try {
    const result = await sendBatches({
      create,
      id,
      codes: stock.codes,
      report: showProgress,
      stock: (id, codes) => {
        if (!target.isConnected) throw new Problem('uncertain')
        return api('/stock', { id, codes })
      },
    })
    control(target, 'codes').value = ''
    const skipped = total - result.added + stock.duplicates
    const detail = total
      ? '新增 ' + result.added + ' 条库存' + (skipped ? '，跳过重复 ' + skipped + ' 条' : '')
      : ''
    if (share && active) {
      await ctx.sync('products', '', { title, detail, id: result.id })
    } else await ctx.sync('products', [title, detail].filter(Boolean).join(' · '))
  } catch (error) {
    if (error?.code === 'unauthorized' || !target.isConnected) throw error
    if (saved || error?.code === 'uncertain') {
      ctx.invalidate()
      const actions = div('stack')
      if (saved) {
        const path = 'products/' + validId(saved.id) + '/stock'
        actions.append(
          banner('商品已保存。' + status.textContent + '。' + message(error), 'warn'),
          hint('保留原文件，到这款商品的补货页重新导入。已入库的卡密会自动跳过。'),
          button('打开补货页', 'upload', () => ctx.sync(path), 'primary'),
        )
      } else {
        actions.append(
          banner(message(error)),
          button('刷新并核对商品', 'refresh', () => ctx.sync('products')),
        )
      }
      target.replaceWith(panel(...actions.childNodes))
      return
    }
    throw error
  }
}

export function receiptPanel(info, { shop, products, deliveryApiReady }) {
  const id = validId(info.id)
  const item = products.find((product) => product.id === id && product.source === 'local')
  if (!item) return banner('商品已保存，请刷新列表核对商品状态。')
  const manual = item.fulfillment === 'manual'
  const available = isDigital(item) || (manual && item.stock === null) || (Number.isSafeInteger(item.stock) && item.stock > 0)
  const edit = '#products/' + id
  const actions = row()
  let note
  let href
  if (apiBlocked(item, deliveryApiReady === true)) {
    note = '交付接口暂不可用。请先核对设置，再分享商品。'
    actions.append(link('核对 API 设置', edit, 'edit', 'button primary'))
  } else if (!available) {
    note = manual ? '剩余可接单量为零，买家暂时无法下单。' : '暂无可售卡密，补货后才能接单。'
    actions.append(manual
      ? link('调整接单量', edit, 'edit', 'button primary')
      : link('导入卡密', edit + '/stock', 'upload', 'button primary'))
  } else if (!item.active) {
    note = '商品已下架，上架后才能接单。'
    actions.append(link('核对商品资料', edit, 'edit', 'button primary'))
  } else if (!shop?.open) {
    note = '店铺已暂停接单，恢复营业后再分享商品。'
    actions.append(link('设置营业状态', '#settings', 'settings', 'button primary'))
  } else {
    href = '/p/' + id
    actions.append(storefront('查看商品', href, 'button primary'))
    if (!manual && !isDigital(item)) actions.append(link('继续补货', edit + '/stock', 'upload'))
  }
  const saved = info.opened ? '店铺已开通，商品已保存' : '商品已保存'
  const container = panel(
    heading(
      row(icon('checkRing'), href ? info.title : saved),
      button('收起', 'close', () => container.remove(), 'quiet compact'),
    ),
    stack(
      label(item.name),
      info.detail && hint(info.detail),
      note && hint(note),
      href && copyLine('商品直链', location.origin + href, 'share-link'),
    ),
    actions,
  )
  container.classList.add('receipt-panel')
  return container
}
