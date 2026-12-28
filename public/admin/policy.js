import { api } from './api.js'
import {
  cancellationData, canPreparePolicy, checkedPreparation, emptyDigest, localPolicy, matchesAuthorization,
  policyBudget, policyContext, policyError, policyUsage, previewPolicyLimits, requirePolicy, validateLimits,
} from './policy-data.js'
import { policyGas } from './policy-gas.js'
import { bpsToPercent, percentToBps, smallOrder } from './policy-limits.js'
import { connectPolicyWallet } from './policy-wallet.js'
import { knownMarket, nativeSymbol } from './sweep-markets.js'
import { decimal, HUB } from './sweep-tx.js'
import { adminKey, marketName, marketSymbol, money } from './values.js'
import {
  badge, banner, button, checked, code, control, copyLine, decision, div, el, facts, field, fieldError,
  fold, form, heading, hint, keyField, label, link, panel, read, row, stack, submit, summary, titleBar,
} from './ui.js'

const request = (action, body) => api('/collection/policy/' + action, body)
const percent = (bps) => (Number(bps) / 100).toFixed(2) + '%'
const chain = (market) => market.network + ' 主网 · 链 ID ' + market.chainId
const tokens = (market, amount) => money(decimal(amount, market.decimals), marketSymbol(market))
const deferred = (allowed) => allowed ? '同意延后归集' : '不同意延后归集'
const now = () => Math.floor(Date.now() / 1000)
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const fallback = '授权过期、额度用尽或服务异常会影响新单，不会自动改用常规托管。'
const reservation = '成功建单即占用名额并预留费用额度。未付款、订单过期或手动归集都不会自动返还。'
const delayNote = '费用暂不满足条件时，允许先确认收款和发货，等费用回落后再归集。可能要等到授权到期，届时需自行处理。'
const stopNote = '停用后，该市场的新订单改用常规托管，费用条件可能不同，旧单保持原授权。'

function localDate(seconds) {
  const date = new Date(Number(seconds) * 1000)
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}
const dateText = (seconds) => localDate(seconds).replace('T', ' ')

function takeKey(target) {
  const value = read(target, 'key')
  control(target, 'key').value = ''
  return adminKey(value)
}

function scopeView(market, scope) {
  return facts(
    summary('网络', chain(market)),
    summary('币种', marketSymbol(market) + ' · ' + market.decimals + ' 位小数'),
    summary('代币合约', code(market.token)),
    summary('收款钱包', code(scope.treasury)),
    summary('验证合约', code(HUB)),
    summary('执行器', code(scope.executor)),
    summary('兑换路由', code(scope.router)),
    summary('店铺 ID', code(scope.shopId)),
  )
}

function ruleView(market, rule) {
  const price = (value) => money(value, marketSymbol(market))
  return panel(
    heading('官方费用规则', badge('版本 ' + rule.version)),
    facts(
      summary('单笔费用上限', price(rule.maxFee)),
      summary('单笔最低净收', price(rule.minNet)),
      summary('最低订单额', price(rule.minGross)),
      summary('执行缓冲', percent(rule.reserveBps)),
      summary('加价', percent(rule.markupBps)),
      summary('固定费用', price(rule.flat)),
      summary('生效时间', dateText(rule.issuedAt)),
      summary('到期时间', dateText(rule.expiresAt)),
    ),
    hint('执行缓冲和加价按链上成本计算。实际可收取的费用还受你的授权上限约束。'),
    fold('查看计算参数', facts(
      summary('预估用量', money(rule.previewGas, 'Gas')),
      summary('燃气单价上限', money(rule.maxBidWei, 'wei')),
      summary('报价有效期', rule.ttl + ' 秒'),
    )),
  )
}

function termsView(market, { policy, allowDeferred }) {
  const price = (value) => tokens(market, value)
  return facts(
    summary('单笔费用上限', price(policy.maxTokenIn)),
    summary('费用占比上限', percent(policy.maxBps) + ' · ' + policy.maxBps + ' 基点'),
    summary('单笔最低净收', price(policy.minTreasuryOut)),
    summary('累计费用上限', price(policy.totalTokenCap)),
    summary('单笔垫付上限', money(decimal(policy.maxGasAdvance), nativeSymbol(market))),
    summary('订单数上限', policy.slots + ' 笔'),
    summary('生效时间', dateText(policy.validAfter)),
    summary('截止时间', dateText(policy.deadline)),
    summary('延后归集', label(deferred(allowDeferred))),
    summary('授权序号', code(policy.nonce)),
  )
}

function cancellation(market, scope, nonce) {
  return fold(
    '查看链上撤销方法',
    banner('撤销会使同一店铺、代币和序号的授权失效，包括尚未归集的旧单。请先核对待处理订单。'),
    hint('以下仅供核对。本页不发交易。请用收款钱包自行调用验证合约并支付网络费。链上确认后，重新查询授权序号。'),
    facts(
      summary('网络', chain(market)),
      summary('发送方', code(scope.treasury)),
      summary('验证合约', code(HUB)),
      summary('转账金额', '0 ' + nativeSymbol(market)),
      summary('方法', code('cancelLeanPolicy(address,bytes32,uint256)')),
      summary('代币合约', code(scope.token)),
      summary('店铺 ID', code(scope.shopId)),
      summary('授权序号', code(nonce)),
    ),
    copyLine('撤销调用数据', cancellationData({ ...scope, nonce }), 'policy-cancellation', true),
    hint('链上撤销不会自动切回常规托管。如需恢复常规托管，请另外停用新单授权。'),
  )
}

function review(prepared, market, current) {
  return new Promise((resolve) => {
    let wallet
    let busy = false
    let signature
    const live = () => current() && dialog.open && dialog.isConnected && Date.now() < prepared.expiresAt
    const status = el('div', { role: 'status' })
    const consent = el('input', { type: 'checkbox', name: 'confirmTerms', onchange: update })
    const connect = button('连接收款钱包', 'wallet', (event) => run(event, false))
    const sign = button('签名并启用授权', 'shield', (event) => run(event, true), 'primary')
    const cancel = button('取消', null, () => dialog.close('cancel'))
    const dialog = el(
      'dialog',
      { class: 'policy-review', 'aria-label': '核对归集授权' },
      stack(
        heading('核对归集授权', badge('EIP-712 · LeanPolicy', 'mint')),
        hint('限本店 ' + marketName(market) + '。授权后执行器可在限额内代为归集并扣费。签名本身不发送交易。'),
        scopeView(market, prepared.policy),
        label('授权条件 · ' + zone),
        termsView(market, prepared),
        hint(reservation),
        prepared.allowDeferred && banner(delayNote),
        facts(summary('授权摘要', code(prepared.digest)), summary('规则摘要', code(prepared.policy.ruleHash))),
        fold('核对完整签名数据', el('pre', { class: 'mono' }, JSON.stringify(JSON.parse(prepared.data), null, 2))),
        hint('请在 ' + dateText(Math.floor(prepared.expiresAt / 1000)) + ' 前完成签名，并核对钱包显示的网络和验证合约。'),
        row(connect),
        status,
        el('label', { class: 'choice' }, consent, '我已核对钱包、合约、额度和费率，' + deferred(prepared.allowDeferred) + '。'),
        div('row end', cancel, sign),
      ),
    )
    function update() {
      connect.hidden = Boolean(wallet)
      connect.disabled = busy
      consent.disabled = busy || !wallet
      sign.disabled = busy || !wallet || !consent.checked
    }
    function reset(text) {
      wallet?.close()
      wallet = null
      consent.checked = false
      status.replaceChildren(banner(text, 'bad'))
      update()
    }
    async function run(event, signing) {
      if (!event.isTrusted || busy || !live()) return
      if (signing ? !wallet || !consent.checked : wallet) return
      busy = true
      update()
      status.replaceChildren(hint(signing ? '请在钱包中核对并签名…' : '正在核对账户、网络与链上授权序号…'))
      try {
        if (signing) {
          const signed = await wallet.sign(event)
          if (live() && consent.checked) {
            signature = signed
            dialog.close('signed')
          }
        } else {
          wallet = await connectPolicyWallet(prepared, market, live, reset)
          if (!live()) return wallet.close()
          status.replaceChildren(banner('已核对 ' + chain(market) + ' 和收款钱包。', 'good'), code(prepared.policy.treasury))
        }
      } catch (error) {
        if (live()) reset(policyError(error))
      } finally {
        busy = false
        update()
      }
    }
    const timer = setTimeout(() => dialog.close('expired'), Math.max(0, prepared.expiresAt - Date.now()))
    dialog.addEventListener('close', () => {
      clearTimeout(timer)
      wallet?.close()
      dialog.remove()
      resolve({ signature: dialog.returnValue === 'signed' && signature, expired: dialog.returnValue === 'expired' })
    }, { once: true })
    update()
    document.body.append(dialog)
    dialog.showModal()
    dialog.scrollTop = 0
  })
}

async function authorize(context, prepared, signature, key, live) {
  const { market, treasury } = context
  const marketId = market.id
  const body = { marketId, challenge: prepared.challenge, key, signature }
  for (let attempt = 0; attempt < 2; attempt++) {
    requirePolicy(live() && Date.now() < prepared.expiresAt, '签名请求已过期，请重新查询。')
    try {
      const result = await request('authorize', body)
      requirePolicy(matchesAuthorization(result.current, prepared), '启用结果与刚才的授权不符，请重新查询。')
      return true
    } catch (error) {
      if (!live() || (error.code !== 'uncertain' && !(error.status >= 500))) throw error
      const result = await request('local', { marketId })
      const current = localPolicy(result, market, treasury)
      if (matchesAuthorization(current, prepared)) return true
      if (current?.digest === prepared.digest && !current.enabled) return false
      if (attempt || !live() || Date.now() >= prepared.expiresAt || current?.digest !== context.current?.digest) throw error
      if (!await decision(
        '未确认授权结果',
        stack(
          hint('店铺尚未记录本次授权。可重试提交原签名，无需再次连接钱包。取消后请重新查询，不要重复签名。'),
          label(marketName(market)), code(prepared.digest),
        ),
        '重试提交原签名',
        false,
      )) return false
    }
  }
}

function changes(context, refresh, stop) {
  const { market, current } = context
  const title = stop ? current.pending ? '改用常规托管' : '停用新单授权' : '恢复原授权'
  const note = stop ? stopNote : '该市场的新单将继续使用原授权，' + deferred(current.allowDeferred) + '。' + fallback
  const consent = el('input', { type: 'checkbox', required: true, name: 'consent' })
  async function apply(target) {
    try {
      const key = takeKey(target)
      requirePolicy(consent.checked, '请先确认新订单的归集方式。')
      if (!await decision(title + '？', stack(
        label(marketName(market)), code(current.policy.treasury), hint(note), code(current.digest),
      ), title, stop) || !target.isConnected) return
      const body = { marketId: market.id, key, digest: current.digest }
      if (stop) body.acknowledgeStandard = true
      const result = await request(stop ? 'disable' : 'enable', body)
      requirePolicy(stop && current.pending
        ? result.current === null || (result.current?.enabled === false && !result.current.pending)
        : result.current?.digest === current.digest && result.current.enabled === !stop && !result.current.pending,
        '操作结果不完整，请重新查询核对。')
      await refresh(stop ? '新单授权已停用。旧单的授权状态不变，链上撤销需另行办理。' : '已恢复原授权，未签署新授权。')
    } catch (error) {
      if (target.isConnected) fieldError(target, policyError(error))
    }
  }
  return fold(title, form(
    current.pending && !stop ? 'policy-restore' : 'policy-change', apply,
    el('label', { class: 'choice' }, consent, '我已了解并同意。' + note),
    keyField(),
    row(submit(title, stop ? 'pause' : 'run', stop ? 'danger' : 'primary')),
  ))
}

const integer = (value) => /^[1-9]\d*$/.test(value) ? Number(value) : NaN

function orderFields(target) {
  const maxBps = integer(read(target, 'maxBps'))
  requirePolicy(maxBps === percentToBps(read(target, 'maxPercent')), '请核对费用占比和基点，百分比最多填两位小数。')
  return {
    maxFee: read(target, 'maxFee'), minNet: read(target, 'minNet'), maxBps,
    totalCap: read(target, 'totalCap'), slots: integer(read(target, 'slots')),
    allowDeferred: checked(target, 'allowDeferred'),
  }
}

function orderPreview(context, target) {
  const { market } = context
  const price = (value) => tokens(market, value)
  const sampleAmount = read(target, 'sampleAmount')
  if (!sampleAmount || !read(target, 'maxFee') || !read(target, 'minNet') ||
    (!read(target, 'maxPercent') && !read(target, 'maxBps')))
    return hint('填写试算订单金额和单笔条件，即可查看本单最多扣费和最低实收。')
  try {
    const input = orderFields(target)
    const { cap, net, share, room, covered } = previewPolicyLimits(context, { ...input, sampleAmount })
    const slots = input.slots
    const coverage = covered !== null && slots > 0 && slots <= 256
      ? '按上限预留，预算可覆盖 ' + (covered < BigInt(slots) ? covered : slots) + ' / ' + slots + ' 笔同额订单。' : ''
    return div('policy-usage tight',
      div('policy-figures',
        div('tight', hint('本单费用上限'), label(price(cap))),
        div('tight', hint('归集时最低实收'), label(price(net))),
      ),
      hint('按占比最多扣 ' + price(share) + '，按最低净收最多扣 ' + price(room) + '。' + coverage),
      hint(input.allowDeferred
        ? '已同意延后归集。报价或 Gas 垫付超限时，可等费用回落。限额不变。'
        : '未同意延后归集。开单时报价或 Gas 垫付超限，本单无法按此授权开出。'),
    )
  } catch (error) {
    return banner(policyError(error))
  }
}

function limitForm(context, prepare) {
  const { market, document: rule } = context
  const symbol = marketSymbol(market)
  const amount = { required: true, autocomplete: 'off', inputmode: 'decimal', maxlength: 80, suffix: symbol }
  const count = { required: true, autocomplete: 'off', inputmode: 'numeric', pattern: '[1-9][0-9]*' }
  const preview = el('div', { id: 'policy-preview', role: 'status', 'aria-atomic': 'true' })
  const ratio = el('span')
  const budget = el('span')
  const clock = () => Math.max(now(), context.time)
  function fill(values) {
    for (const [name, value] of Object.entries(values)) control(target, name).value = String(value)
    update()
  }
  const preset = button('填入 ' + money(smallOrder.sampleAmount, symbol) + ' 示例', 'coins', () => {
    if (!preset.disabled) fill({ ...smallOrder, maxPercent: bpsToPercent(smallOrder.maxBps) })
  })
  preset.setAttribute('id', 'policy-small')
  let example
  try {
    previewPolicyLimits(context, smallOrder)
    example = hint('单笔最多 ' + money(smallOrder.maxFee, symbol) + '、占比最高 ' +
      bpsToPercent(smallOrder.maxBps) + '%、最低净收 ' + money(smallOrder.minNet, symbol) + '。仅替换单笔条件和试算金额。')
  } catch (error) {
    preset.disabled = true
    example = div('warn-text', '本期规则不适用小额示例。' + policyError(error) + '请手动设置。')
  }
  const fullBudget = () => policyBudget(context, read(target, 'maxFee'), integer(read(target, 'slots')))
  const calculate = button('按单笔上限 × 笔数填入', null, () => {
    if (!calculate.disabled) fill({ totalCap: fullBudget() })
  }, 'compact')
  calculate.setAttribute('id', 'policy-budget')
  const expiry = button('至规则到期', null, () => fill({ deadline: localDate(rule.expiresAt) }), 'compact')
  expiry.setAttribute('id', 'policy-expiry')
  const durations = [[3600, '1 小时'], [86400, '1 天']].map(([seconds, text]) => {
    const shortcut = button(text, null, () => {
      const end = clock() + seconds
      if (end <= rule.expiresAt) fill({ deadline: localDate(end) })
      else shortcut.disabled = true
    }, 'compact')
    shortcut.disabled = clock() + seconds > rule.expiresAt
    return shortcut
  })
  const target = form(
    'policy-prepare', prepare,
    div('policy-example', preset, example),
    div('duo align-top',
      field('单笔费用上限', 'maxFee', amount, '最多 ' + money(rule.maxFee, symbol)),
      field('单笔最低净收', 'minNet', amount, '至少 ' + money(rule.minNet, symbol)),
      div('tight',
        div('policy-rate',
          field('费用占比上限', 'maxPercent', { ...amount, maxlength: 16, suffix: '%' }),
          field('等值基点', 'maxBps', { ...count, maxlength: 16, suffix: '基点' }),
        ),
        hint(ratio),
      ),
      field('试算订单金额', 'sampleAmount', { ...amount, required: false, maxlength: 16 },
        '仅在本页试算，不写入授权。实际扣费以归集回执为准。'),
    ),
    preview,
    el('label', { class: 'choice' },
      el('input', { type: 'checkbox', name: 'allowDeferred' }),
      div('tight', label('我同意延后归集（可选）'), hint(delayNote)),
    ),
    div('tight policy-section', label('授权预算与期限'), hint(reservation)),
    div('duo align-top',
      div('tight',
        field('订单数上限', 'slots', { ...count, maxlength: 6, suffix: '笔' }, '1 至 256 笔，每个订单占用一个名额。'),
        row([1, 10, 50].map((slots) => button(slots + ' 笔', null, () => fill({ slots }), 'compact'))),
      ),
      div('tight',
        field('累计费用上限', 'totalCap', amount, budget),
        row(calculate),
      ),
      policyGas(context, amount),
      div('tight',
        field('授权截止时间 · ' + zone, 'deadline', {
          type: 'datetime-local', step: 1, required: true, min: localDate(clock() + 1801), max: localDate(rule.expiresAt),
        }, '须剩余超过 30 分钟，最晚至 ' + dateText(rule.expiresAt) + '。'),
        row(durations, expiry),
      ),
    ),
    banner(fallback + ' 授权登记后，即使没有收单，更改限额也要先在链上撤销原授权。'),
    keyField(),
    row(submit('准备并核对授权', 'shield'), hint('下一步核对完整签名数据，再决定是否连接钱包。')),
  )
  function update(name) {
    if (name === 'maxBps') control(target, 'maxPercent').value = bpsToPercent(read(target, name))
    if (name === 'maxPercent') control(target, 'maxBps').value = String(percentToBps(read(target, name)) ?? '')
    const pct = read(target, 'maxPercent')
    const bps = read(target, 'maxBps')
    ratio.textContent = (pct || bps) && percentToBps(pct) !== integer(bps)
      ? '请输入 0.01% 至 100%，最多两位小数，或 1 至 10,000 的整数基点。'
      : '百分比和基点可任选一项填写。1% 等于 100 基点。'
    try {
      budget.textContent = '若每笔达到单笔上限，合计 ' + money(fullBudget(), symbol) + '。'
      calculate.disabled = false
    } catch (error) {
      budget.textContent = read(target, 'maxFee') && read(target, 'slots')
        ? policyError(error) : '可手动填写，不能低于单笔费用上限。'
      calculate.disabled = true
    }
    preview.replaceChildren(orderPreview(context, target))
  }
  for (const name of ['maxFee', 'minNet', 'maxBps', 'maxPercent', 'sampleAmount', 'slots', 'totalCap', 'allowDeferred']) {
    const input = control(target, name)
    input.addEventListener('input', () => update(name))
    input.addEventListener('change', () => update(name))
  }
  update()
  return target
}

function newGrant(context, refresh) {
  const { market } = context
  async function prepare(target) {
    const live = () => target.isConnected && target.getAttribute('aria-busy') === 'true'
    try {
      const key = takeKey(target)
      const input = {
        ...orderFields(target), maxGasAdvance: read(target, 'maxGasAdvance'),
        deadline: Date.parse(read(target, 'deadline')) / 1000,
      }
      validateLimits(context, input)
      const response = await request('prepare', { marketId: market.id, key, ...input })
      if (!live()) return
      const prepared = checkedPreparation(context, input, response)
      const result = await review(prepared, market, live)
      if (!live()) return
      requirePolicy(!result.expired, '签名请求已过期。请先关闭钱包中未完成的请求，再准备授权。')
      if (!result.signature) return
      const saved = await authorize(context, prepared, result.signature, key, live)
      if (live()) await refresh(saved ? '限额归集授权已启用。' : null)
    } catch (error) {
      if (live()) fieldError(target, policyError(error))
    }
  }
  return panel(
    heading('设置授权限额', badge(marketName(market))),
    limitForm(context, prepare),
  )
}

function grantIssue(context, usage) {
  const { policy, pending, allowDeferred } = context.current
  if (!context.scope) return '仅显示店铺记录，尚未核对链上状态。'
  if (policy.nonce !== context.nonce) return '链上授权序号已变更，原授权已失效。'
  if (pending && context.registeredNonce !== context.nonce) return '尚未核对到本次登记，无法恢复原授权。'
  if (!usage) return '已登记或链上使用的授权与本店记录不符，无法计算余额或恢复原授权。'
  const clock = Math.max(now(), context.time || 0)
  if (Number(policy.deadline) <= clock) return '授权已过期。'
  if (Number(policy.deadline) <= clock + 1800) return '授权剩余时间不足，暂不能用于新单。'
  if (!usage.remaining || !usage.unused) return '链上授权额度或订单数已用尽。'
  const rule = allowDeferred ? context.ruleHashDeferred : context.ruleHashImmediate
  if (policy.ruleHash !== rule || policy.router !== context.scope.router) return '费用规则或兑换路由已变更。'
  return ''
}

function currentGrant(context, refresh) {
  const { market, current, scope } = context
  const { policy, digest, enabled, pending } = current
  const usage = scope && policyUsage(context)
  const issue = grantIssue(context, usage)
  return panel(
    heading('店铺授权', badge(pending ? '登记待核对' : enabled ? '本店已启用' : '本店已停用', enabled ? 'mint' : 'amber')),
    pending && banner('上次登记结果待核对，新单暂缓。请重新查询后恢复原授权，或明确确认改用常规托管并接受相应费用。'),
    issue && banner(issue),
    usage && div('duo policy-usage',
      div('tight', hint('链上剩余费用额度'), label(tokens(market, usage.remaining))),
      div('tight', hint('链上剩余订单数'), label(usage.unused + ' / ' + policy.slots + ' 笔')),
    ),
    usage && hint(reservation + ' 链上余量可能大于实际可建单量。'),
    termsView(market, current),
    fold('原授权地址和摘要', scopeView(market, policy), facts(
      summary('授权摘要', code(digest)),
      summary('规则摘要', code(policy.ruleHash)),
    )),
    enabled && hint(fallback),
    (enabled || pending) && changes(context, refresh, true),
    !enabled && !issue && changes(context, refresh, false),
  )
}

function records(context, refresh) {
  const { market, current, scope, nonce, activeDigest, document: rule } = context
  const registered = scope && context.registeredNonce === nonce
  const replace = scope && canPreparePolicy(context)
  const details = current ? currentGrant(context, refresh)
    : scope && (registered || activeDigest !== emptyDigest)
      ? banner('已有归集授权，但本店没有对应记录。请核对授权摘要和原链状态，勿重复签名。')
      : banner('本店的当前收款地址没有该币种的限额归集授权记录。', 'neutral')
  if (!scope) return stack(details, current && panel(cancellation(market, current.policy, current.policy.nonce)))
  return stack(
    details,
    div('duo align-top',
      panel(heading('授权范围'), scopeView(market, scope),
        facts(summary('链上序号', code(nonce)), summary('查询时间', dateText(context.time)))),
      ruleView(market, rule),
    ),
    !replace && panel(
      heading('更新或撤销授权'),
      hint('该序号已有授权。停用或过期后，如需更改条件，请先在链上撤销并核对新序号。'),
      registered && facts(summary('已登记授权摘要', code(context.registeredDigest))),
      activeDigest !== emptyDigest && facts(summary('链上授权摘要', code(activeDigest))),
      cancellation(market, scope, nonce),
    ),
    replace && (rule.expiresAt > Math.max(context.time, now()) + 1800
      ? newGrant(context, refresh) : banner('本期规则将在 30 分钟内到期，请等待新规则再准备授权。')),
  )
}

export function policyPage(ctx) {
  const { shop, paymentMarkets } = ctx.data
  const back = link('返回店铺设置', '#settings', 'back')
  const { choices, enabled } = paymentMarkets ?? {}
  const treasury = shop.treasury
  if (ctx.demo || shop.paymentMode !== 'hosted' || ctx.data.retailMinimum !== '0.1' ||
      !Array.isArray(choices) || !choices.length || !choices.every(knownMarket) || !Array.isArray(enabled))
    return stack(banner('仅已启用官方托管的店铺可管理限额归集授权，请检查收款设置。'), row(back))
  const markets = new Map(choices.map((item) => [item.id, knownMarket(item)]))
  const token = div('tight')
  const output = stack()
  const query = form(
    'policy-query', () => refresh(),
    div('policy-search',
      field('收款网络与币种', 'marketId', {
        choices: choices.map((item) => [item.id, marketName(item) + (enabled.includes(item.id) ? '' : '（未开通）')]),
        value: enabled[0],
      }),
      submit('查询授权与费率', 'search'),
    ),
    token,
  )
  function selected() {
    return markets.get(read(query, 'marketId'))
  }
  function change() {
    const market = selected()
    output.replaceChildren()
    token.replaceChildren()
    if (market) token.append(hint(chain(market) + ' · 代币合约'), code(market.token))
  }
  async function refresh(notice) {
    const market = selected()
    if (!market || !output.isConnected) return
    const marketId = market.id
    const live = () => output.isConnected && selected() === market
    const group = query.querySelector('fieldset')
    const lock = group.disabled
    group.disabled = true
    output.setAttribute('aria-busy', 'true')
    output.replaceChildren(hint('正在查询 ' + marketName(market) + ' 的授权记录…'))
    try {
      let warning
      let context
      if (enabled.includes(market.id)) {
        try {
          const result = await request('context', { marketId })
          context = policyContext(result, market, treasury)
          policyUsage(context)
        } catch (error) {
          if (!live()) return
          warning = policyError(error)
        }
      } else warning = '该币种未开通。可停用已有授权。如需核对链上额度或签署新授权，请先保存收款网络与币种。'
      if (!context) {
        const result = await request('local', { marketId })
        context = { market, treasury, current: localPolicy(result, market, treasury) }
      }
      if (!live()) return
      output.replaceChildren(records(context, refresh))
      if (warning) output.prepend(banner(warning))
    } catch (error) {
      if (live()) output.replaceChildren(banner(policyError(error), 'bad'))
    } finally {
      if (notice && live()) {
        output.prepend(banner(notice, 'good'))
        output.scrollIntoView({ block: 'start' })
      }
      group.disabled = lock
      output.removeAttribute('aria-busy')
    }
  }
  control(query, 'marketId').addEventListener('change', change)
  change()
  return stack(
    titleBar('限额归集授权', '官方托管可选功能 · 时间均按 ' + zone + ' 显示', back),
    panel(
      heading('选择授权范围', badge('按币种独立管理')),
      hint('开店无需签署授权。签署后，执行器可按约定的费用、额度和期限，将订单资金归集至收款钱包。查询不会连接钱包。'),
      query,
    ),
    output,
  )
}
