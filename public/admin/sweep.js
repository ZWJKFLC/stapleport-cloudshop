import { api } from './api.js'
import {
  act,
  badge,
  banner,
  button,
  code,
  copyLine,
  decision,
  div,
  el,
  empty,
  facts,
  field,
  fold,
  heading,
  hint,
  label,
  link,
  panel,
  row,
  stack,
  summary,
  titleBar,
} from './ui.js'
import { marketName, marketSymbol, message, modeNames, money, timestamp, validId } from './values.js'
import { BSC_USDT, nativeSymbol } from './sweep-markets.js'
import {
  HUB,
  LIMIT,
  SweepError,
  address,
  asHash,
  check,
  decimal,
  sweepGroup,
  units,
} from './sweep-tx.js'
import { previewSweep, requireProvider, verifySweep } from './sweep-wallet.js'
import { forgetSweep, pendingSweep, sendSweep } from './sweep-pending.js'
import { checkManualOrders, merchantLocked, merchantRoute } from './merchant-locks.js'

const network = (market) => marketName(market) + ' · 链 ID ' + market.chainId
const amount = (sum, market) => money(decimal(sum, market.decimals), marketSymbol(market))
const total = (rows, market) => rows.reduce((sum, entry) => sum + units(entry.balance, market.decimals), 0n)
const selfSweepNotice = 'SelfSweep 参数仅支持 BSC USDT。此处可用钱包手动归集，直连和委托订单也可另行设置商家自动归集。'
const selfHubNotice = '旧版 SelfSweep 不支持商家自有 Hub。请使用钱包手动归集。若此合约仍为当前配置，也可启用商家自动归集。'
const hubInfo = (hub) => summary(hub === HUB ? '归集合约' : '商家自有 Hub', code(hub))
const issue = (error) => (error instanceof SweepError ? error.message : message(error))
const results = {
  pending: '交易尚未最终确认。请稍后查看，避免重复归集。',
  reverted: '交易执行失败。钱包可能已支付网络费，请复查通道余额。',
  empty: '交易已执行，但没有归集转账。可能已有其他人归集，请复查余额。',
  review: '到账金额、路径或事件与预览不符。请核实交易明细和国库到账。',
  confirmed: '交易已最终确认，归集事件和代币转账与预览一致。',
}

export async function refreshOrders(entries, post = api) {
  check(entries.length > 0 && entries.length <= LIMIT)
  const ids = entries.map((entry) => validId(entry.id))
  for (let i = 0; i < ids.length; i += 2) {
    const results = await Promise.allSettled(
      ids.slice(i, i + 2).map((id) => post('/orders/' + id + '/refresh', {})),
    )
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason
  }
}

export function selfSweepConfig(entries) {
  const { treasury, market, hub } = sweepGroup(entries)
  check(!entries.some(merchantLocked), '自动归集中的订单不能导出，请先核对自动归集记录。')
  check(hub === HUB, selfHubNotice)
  check(market === BSC_USDT, selfSweepNotice)
  const channels = entries.map((entry) => entry.channel)
  check(
    new Set(channels).size === channels.length &&
      channels.every((item) => typeof item === 'string' && /^[\da-f]{32}$/.test(item)),
  )
  return { CHAIN_IDS: '56', TREASURY: treasury, CHANNEL_ORDERS: channels.join(',') }
}

function review({ group, from, estimate, gasPrice, fee, gasLimit, logic, height }) {
  const { market } = group
  const native = nativeSymbol(market)
  const symbol = marketSymbol(market)
  const base = market.chainId === 8453
  return decision(
    '复核手动归集',
    stack(
      row(badge(network(market)), badge(group.entries.length + ' 个通道'), badge('模拟通过', 'mint')),
      facts(
        summary('预计转入国库', label(amount(group.total, market))),
        summary('国库地址', code(group.treasury)),
        summary('代币合约', code(market.token)),
        summary('签名钱包', code(from)),
        summary('协议费 / 垫付', '0 ' + symbol + ' / 0 ' + native),
        summary(base ? '预计执行费' : '预计网络费', money(decimal(estimate * gasPrice), native)),
        summary(base ? '请求的执行费上限' : '请求的费用上限', money(decimal(fee), native)),
      ),
      base && banner('上述执行费未含 Base 的 L1 数据费和运营费。请在钱包核对总费用。'),
      hint('签名钱包用 ' + native + ' 支付网络费。Gas 限额预留 20% 余量。请核对钱包中的网络、费用和合约地址。'),
      div('tight', hint(group.hub === HUB ? '调用 collectLean 的合约' : '调用 collectLean 的商家自有 Hub'), code(group.hub)),
      fold(
        '交易参数和通道',
        facts(
          summary('归集实现', code(logic)),
          summary('复核区块', BigInt(height).toString()),
          summary('Gas 限额', gasLimit.toString()),
          summary('单价', gasPrice + ' wei'),
          summary('转出 ' + native, '0'),
        ),
        group.entries.map((entry) =>
          div(
            'tight',
            row(code(entry.id), label(money(entry.balance, symbol))),
            code(entry.address),
            code(entry.path),
          ),
        ),
        div('tight', hint('调用数据'), code(group.data)),
      ),
      banner('合约按执行时的通道余额全额转入指定国库。若已有自动归集，可能只花费网络费。'),
    ),
    '到钱包确认交易',
  )
}

function pendingPanel(ctx, item) {
  const group = sweepGroup(item.entries)
  const { market } = group
  const status = el('div', { role: 'status' })
  const hashInput = field('钱包中的交易哈希', 'hash', {
    placeholder: '0x…',
    maxlength: 66,
    class: 'mono',
    autocomplete: 'off',
  })
  const hash = item.hash ? copyLine('交易哈希', item.hash) : hashInput
  const checkTx = act(
    '检查回执',
    'refresh',
    async () => {
      try {
        const value = item.hash || hashInput.querySelector('input').value.trim()
        check(/^0x(?!0{64}$)[\da-f]{64}$/i.test(value), '请从钱包复制完整的交易哈希。')
        status.replaceChildren(banner('正在核验交易和最终确认区块…', 'neutral'))
        const state = await verifySweep(requireProvider(window.ethereum), { ...item, hash: asHash(value) })
        status.replaceChildren(
          banner(marketName(market) + ' · ' + results[state], state === 'confirmed' ? 'good' : 'warn'),
        )
        if (state === 'pending') return
        const close = act('复查订单并结束本次核对', 'check', async () => {
          try {
            await refreshOrders(item.entries)
            await forgetSweep(window.localStorage, item)
            await ctx.sync('sweep')
          } catch (error) {
            status.append(banner(issue(error), 'bad'))
          }
        })
        status.append(row(close))
      } catch (error) {
        status.replaceChildren(banner(issue(error), 'bad'))
      }
    },
    'primary',
  )
  const release = act(
    '核对已取消或已替换的交易',
    null,
    async () => {
      if (
        !(await decision(
          '确认钱包已无待处理交易？',
          stack(
            row(badge(network(market)), label(amount(group.total, market))),
            div('tight', hint('代币合约'), code(market.token)),
            facts(hubInfo(group.hub)),
            code(group.treasury),
            banner(
              '请先在钱包核实交易已取消、已替换并最终确认，或确实未发送。若仍在等待，请勿解除本机保护。',
            ),
            hint('继续将复查订单并移除这条本机提醒。不会撤销或再次发送交易。'),
          ),
          '已核实，解除提醒',
        ))
      )
        return
      try {
        await refreshOrders(item.entries)
        await forgetSweep(window.localStorage, item)
        await ctx.sync('sweep')
      } catch (error) {
        status.replaceChildren(banner(issue(error), 'bad'))
      }
    },
    'quiet',
  )
  return panel(
    heading('本机归集记录', badge(item.hash ? '待核对' : '结果未知', 'amber')),
    row(
      badge(network(market)),
      label(amount(group.total, market)),
      hint(item.entries.length + ' 笔 · ' + timestamp(item.at)),
    ),
    div('tight', hint('代币合约'), code(market.token)),
    facts(hubInfo(group.hub)),
    div('tight', hint('国库地址'), code(group.treasury), hint('签名钱包'), code(item.from)),
    !item.hash && banner('钱包尚未返回有效哈希，请检查钱包活动，勿重复发起。'),
    hash,
    row(checkTx, release),
    status,
  )
}

function orderChoice(item, input, market) {
  const id = validId(item.id)
  const symbol = marketSymbol(market)
  return div(
    'record tight',
    div(
      'spread',
      el(
        'label',
        { class: 'choice' },
        input,
        div('tight', label(item.name), row(code(id), hint(timestamp(item.createdAt)))),
      ),
      row(
        merchantLocked(item) && badge('自动归集已锁定', 'amber'),
        badge(modeNames.get(item.paymentMode) ?? '待核对'),
        label(money(item.balance, symbol)),
      ),
    ),
    fold(
      '查看通道',
      div('tight', hint('订单收款地址'), code(item.address)),
      facts(
        summary('累计到账', money(item.received, symbol)),
        summary('已归集', money(item.swept, symbol)),
        summary('核验区块', item.block),
        summary('区块哈希', code(item.blockHash)),
        summary('通道路径', code(item.path)),
      ),
      row(link('订单详情', '#orders/' + id, 'right', 'text-link')),
    ),
  )
}

function groupPanel(ctx, { treasury, market, hub, rows }, blocked, path) {
  const available = rows.filter((item) => !merchantLocked(item))
  const selected = () => rows.filter((item, index) => !merchantLocked(item) && checks[index].checked)
  const controls = el('fieldset', { class: 'stack' })
  const info = label('')
  const report = el('div', { role: 'status' })
  const checks = rows.map((item) =>
    el('input', { type: 'checkbox', 'aria-label': '选择订单 ' + item.id, onchange: update }),
  )
  const all = button(
    available.length <= LIMIT ? '全选本组' : '选前 10 笔',
    null,
    () => {
      const batch = new Set(available.slice(0, LIMIT))
      checks.forEach((box, i) => {
        box.checked = batch.has(rows[i])
      })
      update()
    },
    'compact',
  )
  const clear = button(
    '清空',
    null,
    () => {
      checks.forEach((box) => {
        box.checked = false
      })
      update()
    },
    'compact quiet',
  )
  const refresh = act('复查所选', 'refresh', async () => {
    controls.disabled = true
    try {
      report.replaceChildren(banner('正在逐笔复查归集进度…', 'neutral'))
      await refreshOrders(selected())
      await ctx.sync(undefined, '已复查所选订单')
    } catch (error) {
      report.replaceChildren(banner(issue(error), 'bad'))
    } finally {
      controls.disabled = false
    }
  })
  const config = act(
    '自托管参数',
    'copy',
    async () => {
      controls.disabled = true
      try {
        const entries = selected()
        if (entries.some((entry) => entry.merchantLocked === false)) await checkManualOrders(entries, path)
        const values = selfSweepConfig(entries)
        report.replaceChildren(
          panel(
            heading('SelfSweep 参数'),
            hint(
              '仅含本次勾选的通道。新增订单需更新列表，另行配置 USDT 阈值和执行钱包。请勿同时手动归集或启用其他自动归集。',
            ),
            Object.entries(values).map(([name, value]) => copyLine(name, value)),
          ),
        )
      } catch (error) {
        report.replaceChildren(banner(issue(error), 'bad'))
      } finally {
        controls.disabled = false
      }
    },
    'quiet',
  )
  const preview = act(
    '连接钱包并预览',
    'wallet',
    async () => {
      controls.disabled = true
      try {
        const wallet = requireProvider(window.ethereum)
        const storage = window.localStorage
        check(!pendingSweep(storage), '本机有待核对的归集交易。请刷新后检查钱包记录。')
        report.replaceChildren(banner('正在核对权限、余额和预估网络费…', 'neutral'))
        const entries = selected()
        const plan = await previewSweep(wallet, entries)
        const active = () => controls.isConnected && window.ethereum === wallet
        const approve = async (preview) => {
          if (!await review(preview)) return false
          await checkManualOrders(entries, path)
          return true
        }
        const item = await sendSweep(plan, { storage, approve, active })
        if (!item) return report.replaceChildren(banner('已取消，未发起交易。', 'neutral'))
        if (item.unrecorded && item.hash) {
          report.replaceChildren(
            banner('请立即保存交易哈希，本机记录写入不完整。'),
            copyLine('交易哈希', item.hash),
          )
          return
        }
        await ctx.sync()
      } catch (error) {
        report.replaceChildren(banner(issue(error), 'bad'))
      } finally {
        controls.disabled = false
      }
    },
    'primary',
  )
  function update() {
    const chosen = selected()
    info.textContent = '已选 ' + chosen.length + ' 笔 · ' + amount(total(chosen, market), market)
    preview.disabled = blocked || !chosen.length
    refresh.disabled = clear.disabled = !chosen.length
    config.disabled = hub !== HUB || market !== BSC_USDT || !chosen.length
    all.disabled = !available.length
    checks.forEach((box, index) => {
      box.disabled = merchantLocked(rows[index]) || (!box.checked && chosen.length >= LIMIT)
    })
    report.replaceChildren()
  }
  update()
  controls.append(
    div('spread', row(info), row(all, clear)),
    div(
      'records',
      rows.map((item, i) => orderChoice(item, checks[i], market)),
    ),
    div('spread', config, row(refresh, preview)),
    ...(hub !== HUB ? [hint(selfHubNotice)] : market === BSC_USDT ? [] : [hint(selfSweepNotice)]),
    report,
  )
  const current = address(ctx.data.shop.treasury) === treasury
  return panel(
    heading(network(market), badge(amount(total(rows, market), market))),
    facts(
      summary(current ? '当前国库' : '历史国库', code(treasury)),
      summary('代币合约', code(market.token)),
      hubInfo(hub),
      summary('网络费币种', nativeSymbol(market)),
    ),
    !current && banner('这些订单仍会归集到下单时的国库，请核对地址。'),
    available.length < rows.length && banner([
      '自动归集已锁定 ' + (rows.length - available.length) + ' 笔。需要手动处理时先暂停自动归集，已提交的交易须等核对完成。',
      link('查看自动归集', '#' + merchantRoute(market.id), 'right', 'text-link'),
    ]),
    controls,
  )
}

export async function sweepPage(ctx) {
  if (ctx.params.get('merchant') === '1') return (await import('./merchant-panel.js')).merchantPanel(ctx)
  const cursor = ctx.params.get('cursor')
  const query = cursor && cursor.length <= 512 ? '?' + new URLSearchParams({ cursor }) : ''
  const path = '/sweep' + query
  const { rows, next } = await api(path)
  const groups = new Map()
  const balances = new Map()
  const invalid = []
  for (const item of rows) {
    try {
      const { treasury, market, total, hub } = sweepGroup([item])
      const key = market.id + '/' + treasury + '/' + hub
      if (!groups.has(key)) groups.set(key, { treasury, market, hub, rows: [] })
      groups.get(key).rows.push(item)
      balances.set(market, (balances.get(market) ?? 0n) + total)
    } catch (error) {
      invalid.push(banner(['订单 ', code(item?.id), ' · ', issue(error)], 'bad'))
    }
  }
  let pending
  try {
    const stored = pendingSweep(window.localStorage)
    if (stored) pending = pendingPanel(ctx, stored)
  } catch (error) {
    pending = banner(
      error instanceof SweepError ? error.message : '请允许本机存储归集记录，再刷新重试。',
      'bad',
    )
  }
  return stack(
    titleBar('资金归集', '足额核收后即可发货。可稍后分批归集，也可继续接单。',
      link('商家自动归集', '#' + merchantRoute(), 'settings')),
    pending,
    invalid,
    rows.length
      ? panel(
          heading('本页待归集', label(groups.size + ' 组')),
          balances.size > 0 &&
            facts([...balances].map(([market, sum]) => summary(marketName(market), amount(sum, market)))),
          groups.size > balances.size && hint('以上按网络和代币汇总，可能包含不同国库或归集合约。请在各组分别核对地址。'),
          invalid.length > 0 && hint('金额仅包含已核对网络、代币和通道的订单。'),
          hint('每次选择同一网络、代币合约、归集合约和国库的 1 至 10 笔。手动归集的协议费和垫付额均为 0，签名钱包另付网络费。'),
          hint('官方或自托管服务可能已归集。先复查所选订单，再决定是否使用钱包。'),
        )
      : panel(
          empty(
            'checkRing',
            '本页没有待归集款项',
            '归集记录以链上最终确认为准。',
            link('查看订单', '#orders', 'receipt'),
          ),
        ),
    [...groups.values()].map((group) => groupPanel(ctx, group, !!pending, path)),
    (cursor || next) &&
      div(
        'row end',
        cursor && link('回到首页', '#sweep', 'back'),
        next && link('下一页', '#sweep?' + new URLSearchParams({ cursor: next }), 'right'),
      ),
  )
}
