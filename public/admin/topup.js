import { api } from './api.js'
import {
  Problem,
  depositAmount,
  message,
  money,
  newReference,
  payable,
  refPattern,
  timestamp,
  validId,
} from './values.js'
import {
  act,
  badge,
  banner,
  code,
  copyLine,
  decision,
  div,
  el,
  facts,
  field,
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
  stack,
  submit,
  summary,
  titleBar,
} from './ui.js'

const statuses = new Map(
  Object.entries({
    creating: '生成中',
    pending: '待转账',
    partial: '部分付款',
    confirming: '确认中',
    paid: '已核收',
    delivered: '已到账',
    credited: '已到账',
    expired: '已过期',
    review: '待复核',
  }),
)

export function storedTopup(storage, id) {
  const raw = storage.getItem('cloudshop.topup.' + validId(id))
  if (!raw) return null
  try {
    const saved = JSON.parse(raw)
    if (typeof saved?.reference !== 'string' || !refPattern.test(saved.reference))
      throw new Problem('invalid_reference')
    return { reference: saved.reference, amount: depositAmount(saved.amount) }
  } catch {
    throw new Problem('invalid_reference')
  }
}

export function rememberTopup(storage, id, value) {
  const attempt = { amount: depositAmount(value), reference: newReference() }
  const key = 'cloudshop.topup.' + validId(id)
  storage.setItem(key, JSON.stringify(attempt))
  const saved = storedTopup(storage, id)
  if (saved?.reference !== attempt.reference || saved.amount !== attempt.amount)
    throw new Problem('storage_unavailable')
  return attempt
}

export function autoTopup(info, now = Date.now()) {
  return (
    ['creating', 'pending', 'partial', 'confirming'].includes(info.state) &&
    Number.isSafeInteger(info.expiresAt) &&
    info.expiresAt > now - 120000 &&
    info.expiresAt <= now + 3600000
  )
}

function paymentPanel(info, reference, refresh) {
  const pay = div('stack')
  const state = badge(statuses.get(info.state) || '待核实')
  const expired = () => {
    pay.replaceChildren(banner('付款时间已结束，请勿转账。请复查本单状态。'))
    state.textContent = '待复查'
  }
  if (payable(info)) {
    pay.append(
      banner('仅用 BSC 网络发送 USDT。请核对金额和完整地址，仅转一次。'),
      copyLine('本笔专属收款地址', info.address, 'topup-address', true),
    )
    const timer = setInterval(() => {
      if (!pay.isConnected || !payable(info)) {
        clearInterval(timer)
        expired()
      }
    }, 1000)
  } else if (info.state === 'pending' && info.expiresAt <= Date.now()) {
    expired()
  } else if (!['credited', 'delivered', 'paid'].includes(info.state)) {
    pay.append(banner('请勿转账或重复付款。如已付款，请先核实原单。'))
  }
  return panel(
    heading('预存单', state),
    facts(
      summary('预存金额', money(info.amount)),
      summary('付款截止', timestamp(info.expiresAt)),
      summary('已核实', money(info.received)),
      summary('计入采购余额', info.state === 'delivered' ? money(info.amount) : '待确认'),
      summary('上游单号', code(info.id)),
    ),
    pay,
    copyLine('复查编号', reference, null, true),
    row(act('复查原单', 'refresh', refresh)),
  )
}

export async function topupPage(ctx, supplier) {
  const path = '/suppliers/' + validId(supplier.id) + '/topup'
  const detail = div('stack')
  const create = div('stack')
  let latest
  let storageError = false
  try {
    latest = storedTopup(localStorage, supplier.id)
  } catch {
    storageError = true
  }
  async function query(reference) {
    if (!refPattern.test(reference)) throw new Problem('invalid_reference')
    return api(path + '/' + reference)
  }
  function watch(info, reference) {
    if (!autoTopup(info)) return
    const normal = '页面可见时每 15 秒自动复查到账，无需重复付款。'
    const status = hint(normal)
    detail.append(status)
    let failures = 0
    async function check() {
      if (!status.isConnected) return
      if (!autoTopup(info)) {
        status.textContent = '自动复查已结束。若已付款，请复查原单。'
        return
      }
      if (document.visibilityState !== 'visible' || document.querySelector('#app [aria-busy=true]')) {
        setTimeout(check, 15000)
        return
      }
      try {
        const next = await query(reference)
        if (!status.isConnected) return
        if (
          ['id', 'address', 'amount', 'received', 'state', 'expiresAt'].some((key) => info[key] !== next[key])
        )
          return view(next, reference)
        failures = 0
        status.textContent = normal
      } catch (error) {
        if (!status.isConnected || error.status === 401) return
        failures++
        if (failures >= 3) {
          status.textContent = '自动复查暂不可用，请稍后复查原单，无需重复付款。'
          return
        }
        status.textContent = '暂时无法复查，稍后会自动重试，请勿重复付款。'
      }
      setTimeout(check, 15000 * 2 ** failures)
    }
    setTimeout(check, 15000)
  }
  function view(info, reference) {
    const current = latest?.reference === reference
    const canonical = (value) =>
      depositAmount(value)
        .replace(/(\.\d*?)0+$/, '$1')
        .replace(/\.$/, '')
    if (current && canonical(info.amount) !== canonical(latest.amount)) throw new Problem('invalid_reference')
    detail.replaceChildren(paymentPanel(info, reference, () => refresh(reference)))
    watch(info, reference)
    if (info.state === 'delivered') {
      ctx.invalidate()
      detail.append(
        banner(
          row(
            '预存已到账。若商品仍提示采购余额不足，请刷新对应规格的库存。',
            link('去商品库存', '#products?supplier=' + supplier.id, 'right', 'text-link'),
          ),
          'good',
        ),
      )
    }
    create.hidden = !current || !['expired', 'credited', 'delivered', 'paid'].includes(info.state)
    if (!current) detail.append(row(act('返回本机预存记录', 'back', () => ctx.sync())))
  }
  async function refresh(reference) {
    create.hidden = true
    detail.replaceChildren(hint('正在核对预存单…'))
    try {
      view(await query(reference), reference)
    } catch (error) {
      if (error.status === 401) throw error
      if (latest?.reference === reference) return recover(latest, error)
      detail.replaceChildren(
        panel(banner(message(error)), row(act('返回本机预存记录', 'back', () => ctx.sync()))),
      )
    }
  }
  async function send(attempt) {
    const info = await api(path, attempt)
    view(info, attempt.reference)
  }
  function recover(attempt, error) {
    create.hidden = true
    detail.replaceChildren(
      panel(
        heading('复查预存单'),
        banner(message(error)),
        copyLine('本机复查编号', attempt.reference, null, true),
        hint('原申请金额 ' + money(attempt.amount) + '。重试会复用原编号，不会主动从钱包转账。'),
        row(
          act('复查原单', 'refresh', () => refresh(attempt.reference)),
          act('重试同一申请', 'arrow', async () => send(attempt)),
        ),
      ),
    )
  }
  const editor = form(
    'topup',
    async (target) => {
      const value = depositAmount(read(target, 'amount'))
      if (
        !(await decision(
          '申请预存单？',
          stack(
            label(supplier.name),
            code(supplier.origin),
            label(money(value)),
            hint('这会生成真实付款地址。确认后需自行转账，资金将直接归供货方，后续采购可使用余额。'),
          ),
          '确认申请',
        ))
      )
        return
      try {
        const existing = storedTopup(localStorage, supplier.id)
        if (existing?.reference !== latest?.reference) return ctx.sync()
        latest = rememberTopup(localStorage, supplier.id, value)
      } catch {
        throw new Problem('storage_unavailable')
      }
      target.reset()
      try {
        await send(latest)
      } catch (error) {
        if (target.isConnected) recover(latest, error)
      }
    },
    field('预存金额', 'amount', priceAttrs),
    submit('申请预存单', 'wallet'),
  )
  create.append(
    panel(heading('新建预存'), storageError ? banner(message(new Problem('storage_unavailable'))) : editor),
  )
  if (latest) await refresh(latest.reference)
  const locate = form(
    'topup-lookup',
    async (target) => {
      const reference = read(target, 'reference')
      if (!refPattern.test(reference)) throw new Problem('invalid_reference')
      await refresh(reference)
    },
    field('复查编号', 'reference', {
      required: true,
      minlength: 32,
      maxlength: 32,
      class: 'mono',
      autocapitalize: 'off',
    }),
    submit('复查指定预存单', 'search', ''),
  )
  return div(
    'stack single',
    row(link('返回供货目录', '#suppliers/' + supplier.id, 'back', 'button quiet compact')),
    titleBar('预存采购余额', row(supplier.name, code(supplier.origin)), badge('BSC · USDT', 'mint')),
    banner('预存款归供货方。按期足额确认后，按面额计入采购余额，无需等待归集。供货方承担归集费用。'),
    detail,
    create,
    panel(fold('使用编号查询其他预存单', locate)),
  )
}
