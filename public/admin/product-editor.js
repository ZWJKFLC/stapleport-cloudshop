import { api } from './api.js'
import { deliveryNotice, digitalLabels, digitalPanel, digitalPayload, isDigital, validContent } from './digital.js'
import { discardNotice, questionEditor, questionPayload } from './manual-fields.js'
import { disabledTiers } from './promotions.js'
import { saleEditor, stopsSale } from './sale.js'
import { amount, belowCost, idPattern, money, Problem, required, validId, retailMinimum } from './values.js'
import {
  badge,
  banner,
  button,
  checked,
  code,
  control,
  decision,
  div,
  el,
  field,
  fold,
  form,
  heading,
  hint,
  link,
  panel,
  priceAttrs,
  read,
  row,
  storefront,
  submit,
  titleBar,
  toggle,
} from './ui.js'
import { progressArea, saveWithStock, stockInput, stockOf } from './stock.js'

export const isManual = (item) => item.source === 'local' && item.fulfillment === 'manual'
export const hasInventory = (item) => item.source === 'local' && (item.fulfillment == null || item.fulfillment === 'auto')
export const inventoryLink = (item) =>
  link('库存', '#inventory/' + validId(item.id), 'box', 'button compact')

export const stockDisplays = new Map([
  ['exact', '显示剩余数量'],
  ['status', '仅显示有货或售罄'],
  ['range', '分档显示库存'],
  ['hidden', '仅显示售罄'],
])

export const stockDisplayHelp = {
  exact: '买家可查看实际剩余数量。不限量或数量未知时只显示有货。',
  status: '买家只能看到有货或售罄，不能查看剩余数量。',
  range: '1–5 件显示「余量不多」，6–20 件显示「库存适中」，21 件起显示「库存充足」。不限量或数量未知时只显示有货。',
  hidden: '有货时不显示库存标签，售罄时仍会提示买家。',
}

export function stockDisplayField(value = 'exact', onchange) {
  return field('库存展示', 'stockDisplay', { value, choices: [...stockDisplays], onchange })
}

export async function loadProductForEdit(item) {
  const paid = isDigital(item) && item.fulfillment === 'content'
  if (!item.hasInstructions && !paid) return item
  const { version, instructions, content } = await api('/products/' + validId(item.id) + '/instructions')
  if (!Number.isSafeInteger(version) || version !== item.version) throw new Problem('conflict')
  if (typeof instructions !== 'string' || (item.hasInstructions && !instructions.trim()) || instructions.length > 2000 ||
    (paid && !validContent(content)))
    throw new Problem('unavailable')
  return { ...item, instructions, ...(paid && { content }) }
}

function integer(value, min, max) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max)
    throw new Problem('bad_request')
  return number
}

export function productPayload(target, item) {
  const local = !item || item.source === 'local'
  const mode = item ? (local ? item.fulfillment ?? 'auto' : 'auto') : read(target, 'fulfillment')
  if (mode !== 'manual' && mode !== 'auto' && !digitalLabels.has(mode)) throw new Problem('bad_request')
  const product = {
    name: required(read(target, 'name')),
    category: read(target, 'category'),
    description: read(target, 'description'),
    price: amount(read(target, 'price')),
    active: checked(target, 'active'),
    group: read(target, 'group'),
    variant: read(target, 'variant'),
    rank: integer(read(target, 'rank') || '0', 0, 9999),
    maxQuantity: local && mode === 'auto' ? integer(read(target, 'maxQuantity'), 1, 10) : 1,
    stockDisplay: read(target, 'stockDisplay'),
    seoTitle: read(target, 'seoTitle'),
    seoDescription: read(target, 'seoDescription'),
  }
  if (!!product.group !== !!product.variant) throw new Problem('invalid_variant')
  if (!stockDisplays.has(product.stockDisplay)) throw new Problem('bad_request')
  if (item?.hasInstructions && !item.instructions) throw new Problem('conflict')
  const instructions = read(target, 'instructions')
  if (!item || instructions !== (item.instructions ?? '').replace(/\r\n?/g, '\n'))
    product.instructions = instructions
  if (item) product.id = validId(item.id)
  if (item?.version !== undefined) product.version = item.version
  if (digitalLabels.has(mode)) {
    Object.assign(product, digitalPayload(target, item, mode))
  } else if (mode === 'manual') {
    product.fulfillment = 'manual'
    Object.assign(product, questionPayload(target, item))
    const value = read(target, 'capacity')
    const capacity = value ? integer(value, 0, 999999) : null
    if (!item || item.stock !== capacity) {
      product.capacity = capacity
      if (item) {
        if (item.stock !== null && !Number.isSafeInteger(item.stock)) throw new Problem('conflict')
        product.expectedStock = item.stock
      }
    }
  } else if (local) {
    const wholesale = read(target, 'wholesale')
    product.wholesale = wholesale ? amount(wholesale, 'wholesale') : ''
  }
  return product
}

async function saveProduct(ctx, target, item, sale, manual, automatic, digital) {
  const product = productPayload(target, item)
  const draft = digital.get(product.fulfillment)
  if (draft?.blocked(product.active))
    throw new Problem(product.fulfillment === 'api' ? 'api_not_configured' : 'file_unavailable')
  const file = draft?.selectedFile?.()
  if (draft?.selectedFile && (file?.id ?? null) !== product.fileId) throw new Problem('file_unavailable')
  const notice = discardNotice(product, manual, automatic, target, digital)
  if (notice && !(await decision('只保存当前交付设置？', notice, '继续保存'))) return
  const change = deliveryNotice(item, product, file)
  if (change && !(await decision('更改交付内容？', change, '确认更改', false))) return
  const discard = sale?.changed() ? '继续会放弃下方尚未保存的活动价修改。' : ''
  if (stopsSale(item, product.price)) {
    const detail = '零售价改为 ' + money(product.price) + ' 后，' + money(item.sale.price) + ' 的活动价将停用。' + discard
    if (!(await decision('停止限时活动并保存商品？', detail, '停止活动并保存'))) return
  } else if (discard && !(await decision('仅保存商品资料？', discard, '仅保存商品'))) return
  const disabled = disabledTiers(item?.tiers, product.price, product.maxQuantity)
  if (disabled.length) {
    const tiers = disabled.map((tier) => '满 ' + tier.quantity + ' 件').join('、')
    const detail = '按新的单价和限购数量，以下阶梯价将停用：' + tiers + '。'
    if (!(await decision('停用不再适用的阶梯价？', detail, '停用并保存'))) return
  }
  if (product.wholesale && product.wholesale !== item?.wholesale) {
    const detail = '已授权的分销商将能以 ' + money(product.wholesale) + ' 的单价采购本商品，消耗本店库存。'
    if (!(await decision('设置分销供货价？', detail, '确认供货'))) return
  }
  if (
    item &&
    item.source !== 'local' &&
    product.active &&
    belowCost(product.price, { currency: item.currency, price: item.cost }) &&
    !(await decision(
      '售价低于供货成本',
      '这款商品的已确认成本为 ' + money(item.cost, item.currency) + '。请核对上游报价和售价。',
      '仍然保存',
    ))
  )
    return
  if (
    item?.active &&
    !product.active &&
    !(await decision('下架这款商品？', '买家将无法新购。已创建订单仍需处理。', '确认下架'))
  )
    return
  const title = item ? '商品已更新' : product.active ? '商品已上架' : '商品已保存'
  if (item ? hasInventory(item) : !product.fulfillment)
    return saveWithStock(ctx, target, {
      stock: stockOf(target),
      share: !item,
      active: product.active,
      title,
      create: (codes) => api('/product', { ...product, codes }),
    })
  let result
  try {
    result = await api('/product', product)
    if (!item && (typeof result.id !== 'string' || !idPattern.test(result.id))) throw new Problem('uncertain')
  } catch (error) {
    if (item || error?.code !== 'uncertain' || !target.isConnected) throw error
    ctx.invalidate()
    target.replaceWith(
      panel(
        banner('未收到创建结果，请先核对商品列表，避免重复创建。'),
        button('刷新并核对商品', 'refresh', () => ctx.sync('products')),
      ),
    )
    return
  }
  if (!item && product.active) return ctx.sync('products', '', { title, id: result.id })
  return ctx.sync('products', title)
}

function manualPanel(item) {
  return panel(
    heading('人工交付', badge('每单 1 份')),
    hint('核实收款后，请到订单中交付。此类商品不支持自动发卡和分销。'),
    field(
      '剩余可接单量',
      'capacity',
      { type: 'number', min: 0, max: 999999, step: 1, value: item?.stock, placeholder: '留空不限量' },
      '填剩余名额，0 表示当前无余量。未付款订单过期会回补，要暂停接单请下架商品。',
    ),
    questionEditor(item),
  )
}

function automaticPanel(item) {
  return panel(
    heading('卡密与分销', item && inventoryLink(item)),
    stockInput(),
    field(
      '分销供货价（可选）',
      'wholesale',
      { ...priceAttrs, value: item?.wholesale, required: false, placeholder: '留空关闭分销' },
      '仅授权的分销商可以按此价格采购。',
    ),
    item && (item.maxQuantity ?? 10) > 1 &&
      row(
        hint(item.tiers?.length ? '已设 ' + item.tiers.length + ' 档阶梯价' : '暂未设置阶梯价'),
        link('管理阶梯价', '#coupons/tiers?product=' + validId(item.id), 'coupon', 'text-link'),
      ),
  )
}

function optionsPanel(products, item, quantity) {
  const groups = new Set(products.map((p) => p.group).filter(Boolean))
  const display = item?.stockDisplay ?? 'exact'
  const help = el('small', { class: 'muted', 'aria-live': 'polite' }, stockDisplayHelp[display])
  const options = fold(
    '规格、排序、限购与库存展示',
    div(
      'duo',
      field('规格组', 'group', {
        value: item?.group, maxlength: 48, list: 'product-groups', placeholder: '例如，设计素材包',
      }),
      field('规格名称', 'variant', { value: item?.variant, maxlength: 32, placeholder: '例如，商用版' }),
    ),
    el('datalist', { id: 'product-groups' }, [...groups].map((value) => el('option', { value }))),
    hint('同组商品互为规格，商品名称可以不同。请为每个规格单独建商品、定价和备货。'),
    div(
      'cost-fields',
      field(
        '排序值',
        'rank',
        { type: 'number', min: 0, max: 9999, step: 1, value: item?.rank ?? 0 },
        '数值越大越靠前。',
      ),
      quantity,
      stockDisplayField(display, (event) => {
        help.textContent = stockDisplayHelp[event.target.value]
      }),
    ),
    help,
  )
  return panel(
    options,
    fold(
      '交付后说明与搜索优化',
      field(
        '交付后说明',
        'instructions',
        {
          value: item?.instructions, rows: 4, maxlength: 2000, autocomplete: 'off', spellcheck: 'false',
          placeholder: '填写使用步骤或售后指引',
        },
        '仅在交付后展示给买家。请勿填写独享卡密。',
      ),
      field('搜索标题（SEO）', 'seoTitle', { value: item?.seoTitle, maxlength: 80 }),
      field('搜索摘要（SEO）', 'seoDescription', { value: item?.seoDescription, maxlength: 180 }),
    ),
  )
}

function validateVariants(editor) {
  const group = control(editor, 'group')
  const variant = control(editor, 'variant')
  const validate = () => {
    group.setCustomValidity(variant.value.trim() && !group.value.trim() ? '请同时填写规格组。' : '')
    variant.setCustomValidity(group.value.trim() && !variant.value.trim() ? '请同时填写规格名称。' : '')
  }
  group.addEventListener('input', validate)
  variant.addEventListener('input', validate)
  validate()
  editor.addEventListener(
    'invalid',
    (event) => {
      const section = event.target.closest('details')
      if (section) section.open = true
    },
    true,
  )
}

export function productEditor(ctx, item, source = '自有商品', upstream) {
  const automatic = (!item || hasInventory(item)) && automaticPanel(item)
  const manual = (!item || isManual(item)) && manualPanel(item)
  const digital = new Map()
  const save = submit(item ? '保存商品' : '创建商品')
  const availability = toggle('上架销售', 'active', item?.active ?? true, '余量为 0 时买家无法下单。')
  let update = () => {}
  function choose(mode) {
    if (!digitalLabels.has(mode)) return mode === 'manual' ? manual : automatic
    if (!digital.has(mode)) digital.set(mode, digitalPanel(ctx, item, mode, () => update()))
    return digital.get(mode).view
  }
  const delivery = div('stack', upstream || choose(item?.fulfillment))
  const quantity = automatic && el(
    'fieldset',
    {},
    field('每单限购', 'maxQuantity', {
      value: String(item?.maxQuantity ?? 10),
      choices: Array.from({ length: 10 }, (_, i) => [String(i + 1), i + 1 + ' 份']),
    }),
  )
  const editor = form(
    'product',
    (target) => saveProduct(ctx, target, item, sale, manual, automatic, digital),
    panel(
      heading('商品资料', badge(source)),
      item?.migrationSku && hint(code('迁店 SKU ' + item.migrationSku)),
      !item && field(
        '交付方式',
        'fulfillment',
        {
          value: 'auto',
          choices: [
            ['auto', '自动发卡'],
            ['manual', '人工交付'],
            ...digitalLabels,
          ],
        },
        '创建后无法切换交付方式。',
      ),
      field('商品名称', 'name', { value: item?.name, required: true, maxlength: 80 }),
      div(
        'duo',
        field('单价', 'price', { ...priceAttrs, value: item?.price }),
        field('分类（可选）', 'category', { value: item?.category, maxlength: 32 }),
      ),
      hint('每单实付至少 ' + retailMinimum + ' USDT。收款方承担归集费。'),
      item?.source === 'local' && div(
        'row sale-link',
        button('限时活动价', 'coupon', () => sale.focus(), 'compact'),
        hint('修改零售价会停止已有活动，修改其他资料不影响活动。'),
      ),
      field('商品说明', 'description', { value: item?.description, rows: 4, maxlength: 800 },
        (!item || isDigital(item)) && '商品说明公开可见，请勿填写付费正文或其他私有资料。'),
      availability,
    ),
    delivery,
    optionsPanel(ctx.data.products, item, quantity),
    automatic && progressArea(),
    row(save, link('取消', '#products')),
  )
  const option = !item && control(editor, 'fulfillment')
  const active = control(editor, 'active')
  update = () => {
    const draft = digital.get(item ? item.fulfillment : option.value)
    availability.querySelector('small').textContent = draft
      ? '不限量，每单 1 份。买家需单独下单。' : '余量为 0 时买家无法下单。'
    save.disabled = !!draft?.blocked(active.checked)
    if (option) option.disabled = !!draft?.writing?.()
  }
  active.addEventListener('change', update)
  editor.addEventListener('input', () => {
    if (digital.size) ctx.markChanged?.(true)
  })
  if (!item) {
    option.addEventListener('change', () => {
      delivery.replaceChildren(choose(option.value))
      quantity.hidden = option.value !== 'auto'
      quantity.disabled = quantity.hidden
      update()
    })
  }
  update()
  validateVariants(editor)
  const sale = item?.source === 'local' ? saleEditor(ctx, item, editor) : null
  return div(
    'stack single',
    titleBar(
      item ? '编辑商品' : '添加商品',
      item?.id,
      item?.active && storefront('查看商品', '/p/' + item.id),
    ),
    editor,
    sale?.view,
  )
}
