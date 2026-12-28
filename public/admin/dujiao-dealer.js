import { api } from './api.js'
import { Problem, depositAmount, message, money, newReference, payable, refPattern, validId } from './values.js'
import {
  act, badge, banner, code, copyLine, decision, div, el, facts, field, fold, form, heading, hint,
  label, link, panel, priceAttrs, read, row, stack, submit, summary, titleBar,
} from './ui.js'

const states = new Map([
  ['creating', '生成中'],
  ['pending', '待转账'],
  ['partial', '部分付款'],
  ['confirming', '确认中'],
  ['expired', '已过期'],
  ['review', '待复核'],
  ['delivered', '已到账'],
])
const deadline = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
})

function attempt(reference, value) {
  if (typeof reference !== 'string' || !refPattern.test(reference)) throw new Problem('invalid_reference')
  return { reference, amount: depositAmount(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') }
}

function savedAttempt(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key))
    return saved && attempt(saved.reference, saved.amount)
  } catch {
    return null
  }
}

function units(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,77})(?:\.\d{1,18})?$/.test(value))
    throw new Problem('uncertain')
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(18, '0'))
}

export function checkDeposit(info, request, previous) {
  if (!info || typeof request?.reference !== 'string' || !refPattern.test(request.reference))
    throw new Problem('uncertain')
  const received = units(info.received)
  const expected = units(depositAmount(request.amount))
  const changed = previous && (
    previous.id !== info.id || units(previous.amount) !== expected ||
    (previous.address && (previous.address !== info.address || previous.expiresAt !== info.expiresAt)) ||
    (['delivered', 'expired'].includes(previous.state) && previous.state !== info.state) ||
    (info.state === 'pending' && !['pending', 'creating'].includes(previous.state))
  )
  if (
    typeof info.id !== 'string' || !/^o_[a-f0-9]{32}$/.test(info.id) ||
    !states.has(info.state) || info.reference !== request.reference || info.currency !== 'USDT' ||
    units(info.amount) !== expected || !Number.isSafeInteger(info.expiresAt) ||
    info.expiresAt <= 0 || !Number.isFinite(new Date(info.expiresAt).getTime()) ||
    changed ||
    (['creating', 'expired'].includes(info.state) && received !== 0n) ||
    (info.state === 'partial' && (received === 0n || received >= expected)) ||
    (info.state !== 'delivered' && info.accepted != null) ||
    (info.state === 'pending' && !payable(info, 0)) ||
    (info.state === 'delivered' &&
      (received < expected || units(info.accepted ?? info.received) !== expected))
  ) throw new Problem('uncertain')
  return info
}

function transfer(info, state) {
  const pay = div('stack')
  const expire = () => {
    state.textContent = '待复查'
    pay.replaceChildren(banner('已过付款截止时间，请勿转账。请复查原单。'))
  }
  if (payable(info)) {
    pay.append(
      banner('请分销商用 BSC 网络向本笔地址转入准确金额的 USDT，仅付一次。'),
      copyLine('应付金额（USDT）', info.amount, 'dealer-deposit-amount'),
      copyLine('本笔专属收款地址', info.address, 'dealer-deposit-address', true),
    )
    const timer = setInterval(() => {
      if (!pay.isConnected || !payable(info)) {
        clearInterval(timer)
        if (pay.isConnected) expire()
      }
    }, 1000)
  } else if (info.state === 'pending') {
    expire()
  } else if (info.state === 'delivered') {
    pay.append(banner('已按预存面额计入该分销商的采购余额。', 'good'))
  } else {
    pay.append(banner('请勿转账或重复付款。若已付款，请核实原单。'))
  }
  return pay
}

export function depositPage(ctx, dealer) {
  const id = validId(dealer.id)
  const path = '/dealers/' + id + '/deposit'
  const key = 'cloudshop.dealer-deposit.' + id
  const detail = el('div', { class: 'stack', 'aria-live': 'polite' })
  const create = div('stack')
  let latest = savedAttempt(key)
  let transient = false
  let confirmed = false
  const known = new Map()

  const refresh = (data) => act('复查原单', 'refresh', () => send(data, 'status'))
  const current = (data) => latest?.reference === data.reference && latest.amount === data.amount
  const resume = () => latest && act('返回最近申请', 'back', () => send(latest, 'status'))
  const referenceLine = (data) => [
    copyLine('复查编号', data.reference, 'dealer-deposit-reference', true),
    transient && current(data) && banner('浏览器无法暂存编号，请在离开前复制复查编号和金额。'),
  ]
  const confirmAmount = (value) => decision(
    '为分销商开预存单？',
    stack(
      label(dealer.name), code(id), label(money(value) + ' · BSC'),
      hint('确认后生成本笔收款地址。分销商需自行付款，系统不会从钱包自动转账。'),
    ),
    '确认开单',
    false,
  )

  function recover(data, error) {
    const mine = current(data)
    const retry = mine && dealer.active && !known.has(data.reference)
    create.hidden = !!latest
    detail.replaceChildren(panel(
      heading('复查预存单'),
      banner(message(error)),
      label('原申请金额 ' + money(data.amount)),
      referenceLine(data),
      hint(retry ? '请先复查原单。重试申请沿用同一编号和金额，切勿重复付款。' : '请核对原编号和金额，切勿重复付款。'),
      row(
        refresh(data),
        retry && act('重试同一申请', 'arrow', async () => {
          if (!confirmed && !(await confirmAmount(data.amount))) return
          confirmed = true
          await send(data, 'topup')
        }),
        !mine && resume(),
      ),
    ))
  }

  function show(data, info) {
    const done = ['delivered', 'expired'].includes(info.state)
    const paused = !dealer.active && info.state === 'pending'
    const state = badge(paused ? '待复查' : states.get(info.state), info.state === 'delivered' ? 'mint' : '')
    known.set(data.reference, info)
    if (info.state === 'delivered') ctx.invalidate()
    create.hidden = !done || (!!latest && !current(data))
    detail.replaceChildren(panel(
      heading('预存单', state),
      facts(
        summary('预存金额', money(info.amount)),
        summary('已核实', money(info.received)),
        summary('付款截止', deadline.format(info.expiresAt)),
        summary('本店订单号', el('a', { href: '#orders/' + info.id }, code(info.id))),
      ),
      paused ? banner('分销授权已暂停，请勿转账。若已付款，请复查原单。') : transfer(info, state),
      referenceLine(data),
      row(refresh(data), !current(data) && resume()),
    ))
  }

  async function send(data, action) {
    create.hidden = true
    try {
      const info = await api(path, { action, ...data })
      show(data, checkDeposit(info, data, known.get(data.reference)))
    } catch (error) {
      if (error.status !== 401) recover(data, error)
    }
  }

  if (dealer.active) {
    const editor = form(
      'dealer-deposit',
      async (target) => {
        if (create.hidden) return
        const value = depositAmount(read(target, 'amount'))
        if (!(await confirmAmount(value))) return
        confirmed = true
        latest = attempt(newReference(), value)
        try {
          sessionStorage.setItem(key, JSON.stringify(latest))
          transient = !current(savedAttempt(key) ?? {})
        } catch {
          transient = true
        }
        target.reset()
        await send(latest, 'topup')
      },
      field('预存金额', 'amount', priceAttrs, '1 至 1,000,000 USDT，最多 6 位小数。'),
      submit('开预存单', 'wallet'),
    )
    create.append(panel(heading('新建预存'), editor))
  } else {
    create.append(banner('分销授权已暂停，仅可复查原单。'))
  }
  if (latest) {
    create.hidden = true
    detail.append(panel(
      heading('最近申请', label(money(latest.amount))),
      referenceLine(latest),
      hint('请先核对原单状态，勿重复付款。'),
      row(refresh(latest)),
    ))
  }
  const lookup = form(
    'dealer-deposit-lookup',
    (target) => send(attempt(read(target, 'reference'), read(target, 'amount')), 'status'),
    field('复查编号', 'reference', {
      required: true, class: 'mono', autocapitalize: 'off', spellcheck: 'false', minlength: 32, maxlength: 32,
    }),
    field('原申请金额', 'amount', priceAttrs),
    submit('查询指定预存单', 'search', ''),
  )
  return div(
    'stack single',
    div('spread',
      link('分销授权', '#dealers', 'back', 'text-link'),
      link('对账流水', '#dealers?dealer=' + id, 'receipt', 'button compact'),
    ),
    titleBar('分销商预存', row(dealer.name, badge('Dujiao-Next'), code(id)), badge('BSC · USDT', 'mint')),
    hint('按期足额到账并最终确认后，面额计入该分销商的采购余额。请保留编号和金额，以便复查。'),
    detail,
    create,
    panel(fold('按编号复查预存单', lookup)),
  )
}
