import { api } from './api.js'
import { merchantRoute } from './merchant-locks.js'
import { fromWei, merchantError, merchantRequest, ruleModes } from './merchant-rules.js'
import { nativeSymbol } from './sweep-markets.js'
import { pendingSweep } from './sweep-pending.js'
import { check, HUB } from './sweep-tx.js'
import {
  banner, checked, code, control, decision, div, el, facts, field, fieldError, fold, form, heading, hint,
  keyField, label, panel, read, stack, submit, summary,
} from './ui.js'
import { marketName, marketSymbol, money, Problem } from './values.js'

const names = ['mode', 'minimum', 'delayMinutes', 'intervalMinutes', 'dailyLimit', 'maxGasPrice', 'maxFee']
const pauseNotice = '暂停后不再提交新的归集交易。已经提交的交易无法取消，请继续核对回执。'

function feeNote(market) {
  if (market.chainId === 8453) return 'Base 的网络费试算含 L1 数据费和运营费。最终费用以原链回执为准。'
  if (market.chainId === 42161) return 'Arbitrum 节点的 Gas 估算已含 L1 数据费，无需重复计算。'
  return '网络费由独立小额钱包支付，请在本链留足余额。'
}

function terms(body, market) {
  return facts(
    summary('起归金额', money(body.minimum, marketSymbol(market))),
    summary('验款后等待', body.delayMinutes + ' 分钟'),
    summary('最短提交间隔', body.intervalMinutes + ' 分钟'),
    summary('每日上限', body.dailyLimit + ' 批（UTC）'),
    summary('Gas 单价上限', money(fromWei(body.maxGasPriceWei, true), 'Gwei')),
    summary('每批网络费上限', money(fromWei(body.maxFeeWei), nativeSymbol(market))),
  )
}

function review(body, rule) {
  const { market } = rule
  const pause = body.mode === 'manual'
  const auto = body.mode === 'auto'
  const title = pause ? '暂停并改为手动归集' : auto ? '确认自动执行' : '确认仅观察'
  return decision('核对归集规则', stack(
    label(marketName(market) + ' · 链 ID ' + market.chainId + ' · ' + ruleModes.get(body.mode)),
    facts(
      summary('代币合约', code(market.token)),
      !rule.hubUnavailable && summary(body.selfHub ? '商家自有 Hub' : '归集合约', code(body.selfHub ?? HUB)),
      summary('收款地址', code(body.treasury)),
      !pause && summary('付费钱包', code(body.signer)),
    ),
    !pause && terms(body, market),
    pause ? banner(pauseNotice) : auto
      ? banner('满足条件的订单可由签名 Worker 自动发起交易，每批最多 10 笔。付费钱包将实际支出 ' +
        nativeSymbol(market) + '，交易失败也可能产生网络费。')
      : banner('仅检查和模拟，不签名、不发交易。已提交的交易仍需核对。', 'neutral'),
  ), title, auto || pause)
}

function ensureNoPending(body) {
  let pending
  try {
    pending = pendingSweep(window.localStorage)
  } catch {
    check(false, '无法读取本机手动归集记录。请先核对钱包交易并检查浏览器存储。')
  }
  check(pending?.marketId !== body.marketId || pending.entries[0].treasury !== body.treasury ||
    pending.selfHub !== body.selfHub,
    '本机还有手动归集交易待核对，请先返回手动归集检查回执。')
}

function editor(ctx, state, rule, pause = false) {
  const { market } = rule
  const submitButton = pause ? submit('暂停并改为手动归集', 'pause', 'danger') : submit('核对归集规则', 'shield')
  const status = el('div', { role: 'status' })
  const consent = el('input', { type: 'checkbox', name: 'acknowledged', required: true })
  const description = el('div', { role: 'status' })
  const target = form(pause ? 'merchant-pause' : 'merchant-rule', save,
    pause ? hint(pauseNotice) : [
      conditions(rule),
      description,
      el('label', { class: 'choice' }, consent, '我已核对收款地址、付费钱包、归集合约、归集条件和费用限制。'),
    ],
    keyField(),
    div('spread', status, submitButton),
  )
  const key = control(target, 'key')
  function request() {
    if (ctx.demo) throw new Problem('demo_only')
    const fields = pause ? null : {
      ...Object.fromEntries(names.map((name) => [name, read(target, name)])),
      acknowledged: checked(target, 'acknowledged'),
    }
    return merchantRequest(state, rule, read(target, 'key'), fields)
  }
  function update() {
    let issue = ''
    try {
      request()
    } catch (error) {
      issue = error.code === 'invalid_key' && !key.value ? '请输入本店 admin_ 管理钥匙。' : merchantError(error)
    }
    submitButton.disabled = Boolean(issue)
    status.replaceChildren(hint(issue || '仅提交到本店后台。'))
  }
  async function save() {
    try {
      const body = request()
      key.value = ''
      update()
      if (body.mode === 'auto') ensureNoPending(body)
      if (!await review(body, rule) || !target.isConnected || ctx.demo) return
      if (!pause) {
        const issue = state.connectionIssue()
        check(!issue, issue)
        check(checked(target, 'acknowledged'), '规则已变更，请重新核对。')
      }
      if (body.mode === 'auto') ensureNoPending(body)
      const result = await api('/merchant-sweep', body)
      if (!Number.isSafeInteger(result.version) || result.version <= rule.version) throw new Problem('uncertain')
      if (!target.isConnected) return
      ctx.markChanged?.(false)
      await ctx.sync(merchantRoute(market.id), marketName(market) + ' 已设置为' + ruleModes.get(body.mode))
    } catch (error) {
      if (target.isConnected) fieldError(target, merchantError(error))
    } finally {
      key.value = ''
      if (target.isConnected) update()
    }
  }
  function describe() {
    const auto = read(target, 'mode') === 'auto'
    description.replaceChildren(auto
      ? banner('符合条件的直连和委托订单会自动发起交易，网络费由付费钱包承担。')
      : banner('只检查条件和模拟交易。不会签名或付费。', 'neutral'))
  }
  if (!pause) {
    for (const name of names) {
      control(target, name).addEventListener('input', () => {
        ctx.markChanged?.(true)
        consent.checked = false
        if (name === 'mode') describe()
        update()
      })
    }
    consent.addEventListener('change', update)
    describe()
  }
  key.addEventListener('input', update)
  update()
  return target
}

function conditions(rule) {
  const { market } = rule
  const native = nativeSymbol(market)
  const amount = { required: true, inputmode: 'decimal', autocomplete: 'off', maxlength: 30 }
  const count = { required: true, inputmode: 'numeric', autocomplete: 'off', maxlength: 5 }
  return [
    field('执行方式', 'mode', {
      choices: [['observe', '仅观察 · 不发交易'], ['auto', '自动执行 · 实际支付网络费']],
      value: rule.mode === 'auto' && !rule.hubChanged ? 'auto' : 'observe',
    }),
    div('duo',
      field('起归金额', 'minimum', {
        ...amount, suffix: marketSymbol(market), value: rule.minimum || '1',
      }, '直连和委托分别按验款先后取前 10 笔。金额最多 6 位小数。'),
      field('每日批次上限', 'dailyLimit', {
        ...count, value: rule.dailyLimit || '', suffix: '批',
      }, '1 至 1,440 批，每天 UTC 零点重置。'),
      field('验款后等待', 'delayMinutes', {
        ...count, value: rule.delayMinutes ?? 0, suffix: '分钟',
      }, '0 至 43,200 分钟。填 0 即不额外等待。'),
      field('最短提交间隔', 'intervalMinutes', {
        ...count, value: rule.intervalMinutes ?? 0, suffix: '分钟',
      }, '0 至 43,200 分钟。填 0 即不限制间隔。'),
      field('Gas 单价上限', 'maxGasPrice', {
        ...amount, value: fromWei(rule.maxGasPriceWei, true), suffix: 'Gwei',
      }, '最高 1,000 Gwei，最多 9 位小数。'),
      field('每批网络费上限', 'maxFee', {
        ...amount, value: fromWei(rule.maxFeeWei), suffix: native,
      }, '最高 0.1 ' + native + '，最多 18 位小数。'),
    ),
    hint(feeNote(market)),
  ]
}

export function ruleForm(ctx, state, rule) {
  if (ctx.demo) return null
  const issue = state.connectionIssue() || rule.hubUnavailable
  const pending = state.jobs.some((job) => job?.marketId === rule.marketId &&
    (job.state === 'pending' || job.state === 'review'))
  if (issue && rule.mode === 'manual' && !pending) return null
  return panel(
    heading(marketName(rule.market) + ' · 归集设置'),
    pending && banner('还有交易待确认或复核。请查看最近归集任务，核对完成后再启用或修改规则。'),
    rule.mode !== 'manual' && fold('暂停此规则', editor(ctx, state, rule, true)),
    issue || pending ? rule.mode !== 'manual' && terms(rule, rule.market) : editor(ctx, state, rule),
  )
}
