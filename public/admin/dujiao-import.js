import { retailMinimum } from './values.js'
import { readDujiaoFile } from './dujiao-file.js'
import { MigrationFault } from './migration.js'
import {
  badge, banner, button, code, div, el, field, fieldError, fold, form, heading, hint, icon,
  label, link, panel, perform, priceAttrs, read, row, stack, submit, titleBar,
} from './ui.js'

const manual = '#products/migration'
const columns = ['id', 'secret', 'status', 'product_id', 'sku_id', 'order_id', 'batch_id', 'created_at']
const issue = (error) =>
  error instanceof MigrationFault ? error.message : '暂时无法处理这份表格，请检查文件后重试。'

function chooseFile(onRead) {
  const notice = el('div', { role: 'alert', tabindex: -1 })
  const file = el('input', {
    id: 'dujiao-file',
    class: 'visually-hidden',
    type: 'file',
    accept: '.csv',
    'aria-label': '选择 Dujiao-Next 卡密 CSV',
    onchange: () => {
      const selected = file.files[0]
      file.value = ''
      if (selected) return load([selected])
    },
  })
  function load(files) {
    if (file.disabled) return
    return perform(file, async () => {
      notice.replaceChildren()
      try {
        if (files.length !== 1) throw new MigrationFault(null, '请一次选择一个 CSV 文件。')
        const data = await readDujiaoFile(files[0])
        if (file.isConnected) onRead(data)
      } catch (error) {
        if (!file.isConnected) return
        notice.replaceChildren(banner(issue(error), 'bad'))
        notice.focus({ preventScroll: true })
        notice.scrollIntoView({ block: 'nearest' })
      }
    })
  }
  const drop = el(
    'label',
    {
      class: 'migration-drop',
      ondragover: (event) => {
        event.preventDefault()
        drop.classList.add('is-over')
      },
      ondragleave: () => drop.classList.remove('is-over'),
      ondrop: (event) => {
        event.preventDefault()
        drop.classList.remove('is-over')
        return load(event.dataTransfer.files)
      },
    },
    file,
    div('emblem', icon('upload')),
    div('tight', label('选择或拖入卡密表格'), hint('UTF-8 · CSV · 最大 2 MiB')),
    el('span', { class: 'button primary' }, '选择文件'),
  )
  return div(
    'duo align-top migration-setup',
    panel(
      heading('读取原始 CSV', badge('本机解析', 'mint')),
      drop,
      notice,
      hint('每份最多 2,000 行数据、200 款可用商品规格。'),
      div('safety', icon('shield'), hint('本页不回显或保存卡密，不向外站发送文件。确认迁入后才将商品资料和可用卡密提交到本店。')),
    ),
    panel(
      heading('核对导出格式', badge('仅限八列')),
      div('tight',
        label('在 Dujiao-Next 选择普通 CSV 导出'),
        hint('不要使用「出库」，以免旧店将卡密标为已用或删除。以下英文表头各一列，顺序不限。'),
        div('dujiao-headers', columns.map((key, i) => code(key + (i < columns.length - 1 ? ',' : '')))),
      ),
      div('tight',
        label('只迁入未分配的可用卡密'),
        hint('仅接受 status 为 available 且 order_id 为空的行。卡密或卡密编号重复时整表拒绝，跨状态重复也需先核查。'),
      ),
      div('tight',
        hint('旧版或格式不明的表格请先人工核对未售状态，再按六列模板整理。'),
        row(link('手动整理六列表格', manual, 'arrow', 'button compact')),
      ),
    ),
  )
}

function groupFields(group, index, existing, clearIssue) {
  const sku = field('本店 SKU', 'sku' + index, {
    required: true, maxlength: 48, value: group.sku, spellcheck: 'false', autocapitalize: 'off',
  })
  const name = field('商品名称', 'name' + index, { required: true, maxlength: 80 })
  const price = field('单价', 'price' + index, priceAttrs)
  const category = field('分类', 'category' + index, { maxlength: 32 })
  const description = field('商品说明', 'description' + index, { rows: 3, maxlength: 800 })
  const controls = {
    name: name.querySelector('input'),
    price: price.querySelector('input'),
    category: category.querySelector('input'),
    description: description.querySelector('textarea'),
  }
  const input = sku.querySelector('input')
  const reuse = div('dujiao-match')
  let applied
  function match() {
    const product = existing.get(input.value.trim())
    if (applied && product !== applied) {
      for (const [key, control] of Object.entries(controls)) {
        if (control.value === String(applied[key] ?? '')) control.value = ''
      }
      applied = null
    }
    reuse.replaceChildren()
    if (!product) return
    const fill = button('沿用本店资料', 'copy', () => {
      for (const [key, control] of Object.entries(controls)) control.value = product[key] ?? ''
      applied = product
      clearIssue()
      controls.price.focus()
    }, 'compact dujiao-reuse')
    reuse.append(hint('本店已有同 SKU 商品「' + product.name + '」。沿用会覆盖本组资料，请复核单价。'), fill)
  }
  input.addEventListener('input', match)
  match()
  return el(
    'section',
    { class: 'dujiao-group', 'aria-label': '商品 ' + group.productId + ' 规格 ' + group.skuId },
    div('spread',
      row(label('商品 ' + group.productId), hint('规格 ' + group.skuId)),
      badge(group.count + ' 条可用', 'mint'),
    ),
    div('dujiao-fields', sku, name, price),
    reuse,
    fold('分类与说明（选填）', category, description),
  )
}

function mapping({ groups, counts, toMigration }, products, reset, showReview) {
  const stat = (text, value) => div('tight', hint(text), label(value))
  const summary = panel(
    heading('筛选结果', button('重选文件', 'refresh', reset, 'compact')),
    div('migration-summary',
      stat('总行数', counts.total),
      stat('已跳过', counts.total - counts.available),
      stat('商品规格', groups.length),
      stat('可用卡密', counts.available),
    ),
    div('dujiao-skipped',
      hint('已占用 ' + counts.reserved),
      hint('已使用 ' + counts.used),
      hint('已关联订单 ' + counts.linked),
      hint('状态不明 ' + counts.unknown),
    ),
  )
  if (!groups.length)
    return stack(summary, banner('没有符合条件的卡密。仅迁入状态为 available 且订单号为空的行。', 'neutral'))
  const existing = new Map(products.filter((p) => p.source === 'local' && p.migrationSku)
    .map((p) => [p.migrationSku, p]))
  function preview(target) {
    const entries = groups.map((_, index) => ({
      sku: read(target, 'sku' + index),
      name: read(target, 'name' + index),
      price: read(target, 'price' + index),
      category: read(target, 'category' + index),
      description: read(target, 'description' + index),
    }))
    try {
      showReview(toMigration(entries))
    } catch (error) {
      fieldError(target, issue(error))
    }
  }
  const clearIssue = () => notice.replaceChildren()
  const editor = form('dujiao-map', preview,
    groups.map((group, i) => groupFields(group, i, existing, clearIssue)),
    div('spread', hint('下一步先预览，确认前不会入库。'), submit('预览迁店', 'arrow')),
  )
  const notice = editor.querySelector('[role=alert]')
  editor.addEventListener('input', clearIssue)
  return stack(summary, panel(
    div('tight',
      heading('补全商品资料'),
      hint('每个规格使用独立的本店 SKU，可修改。请自行核对 USDT 单价，范围为 ' + retailMinimum + ' 至 1,000,000，最多 6 位小数。'),
      hint('商品资料将公开展示，请勿填入卡密。'),
    ),
    editor,
  ))
}

export function dujiaoImport(ctx, showReview) {
  const title = titleBar(
    '从 Dujiao-Next 迁店',
    '导入卡密管理导出的八列 CSV，按原商品和规格分组。',
    link('返回表格迁店', manual, 'back', 'button compact'),
  )
  if (ctx.demo) return stack(title, banner('演示店不开放卡密导入，请在自己的店铺操作。', 'neutral'))
  const stage = el('div', { class: 'dujiao-stage', tabindex: -1 })
  function display(content) {
    stage.replaceChildren(content)
    stage.focus({ preventScroll: true })
    stage.scrollIntoView({ block: 'start' })
  }
  function onRead(data) {
    display(mapping(data, ctx.data.products, () => display(chooseFile(onRead)), showReview))
  }
  stage.append(chooseFile(onRead))
  return stack(
    title,
    banner('请先停止旧店销售和分配这批库存，避免重复发货。本页不会连接旧店、转出库存或更改旧店状态。'),
    stage,
  )
}
