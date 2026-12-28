import { api } from './api.js'
import { ruleForm } from './merchant-form.js'
import { merchantRoute } from './merchant-locks.js'
import { fromWei, merchantError, merchantState, reasonText, ruleModes } from './merchant-rules.js'
import { marketCatalog, nativeSymbol } from './sweep-markets.js'
import { asHash, HUB, units } from './sweep-tx.js'
import {
  act, badge, banner, code, copyLine, div, el, empty, facts, field, fold, heading, hint, label, link,
  panel, row, stack, storefront, summary, titleBar,
} from './ui.js'
import { marketName, marketSymbol, money, timestamp, wallet } from './values.js'

const jobStates = new Map([
  ['pending', '待确认'], ['confirmed', '已确认'], ['review', '需人工复核'], ['reverted', '执行失败'],
])
const routine = new Set(['delay', 'minimum', 'interval', 'daily_limit', 'idle', 'simulated'])
const ruleStatus = ({ mode, hubUnavailable, hubChanged }) =>
  mode !== 'manual' && (hubUnavailable || hubChanged) ? '调度暂停' : ruleModes.get(mode)
const date = (value) => Number.isSafeInteger(value) && value > 0 ? timestamp(value) : '—'
const count = (value, suffix) => Number.isSafeInteger(value) && value >= 0 ? value + suffix : '—'
const deployUrl = 'https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/sweep'
const workerName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const verifyWallets = '核对收款地址和付费钱包地址，按网络和代币先选「仅观察」。确认模拟结果后，再逐项开启「自动执行」。'
const alternative = '备选方案 · 独立部署执行器'

function shopWorkerName() {
  const { hostname = '', protocol, port } = window.location ?? {}
  const [shop, account, ...domain] = hostname.split('.')
  if (protocol !== 'https:' || port || domain.join('.') !== 'workers.dev' ||
    !workerName.test(shop) || !workerName.test(account)) return ''
  if (shop.includes('--') || /^(?:[0-9a-f]{8}|preview|staging|branch|pr-?\d+)-/.test(shop)) return ''
  return shop
}

function amount(value, market) {
  try {
    units(value, market.decimals)
    return money(value, marketSymbol(market))
  } catch {
    return '—'
  }
}

function localSetup({ custom = false, embedded = false } = {}) {
  const help = fold(embedded ? alternative : '本机配置独立执行器',
    custom && hint('自管 Hub 或合约配置有变时，须使用与店铺相同的源码和合约表。'),
    hint('1. 已有执行器请保留原项目和绑定，勿重复部署。首次独立部署时在本机店铺源码目录运行以下命令。替换两处占位内容，去掉尖括号。'),
    code('npm run setup:sweep -- --shop <店铺 Worker 名> --treasury <收款地址>'),
    hint('2. 命令只生成本机配置。核对账号和收款地址后，按终端提示配置本店专用的低余额 Gas 钱包。私钥只放在独立执行器的 Cloudflare Secret 中，严禁使用收款钱包私钥。'),
    hint('3. 连接后' + verifyWallets),
  )
  help.open = custom && !embedded
  return help
}

function deployment(treasury) {
  const help = localSetup()
  const intro = hint('')
  const worker = field('店铺 Worker 名 · 请核对正式名称', 'shopWorker', {
    value: shopWorkerName(), placeholder: '从 Cloudflare 复制店铺 Worker 名，不含域名',
    autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', oninput: update,
  })
  const project = el('div', { role: 'status' })
  const actions = row()
  const treasuryLine = copyLine('SWEEP_TREASURY · 本店公开收款地址，不加 eoa:', treasury, 'sweep-treasury', true)
  const warning = banner('SWEEP_PRIVATE_KEY 只在独立执行器的 Cloudflare Secret 中填写。请用本店专用的独立低余额 Gas 钱包私钥，严禁使用收款钱包私钥、店铺密钥或助记词。')
  const note = hint('按项目名自动绑定本店并配置 Cron，可能需等 15 分钟再检查连接。默认手动归集。' + verifyWallets)
  const instructions = stack()
  const title = '独立部署自动归集执行器'
  let localOnly
  function update() {
    const shop = worker.querySelector('input').value.trim()
    const long = shop.length > 57
    if (localOnly !== long) {
      localOnly = long
      help.open = long
      intro.textContent = (long ? '' : '用店铺所在的 Cloudflare 账号，勾选创建私有 Git 仓库。') + '已有执行器请检查连接，勿重复部署。'
      instructions.replaceChildren(treasuryLine, ...(long ? [] : [warning, note]))
    }
    if (long) {
      project.replaceChildren(hint('店铺 Worker 名超过 57 个字符，请用下方本机配置，勿自行截短。'))
      actions.replaceChildren()
      return
    }
    const valid = workerName.test(shop)
    const name = shop + '-sweep'
    const issue = shop ? '仅限小写字母、数字和连字符，首尾不能是连字符。'
      : '使用自定义域名或预览网址时，请手动填写正式店铺的 Worker 名。'
    project.replaceChildren(valid
      ? copyLine('执行器项目名 · 必须为店铺 Worker 名加 -sweep', name, 'sweep-project', name.length > 22)
      : hint(issue))
    if (valid && name.length > 42) project.querySelector('textarea').setAttribute('rows', 3)
    actions.replaceChildren(valid ? storefront(title, deployUrl, 'button primary')
      : el('button', { type: 'button', class: 'button primary', disabled: true }, title))
  }
  update()
  return [intro, worker, project, instructions, actions, help]
}

function firstConnection({ treasury, executor, rules }, check) {
  const custom = rules.some((rule) => rule.selfHub || rule.hubChanged || rule.hubUnavailable)
  if (!executor.embedded) return panel(
    heading('自动归集执行器', badge('独立部署')),
    custom ? localSetup({ custom }) : deployment(treasury),
    row(check),
  )
  return panel(
    heading('自动归集执行器', badge('内置 · 可选')),
    hint('默认手动归集。无需新建 Worker、另设 Cron 或再填收款地址。沿用开店时的 SHOP_TREASURY，自动去掉 eoa: 前缀。'),
    div('tight',
      label('1. 在 Cloudflare 添加一个 Secret'),
      hint('打开店铺 Worker → 设置 → 变量和机密，新增以下名称的 Secret。'),
      code('SWEEP_PRIVATE_KEY'),
    ),
    banner('值只填本店专用的独立低余额 Gas 钱包私钥。店铺代码可读取这项密钥。严禁使用收款钱包私钥，切勿在本页输入私钥。'),
    div('tight', label('2. 保存后等约 1 分钟，点「检查连接」'), hint(verifyWallets)),
    row(check),
    custom ? localSetup({ custom, embedded: true }) : fold(alternative, deployment(treasury)),
  )
}

function switchHelp(executor) {
  const help = fold('切换执行器前',
    hint('先将所有网络和代币的规则改为手动归集，核清全部在途交易，包括待确认和需人工复核的交易。暂停营业不会停止归集。'),
    hint(executor.embedded
      ? '停用旧执行器。内置版移除店铺的 SWEEP_PRIVATE_KEY Secret，独立版停用原 Cron 定时任务。'
      : '停用旧执行器及其 Cron 定时任务。'),
    hint('距上次连接超过 10 分钟并确认已过期后，再接入新执行器。' + verifyWallets),
  )
  help.open = executor.issue === 'executor_conflict'
  return help
}

function connection(ctx, state) {
  const { treasury, signer, executor, jobs, rules } = state
  const check = act('检查连接', 'refresh', () => ctx.sync())
  const existing = executor.configured || executor.issue || signer || jobs.length ||
    rules.some((rule) => rule.signer || rule.version || rule.mode !== 'manual')
  if (ctx.data.shop.paymentMode === 'hosted' && !existing) {
    if (!rules.some((rule) => rule.eligible > 0)) return null
    return panel(heading('手动归集'), hint('请返回手动归集，按网络和代币查看并处理原有订单。'))
  }
  if (['direct', 'delegated'].includes(ctx.data.shop.paymentMode) && !existing && rules.length)
    return firstConnection(state, check)
  const issue = state.connectionIssue()
  const status = issue ? badge(signer || executor.issue ? '需检查' : '待连接', 'amber') : badge('最近已连接', 'mint')
  return panel(
    heading('自动归集执行器', status),
    facts(
      executor.kind && summary('上次连接方式', executor.kind === 'embedded' ? '店铺内置' : '独立部署'),
      summary('本店收款地址', code(treasury)),
      signer && signer.treasury !== treasury && summary('执行器收款地址', code(signer.treasury)),
      summary('付费钱包', signer ? code(signer.address) : '待连接'),
      summary('上次连接', date(signer?.lastSeen)),
    ),
    issue ? banner(issue, !signer && !executor.issue ? 'neutral' : 'warn') : hint(verifyWallets),
    issue && existing && hint('请检查原有配置，勿重复部署。'),
    row(check),
    existing && switchHelp(executor),
  )
}

function marketPanel(ctx, state, rule) {
  if (!state.rules.length) return panel(empty('coins', '暂时没有可设置的网络和代币',
    '请核对收款设置及店铺程序版本。', link('查看店铺设置', '#settings', 'settings')))
  const choices = state.rules.map((item) => {
    const { market, reason, hubUnavailable, hubChanged } = item
    const warning = hubUnavailable || hubChanged || (reasonText(reason) && !routine.has(reason)) ? ' · 需检查' : ''
    return [market.id, marketName(market) + ' · ' + ruleStatus(item) + warning]
  })
  if (!rule) choices.unshift(['', '请选择网络和代币'])
  const selector = field('网络与代币', 'marketId', {
    choices, value: rule?.marketId ?? '',
    onchange: ({ target }) => {
      const value = target.value
      target.value = rule?.marketId ?? ''
      if (state.rules.some((item) => item.marketId === value)) ctx.go(merchantRoute(value))
    },
  })
  if (!rule) return panel(heading('归集状态'), selector, banner('当前选项不可用，请重新选择。'))
  const { market, reason } = rule
  const note = reasonText(reason)
  return panel(
    heading('归集状态', badge(ruleStatus(rule))),
    selector,
    facts(
      summary('链 ID', market.chainId),
      summary('代币合约', code(market.token)),
      !rule.hubUnavailable && summary(rule.selfHub ? '商家自有 Hub' : '归集合约', code(rule.selfHub ?? HUB)),
      rule.mode !== 'manual' && rule.signer && summary('已绑定付费钱包', code(rule.signer)),
      summary('候选订单', count(rule.eligible, ' 笔') + ' · ' + amount(rule.total, market)),
      summary('今日已提交', count(rule.usedToday, ' 批') + '（UTC）'),
      summary('上次检查', date(rule.lastCheck)),
      !!rule.nextAt && summary('最早再检查', date(rule.nextAt)),
    ),
    rule.hubUnavailable
      ? banner('本链归集合约不可用。请检查店铺和自动归集执行器中固定的合约地址，现有规则只能暂停。')
      : rule.hubChanged && banner('归集合约已变更，自动调度已暂停。请核对新合约后重新保存规则。旧合约的订单请按原合约手动归集。'),
    rule.mode !== 'manual' && rule.signer && state.signer && rule.signer !== state.signer.address &&
      banner('付费钱包已更换。请确认新钱包归你控制，再更新规则。'),
    note && banner(note, routine.has(reason) ? 'neutral' : 'warn'),
  )
}

function jobRecord(job) {
  const market = marketCatalog.find((item) => item.id === job?.marketId)
  if (!market || !jobStates.has(job.state)) return banner('有一笔任务的网络、代币或状态无法核对。')
  const native = nativeSymbol(market)
  const note = job.reason === job.state || job.reason === 'manual_review' ? '' : reasonText(job.reason)
  const confirmed = job.state === 'confirmed'
  let hash, from, treasury, hub
  try {
    hash = job.hash ? asHash(job.hash) : null
    from = job.from ? wallet(job.from) : null
    treasury = job.treasury ? wallet(job.treasury) : null
    hub = job.selfHub ? wallet(job.selfHub) : HUB
  } catch {
    return banner(marketName(market) + ' 的交易哈希、合约或钱包资料异常，请核对原链记录。')
  }
  return div('record tight',
    div('spread',
      row(label(marketName(market)), badge(jobStates.get(job.state), confirmed ? 'mint' : 'amber')),
      hint('更新于 ' + date(job.updated)),
    ),
    row(label(amount(job.amount, market)), hint(count(job.count, ' 笔') + ' · ' + (confirmed ? '已归集' : '本批计划金额'))),
    note && (job.reason === 'submitted' ? hint(note) : banner(note)),
    job.state === 'review' && banner('同链新任务暂缓。请核对原链回执、通道转出和收款钱包入账，勿重复发送。'),
    job.state === 'reverted' && banner('交易执行失败，仍可能产生网络费。请核对余额和回执。'),
    fold('查看交易与费用',
      facts(
        summary('提交时间', date(job.created)),
        summary('代币合约', code(market.token)),
        summary(job.selfHub ? '商家自有 Hub' : '归集合约', code(hub)),
        summary('交易哈希', code(hash)),
        summary('收款地址', code(treasury)),
        summary('付费钱包', code(from)),
        summary('预计网络费', money(fromWei(job.feeWei), native)),
        summary('实付网络费', money(fromWei(job.actualFeeWei), native)),
      ),
    ),
  )
}

function recentJobs(jobs) {
  return panel(
    heading('最近归集任务', badge('全部网络')),
    jobs.length ? div('records', jobs.map(jobRecord))
      : empty('receipt', '暂无归集交易', '仅观察时请查看上次检查结果。'),
  )
}

export async function merchantPanel(ctx) {
  const title = titleBar('商家自动归集', '只处理钱包直连和委托订单。官方托管订单沿用原规则。',
    link('返回手动归集', '#sweep', 'back'))
  if (ctx.demo) return stack(title, panel(banner('只读演示不连接自动归集执行器，也不会发起交易。', 'neutral')))
  let state
  try {
    state = merchantState(await api('/merchant-sweep'), ctx.data.shop)
  } catch (error) {
    const text = error.status === 404 ? '当前店铺版本未提供自动归集，请核对是否已更新店铺程序。' : merchantError(error)
    return stack(title, panel(banner(text, 'bad'), row(act('重试', 'refresh', () => ctx.sync()))))
  }
  const executorPanel = connection(ctx, state)
  if (!executorPanel) return stack(title,
    panel(banner('新订单使用官方托管，无需配置商家自动归集。原有的直连和委托订单仍可手动归集。', 'neutral')))
  const requested = ctx.params.get('marketId')
  const rule = requested === null ? state.rules[0] : state.rules.find((item) => item.marketId === requested)
  return stack(
    title,
    ctx.data.shop.paymentMode === 'hosted' && banner('新订单使用官方托管。这里仍可管理原有的直连和委托订单。', 'neutral'),
    div('duo align-top', executorPanel, marketPanel(ctx, state, rule)),
    hint('仅处理足额验款且已交付的订单。每批按执行时的通道余额全额转入原收款地址。网络费由独立小额钱包另付，费用过高时等待下次检查。'),
    rule && ruleForm(ctx, state, rule),
    recentJobs(state.jobs),
  )
}
