import { api } from './api.js'
import { Problem } from './values.js'
import {
  badge,
  banner,
  checked,
  control,
  div,
  field,
  form,
  heading,
  hint,
  panel,
  read,
  row,
  submit,
  toast,
  toggle,
} from './ui.js'

const topics = ['stock', 'paid', 'delivered', 'tickets']
const validTime = (value) => value === null || (Number.isSafeInteger(value) && value > 0 && value < 1e10)
const localTime = (seconds) => new Date(seconds * 1000).toLocaleString('zh-CN')

export function alertSettings(data) {
  const { revision, stock, threshold, paid, delivered, tickets, lastSentAt, retryAt } = data ?? {}
  if (
    typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision) ||
    topics.some((key) => typeof data[key] !== 'boolean') ||
    !Number.isInteger(threshold) || threshold < 0 || threshold > 999 ||
    !validTime(lastSentAt) || !validTime(retryAt)
  ) throw new Problem('unavailable')
  return { revision, stock, threshold, paid, delivered, tickets, lastSentAt, retryAt }
}

export function alertChoices(target, settings) {
  const choices = Object.fromEntries(topics.map((key) => [key, checked(target, key)]))
  const value = choices.stock ? read(target, 'threshold') : String(settings.threshold)
  if (!/^\d{1,3}$/.test(value)) throw new Problem('bad_request')
  return { revision: settings.revision, ...choices, threshold: Number(value) }
}

export function alertPanel(initial) {
  const box = panel()
  function render(settings) {
    const count = topics.filter((key) => settings[key]).length
    const save = async (target) => {
      const data = await api('/telegram/alerts', alertChoices(target, settings))
      if (!box.isConnected) return
      const saved = alertSettings(data.alerts)
      render(saved)
      toast(topics.some((key) => saved[key]) ? '已保存店主提醒设置。' : '已关闭店主提醒。')
    }
    const choices = form(
      'telegram-alerts',
      save,
      toggle('已付款待处理', 'paid', settings.paid, '已核收，仍待交付、采购或复核的订单。'),
      toggle('已交付', 'delivered', settings.delivered, '从开启时起统计新交付的订单。'),
      toggle('新工单和追问', 'tickets', settings.tickets, '只提醒仍待回复的工单。'),
      toggle('低库存和售罄', 'stock', settings.stock, '上架商品首次达到阈值或售罄时提醒。'),
      field('低库存阈值（0–999，填 0 只报售罄）', 'threshold', {
        type: 'number',
        inputmode: 'numeric',
        min: 0,
        max: 999,
        step: 1,
        required: true,
        suffix: '件',
        value: settings.threshold,
        disabled: !settings.stock,
      }),
      row(submit('保存提醒设置')),
    )
    control(choices, 'stock').addEventListener('change', () => {
      control(choices, 'threshold').disabled = !checked(choices, 'stock')
    })
    box.replaceChildren(
      heading('店主私聊提醒', badge(count ? '已订阅 ' + count + ' 项' : '已关闭', count ? 'mint' : '')),
      hint('只向已绑定的店主发送数量摘要和本店后台链接。默认关闭，解绑后需重新订阅。'),
      choices,
      div(
        'tight',
        hint('后台任务空闲时合并发送，每 5 分钟最多一条。全部关闭后保存即可退订。'),
        settings.lastSentAt && hint('最近发送于 ' + localTime(settings.lastSentAt)),
        settings.retryAt && banner('上次发送未成功，将在 ' + localTime(settings.retryAt) + ' 后重试。'),
      ),
    )
  }
  let settings
  try {
    settings = alertSettings(initial)
  } catch {
    box.replaceChildren(heading('店主私聊提醒'), banner('暂时无法读取提醒设置，请刷新连接状态后重试。'))
    return box
  }
  render(settings)
  return box
}
