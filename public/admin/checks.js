import { api } from './api.js'
import { modeNames, Problem, timestamp, wallet } from './values.js'
import {
  badge,
  banner,
  code,
  div,
  el,
  facts,
  fold,
  form,
  heading,
  hint,
  panel,
  row,
  stack,
  submit,
  summary,
} from './ui.js'

const schedules = new Map([
  ['recent', '10 分钟内已完成'],
  ['missing', '暂无运行记录'],
  ['stale', '10 分钟内无有效记录'],
])
const validTime = (value) =>
  Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime())

export function checkReport(result, shop, quick = false) {
  const { mode, chain, schedule, checkedAt, lastRunAt, service } = result ?? {}
  if (
    result?.ok !== true ||
    !modeNames.has(mode) ||
    !validTime(checkedAt) ||
    !schedules.has(schedule) ||
    (schedule === 'missing' ? lastRunAt !== null : !validTime(lastRunAt)) ||
    typeof chain?.ok !== 'boolean' ||
    (chain.ok && (!Number.isSafeInteger(chain.block) || chain.block <= 0 || !validTime(chain.time))) ||
    (mode === 'hosted' ? !['ok', 'failed'].includes(service) : service !== 'unused')
  )
    throw new Problem('unavailable')
  const treasury = wallet(result.treasury).toLowerCase()
  const notes = []
  if (mode !== (shop.paymentMode ?? 'hosted') || treasury !== shop.treasury.toLowerCase()) {
    notes.push('店内保存的收款设置与本页不同，请刷新后核对收款方案和地址。')
  }
  if (!chain.ok) {
    notes.push(
      mode === 'delegated'
        ? '无法读取链上数据。请检查独立 RPC 是否可访问 BSC 主网并读取最终区块。'
        : '无法核对 BSC 最终区块、USDT 或收款通道。请稍后重试。',
    )
  }
  if (service === 'failed') notes.push('未确认官方收款服务可用并已启用 BSC，请稍后重试。')
  if (schedule !== 'recent') {
    notes.push(
      quick
        ? schedule === 'missing'
          ? '新店首次打开后，请等约 1 分钟，再点「检查运行状态」。仍无记录时，请在 Cloudflare 中检查定时任务运行记录和 ShopStore 绑定。'
          : '请在 Cloudflare 中检查本店 Worker 的定时任务运行记录和 ShopStore 绑定。'
        : '请在 Cloudflare Worker 中将 Cron 触发器设为每分钟一次（* * * * *）。更改后可能需要 15 分钟生效。',
    )
  }
  return {
    plan: modeNames.get(mode),
    treasury,
    checkedAt: timestamp(checkedAt),
    notes,
    schedule: schedules.get(schedule),
    recent: schedule === 'recent',
    lastRun: lastRunAt ? timestamp(lastRunAt) : '暂无记录',
    block: chain.ok ? '#' + chain.block : null,
    blockTime: chain.ok ? timestamp(chain.time) : null,
    service,
  }
}

function results(report, quick) {
  const service =
    report.service === 'unused'
      ? badge('本方案无需使用')
      : report.service === 'ok'
        ? badge('正常 · BSC 已启用', 'mint')
        : badge('未通过', 'amber')
  return stack(
    div(
      'tight',
      report.notes.length
        ? banner(
            div(
              'tight',
              report.notes.map((note) => el('p', {}, note)),
            ),
          )
        : banner('各项检查正常', 'good'),
      hint(report.plan + ' · 检查于 ' + report.checkedAt),
    ),
    facts(
      summary(quick ? 'SQLite 与店铺密钥' : 'D1 与部署密钥', badge('已核对', 'mint')),
      summary('BSC 56 · USDT', report.block ? badge('正常', 'mint') : badge('未通过', 'amber')),
      summary('官方收款服务', service),
      summary('定时任务', badge(report.schedule, report.recent ? 'mint' : 'amber')),
    ),
    div(
      'tight',
      hint('最近一次任务完成记录 · ' + report.lastRun),
      hint('正常运行时约每 5 分钟记录一次，即使没有订单也会更新。'),
    ),
    fold(
      '查看收款核对明细',
      div('tight', hint('已保存的收款地址'), code(report.treasury)),
      report.block
        ? div(
            'tight',
            hint('最终区块 ' + report.block + ' · ' + report.blockTime),
            hint('已读取 BSC 主网的 USDT、Hub 与收款通道。'),
          )
        : hint('未取得完整的最终区块和通道数据。'),
    ),
  )
}

export function checksPanel(shop, quick = false) {
  const output = el('div', { role: 'status', 'aria-live': 'polite' })
  const mode = badge(modeNames.get(shop.paymentMode ?? 'hosted'))
  const checks = form(
    'checks',
    async (target) => {
      output.replaceChildren(hint('正在检查链上读取和定时任务…'))
      try {
        const report = checkReport(await api('/checks', {}), shop, quick)
        if (!target.isConnected) return
        mode.textContent = report.plan
        output.replaceChildren(results(report, quick))
      } catch (error) {
        output.replaceChildren()
        if (error?.code === 'uncertain') throw new Problem('unavailable')
        throw error
      }
    },
    heading('开店自检', mode),
    div(
      'tight',
      hint('点击后按已保存的收款方案发起只读网络检查，不建单、不转账。'),
      hint('仅检查连通性，无法证明钱包归属或实际收付款能力。'),
    ),
    row(submit('检查运行状态', 'checkRing', '')),
    output,
  )
  return panel(checks)
}
