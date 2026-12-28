import { api } from './api.js'
import {
  retailMinimum,
  Problem,
  amount,
  batchPricing,
  belowCost,
  message,
  money,
  offerPayload,
  required,
  safeOrigin,
  supplierCredentials,
  validId,
} from './values.js'
import {
  act,
  badge,
  banner,
  button,
  checked,
  code,
  control,
  decision,
  div,
  el,
  empty,
  field,
  fieldError,
  fold,
  form,
  heading,
  hint,
  label,
  link,
  panel,
  priceAttrs,
  read,
  row,
  secretAttrs,
  stack,
  submit,
  titleBar,
  toggle,
} from './ui.js'
import { sourceLabel, stockLabel } from './products.js'

function connect(ctx) {
  const help = hint('')
  const kind = field('供货类型', 'kind', {
    choices: [
      ['peer', 'CloudShop 商店'],
      ['dujiao', '独角 · Dujiao-Next'],
    ],
  })
  const select = kind.querySelector('select')
  const update = () => {
    help.textContent =
      select.value === 'peer'
        ? '请向上游商店申请分销授权，取得配套的 Key 和 Secret。'
        : '使用独角上游开放的对接凭证，余额充值和换汇在对方站点处理。'
  }
  select.addEventListener('change', update)
  update()
  return form(
    'supplier',
    async (target) => {
      const kind = read(target, 'kind')
      const body = {
        name: required(read(target, 'name')),
        kind,
        origin: safeOrigin(read(target, 'origin')),
        ...supplierCredentials(kind, read(target, 'key'), read(target, 'secret')),
      }
      if (body.origin === location.origin) throw new Problem('invalid_supplier_origin')
      if (
        !(await decision(
          '确认连接供应商？',
          stack(code(body.origin), hint('核对上游域名。连接时将向此站点发送认证信息，并在本店保存凭据。')),
          '确认连接',
        ))
      )
        return
      control(target, 'key').value = ''
      control(target, 'secret').value = ''
      const result = await api('/supplier', body)
      return ctx.sync(result.id ? 'suppliers/' + validId(result.id) : 'suppliers', '供应商已连接')
    },
    kind,
    help,
    field('供应商名称', 'name', { required: true, maxlength: 48 }),
    field(
      '站点根地址',
      'origin',
      {
        required: true,
        type: 'url',
        maxlength: 266,
        placeholder: 'https://supply.example.com',
        autocapitalize: 'off',
      },
      '仅填写受信任的 HTTPS 域名，不带接口路径。',
    ),
    field('API Key', 'key', { ...secretAttrs, maxlength: 256 }),
    field(
      'API Secret',
      'secret',
      { ...secretAttrs, maxlength: 512 },
      '仅使用上游签发的对接凭据，请勿输入钱包私钥。',
    ),
    submit('验证并连接', 'link'),
  )
}

function supplierRow(supplier) {
  const href = '#suppliers/' + validId(supplier.id)
  return div(
    'record stack',
    div(
      'spread',
      row(label(supplier.name), badge(sourceLabel(supplier.kind))),
      code(supplier.currency || '—'),
    ),
    div('tight', code(supplier.origin), hint(code(supplier.id))),
    div(
      'spread',
      label(supplier.balance == null ? '余额未知' : '余额 ' + money(supplier.balance, supplier.currency)),
      row(
        supplier.kind === 'peer' && link('预存', href + '/topup', 'wallet', 'button compact'),
        link('打开目录', href, 'supplier', 'button compact primary'),
      ),
    ),
  )
}

export async function suppliersPage(ctx, id, mode) {
  if (!id) {
    const suppliers = ctx.data.suppliers
    return stack(
      titleBar('供应商', '按上游币种采购，商品以 USDT 标价。买家按订单指定的网络和币种付款。'),
      div(
        'split',
        panel(
          heading('已连接', badge(suppliers.length)),
          suppliers.length
            ? div('records', suppliers.map(supplierRow))
            : empty('supplier', '尚未连接供应商', '可连接另一家 CloudShop 或兼容的独角站点。'),
          hint('打开目录查看上游库存和余额。已导入的商品可在「商品库存」单独刷新。'),
        ),
        panel(heading('连接供应商'), connect(ctx)),
      ),
    )
  }
  const supplier = ctx.data.suppliers.find((s) => s.id === validId(id))
  if (!supplier) throw new Problem('not_found')
  if (mode === 'topup' && supplier.kind === 'peer')
    return (await import('./topup.js')).topupPage(ctx, supplier)
  const page = Number(ctx.params.get('page')) || 1
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new Problem('bad_request')
  const data = await api('/suppliers/' + id + '/catalogue?page=' + page)
  if (supplier.balance !== data.balance || supplier.currency !== data.currency) ctx.invalidate()
  const base = '#suppliers/' + id
  return stack(
    row(link('所有供应商', '#suppliers', 'back', 'button quiet compact')),
    titleBar(
      supplier.name,
      code(supplier.origin),
      row(
        supplier.kind === 'peer' && link('预存 USDT', base + '/topup', 'wallet'),
        act('更新目录', 'refresh', () => ctx.sync()),
      ),
    ),
    panel(
      div(
        'spread',
        row(heading('供货目录'), badge(sourceLabel(supplier.kind))),
        label(
          data.balance == null ? '余额未知 · ' + data.currency : '余额 ' + money(data.balance, data.currency),
        ),
      ),
      data.balance == null && banner('无法核实采购余额，请先联系供应商核对。'),
      banner(
        '上游按 ' + data.currency + ' 结算，本店售价使用 USDT。请自行核算成本和汇率，不会自动换汇。',
        data.currency === 'USDT' ? 'neutral' : 'warn',
      ),
      data.items.length
        ? catalogue(ctx, supplier, data.items, data.currency)
        : empty('supplier', '本页没有可导入规格', '仅显示支持自动交付的商品。'),
      div(
        'spread',
        hint('第 ' + data.page + ' 页 · 本页 ' + data.items.length + ' 个规格'),
        row(
          data.page > 1 && link('上一页', base + '?page=' + (data.page - 1), 'back'),
          data.hasMore && link('下一页', base + '?page=' + (data.page + 1), 'right'),
        ),
      ),
    ),
  )
}

export function catalogueMatches(supplierId, products, items) {
  const key = (productId, skuId) => JSON.stringify([productId, skuId])
  const linked = new Map(
    products
      .filter((p) => p.source !== 'local' && p.supplierId === supplierId && p.upstreamId && p.skuId)
      .map((p) => [key(p.upstreamId, p.skuId), p]),
  )
  const counts = new Map()
  const keys = items.map((item) => key(item.productId, item.skuId))
  for (const id of keys) counts.set(id, (counts.get(id) || 0) + 1)
  return items.map((item, index) => ({
    item,
    current: linked.get(keys[index]),
    duplicate: counts.get(keys[index]) > 1,
  }))
}

export function importOffer({ item, current, duplicate }, price, fields) {
  if (duplicate || (current && !Number.isSafeInteger(current.updatedAt))) throw new Problem('conflict')
  const payload = offerPayload(item, price, current ? { active: current.active } : fields)
  if (!current) return { ...payload, existingId: null }
  return { ...payload, existingId: validId(current.id), expectedUpdated: current.updatedAt }
}

function priceRow(match, index, update) {
  const { item, current, duplicate } = match
  const check = el('input', {
    type: 'checkbox',
    name: 'selected',
    value: index,
    onchange: update,
    disabled: duplicate,
    'aria-label': '选择 ' + item.name,
  })
  const input = el('input', {
    name: 'price-' + index,
    inputmode: 'decimal',
    maxlength: priceAttrs.maxlength,
    placeholder: '填售价',
    'aria-label': item.name + ' 售价（USDT）',
    autocomplete: 'off',
    disabled: true,
    value: current?.price,
  })
  const note = div('import-result', duplicate && badge('同一规格重复出现，请核对上游目录', 'amber'))
  const node = div(
    'catalogue-row',
    el(
      'label',
      { class: 'choice' },
      check,
      div(
        'tight',
        label(item.name),
        hint(code('ID ' + item.productId + ' · SKU ' + item.skuId)),
        current &&
          row(
            badge(current.active ? '已导入 · 上架' : '已导入 · 下架'),
            hint('本店 ' + money(current.price)),
          ),
      ),
    ),
    div('tight', label(money(item.price, item.currency)), hint('库存 ' + stockLabel(item.stock))),
    div('suffix', input, hint('USDT')),
    note,
  )
  return { check, input, node, note, ...match }
}

function pricingTool(currency, selected) {
  const direct = currency === 'USDT'
  const feedback = el('div', { role: 'status' })
  const clear = () => feedback.replaceChildren()
  const options = {
    inputmode: 'decimal',
    autocomplete: 'off',
    oninput: clear,
    onkeydown: (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      calculate.click()
    },
  }
  const calculate = button('按成本填入售价', 'check', () => {
    const editor = calculate.form
    const chosen = selected()
    try {
      const { prices, raised } = batchPricing(
        chosen.map((line) => line.item),
        currency,
        {
          rate: direct ? '' : read(editor, 'costRate'),
          percent: read(editor, 'markupRate'),
          flat: read(editor, 'markupFlat'),
        },
      )
      chosen.forEach(({ input }, index) => {
        input.value = prices[index]
      })
      editor.querySelector('[role=alert]').replaceChildren()
      feedback.replaceChildren(
        banner(
          '已填入 ' +
            prices.length +
            ' 个售价，尚未提交。' +
            (raised ? '其中 ' + raised + ' 个按最低售价 ' + retailMinimum + ' USDT 计算。' : '') +
            '请在下方逐项核对。',
          raised ? 'warn' : 'good',
        ),
      )
    } catch (err) {
      feedback.replaceChildren(banner(message(err), 'bad'))
    }
  })
  const node = fold(
    '按成本批量加价',
    hint(
      direct
        ? '每份售价按上游成本乘以（1 ＋ 加价率），再加固定金额。'
        : '先用上游成本除以换算比例，再乘以（1 ＋ 加价率），最后加固定金额。比例仅供本次定价，不执行换汇。',
    ),
    div(
      'cost-fields',
      !direct &&
        field('1 USDT 折合多少 ' + currency, 'costRate', {
          ...options,
          maxlength: 31,
          placeholder: '填写换算比例',
        }),
      field('成本加价率', 'markupRate', { ...options, maxlength: 9, placeholder: '如 20', suffix: '%' }),
      field('每份固定加价', 'markupFlat', {
        ...options,
        maxlength: 14,
        placeholder: '如 0.50',
        suffix: 'USDT',
      }),
    ),
    hint(
      '两种加价至少填一项。售价向上取到小数点后 6 位，最低 ' + retailMinimum + ' USDT。只填入所选规格，后续成本变化不会自动改价。',
    ),
    row(calculate),
    feedback,
  )
  return { node, calculate, clear }
}

function catalogue(ctx, supplier, items, currency) {
  const count = label('')
  const all = el('input', {
    type: 'checkbox',
    name: 'all',
    onchange: () => {
      for (const { check } of rows) if (!check.disabled) check.checked = all.checked
      update()
    },
  })
  const rows = catalogueMatches(supplier.id, ctx.data.products, items).map((match, index) =>
    priceRow(match, index, update),
  )
  const linked = rows.some((line) => line.current)
  const fresh = rows.some((line) => !line.current && !line.duplicate)
  const selected = () => rows.filter((row) => row.check.checked && !row.check.disabled)
  const pricing = pricingTool(currency, selected)
  for (const line of rows) line.input.addEventListener('input', pricing.clear)
  const progress = el('progress', { hidden: true, max: 1, value: 0 })
  const status = el('div', { role: 'status' })
  const apply = button('应用到所选', 'check', () => {
    try {
      pricing.clear()
      const price = amount(read(editor, 'batchPrice'))
      for (const { input } of selected()) input.value = price
      editor.querySelector('[role=alert]').replaceChildren()
    } catch (err) {
      fieldError(editor, err)
    }
  })
  const save = submit('导入所选商品', 'upload')
  function update() {
    const chosen = selected()
    const remaining = rows.filter((r) => !r.check.disabled).length
    count.textContent = '已选 ' + chosen.length + ' 个规格'
    pricing.clear()
    save.disabled = apply.disabled = pricing.calculate.disabled = !chosen.length
    all.disabled = !remaining
    all.checked = remaining > 0 && chosen.length === remaining
    all.indeterminate = !all.checked && chosen.length > 0
    for (const { input, check } of rows) input.disabled = check.disabled || !check.checked
  }
  const editor = form(
    'catalogue',
    async (target) => {
      const chosen = selected()
      if (!chosen.length) throw new Problem('no_selection')
      const fields = fresh
        ? {
            category: read(target, 'category'),
            description: read(target, 'description'),
            active: checked(target, 'active'),
          }
        : {}
      let entries
      try {
        entries = chosen.map((line) => ({
          line,
          payload: importOffer(line, line.input.value.trim(), fields),
        }))
      } catch (error) {
        if (error.code === 'invalid_amount') throw new Problem('price_missing')
        throw error
      }
      const updated = entries.filter(({ line }) => line.current)
      const canonical = (price) => price.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
      const repriced = updated.filter(
        ({ line, payload }) => canonical(line.current.price) !== canonical(payload.price),
      )
      const added = chosen.length - updated.length
      const losses = entries.filter(({ line, payload }) => belowCost(payload.price, line.item))
      const warning = losses.length ? banner(losses.length + ' 个规格低于供货成本。') : null
      const confirm = stack(
        label(supplier.name),
        added > 0 && '新增 ' + added + ' 个规格，' + (fields.active ? '立即上架。' : '暂不上架。'),
        updated.length > 0 &&
          '更新 ' + updated.length + ' 个已导入规格的成本与库存，保留原上下架状态和商品资料。',
        repriced.length > 0 && banner('将修改 ' + repriced.length + ' 个已导入规格的本店售价。'),
        hint('上架后每单自动采购一份，从上游余额扣款。'),
        supplier.kind === 'dujiao' && banner('上游未锁价，实际扣款时价格可能变化。'),
        warning,
      )
      if (
        !(await decision(
          '确认定价并导入？',
          confirm,
          '确认导入',
          !!(fields.active || repriced.length || losses.length),
        ))
      )
        return
      progress.hidden = false
      ctx.invalidate()
      progress.max = chosen.length
      progress.value = 0
      let completed = 0
      let interrupted = false
      for (const { line, payload } of entries) {
        if (!target.isConnected) return
        line.note.textContent = '同步中…'
        try {
          const result = await api('/suppliers/' + supplier.id + '/import', payload)
          line.note.replaceChildren(badge('已导入', 'mint'), code(validId(result.id)))
          line.check.checked = false
          line.check.disabled = true
          completed++
        } catch (err) {
          if (!target.isConnected) return
          line.note.replaceChildren(div('bad-text', message(err)))
          interrupted = err.status === 429 || err.code === 'uncertain' || err.code === 'conflict'
        }
        progress.value++
        status.textContent = '已处理 ' + progress.value + ' / ' + chosen.length + '，成功 ' + completed
        if (interrupted) break
      }
      update()
      if (completed === chosen.length) return ctx.sync('products', '已同步 ' + completed + ' 个上游规格')
      status.replaceChildren(
        stack(
          banner(
            '已同步 ' +
              completed +
              ' 个规格。' +
              (interrupted
                ? '已暂停批量导入，重新载入目录前请记下未提交的售价。'
                : '请先核对商品列表和失败原因，再处理剩余项。'),
          ),
          row(
            button('查看已导入商品', 'box', () => ctx.sync('products'), 'compact'),
            interrupted && button('重新载入目录', 'refresh', () => ctx.sync(), 'compact'),
          ),
        ),
      )
    },
    div(
      'pricing',
      el('label', { class: 'choice' }, all, '选择本页'),
      count,
      div('bulk-input', field('统一售价', 'batchPrice', { ...priceAttrs, required: false }), apply),
    ),
    pricing.node,
    linked && hint('已导入的规格预填原售价。统一售价和按成本加价都会覆盖所选旧商品的售价，确认导入后生效。'),
    div(
      'records',
      rows.map((row) => row.node),
    ),
    fresh &&
      fold(
        '新品统一分类与说明（可选）',
        field('分类', 'category', { maxlength: 32 }),
        field('商品说明', 'description', { maxlength: 800, rows: 3 }),
      ),
    fresh && toggle('新品导入后立即上架', 'active', true, '上架后可从供应商余额自动采购。'),
    progress,
    status,
    row(save, hint('请在翻页前完成当前页的定价和导入。')),
  )
  update()
  return editor
}
