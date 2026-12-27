import { svg } from './icons.js'
import { money } from './values.js'
import { div, el, heading, hint, label, panel, row } from './ui.js'

function units(text) {
  const [whole, part = ''] = text.split('.')
  return BigInt(whole + part.padEnd(6, '0'))
}

function value(units) {
  const digits = String(units).padStart(7, '0')
  return (digits.slice(0, -6) + '.' + digits.slice(-6)).replace(/\.?0+$/, '')
}

export function periods(days) {
  const groups = []
  for (const [index, day] of days.entries()) {
    const key = days.length > 91 ? day.date.slice(0, 7) : days.length > 31 ? Math.floor(index / 7) : day.date
    if (key !== groups.at(-1)?.key) groups.push({ key, from: day.date, verified: 0, amount: 0n })
    const period = groups.at(-1)
    period.to = day.date
    period.verified += day.verified
    period.amount += units(day.sales)
  }
  return groups.map(({ key, ...period }) => ({ ...period, sales: value(period.amount) }))
}

export function trend(days) {
  const series = periods(days)
  const peak = series.reduce((best, p) => p.amount >= best.amount ? p : best)
  const caption = div('report-readout row')
  const bars = div('report-bars')
  let current
  const selected = (bar, date, p) => {
    if (bar === current) return
    current?.setAttribute('aria-pressed', 'false')
    current = bar
    bar.setAttribute('aria-pressed', 'true')
    caption.replaceChildren(hint(date), label(money(p.sales)), hint(p.verified + ' 笔成交'))
  }
  for (const p of series) {
    const date = p.from === p.to ? p.from : p.from + ' 至 ' + p.to
    const height = p.amount === 0n ? 0 : Math.max(1, Number((p.amount * 10000n) / peak.amount) / 100)
    const bar = el(
      'button',
      {
        type: 'button',
        'aria-label': date + '，成交额 ' + money(p.sales) + '，' + p.verified + ' 笔',
        'aria-pressed': 'false',
        onclick: () => selected(bar, date, p),
        onmouseenter: () => selected(bar, date, p),
        onfocus: () => selected(bar, date, p),
      },
      svg(
        'svg',
        { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        svg('rect', { x: 0, y: 100 - height, width: 100, height, fill: 'currentColor' }),
      ),
    )
    bars.append(bar)
    if (p === peak) selected(bar, date, p)
  }
  const axis = div(
    'spread report-axis',
    hint(days[0].date),
    days.length > 1 && hint(days.at(-1).date),
  )
  return panel(
    heading('销售趋势', hint('成交额 · ' + (days.length > 91 ? '按月' : days.length > 31 ? '每 7 天' : '按日'))),
    caption,
    div('tight', bars, axis),
  )
}
