import { Problem } from './values.js'
import { el } from './ui.js'
import { requestReport } from './reports-query.js'

const validCursor = /^\d{1,15}\.(o_[0-9a-f]{32})$/

export async function ordersFile(filters, expected, progress = () => {}, coupon = '') {
  if (!Number.isSafeInteger(expected) || expected < 1 || expected > 5000) throw new Problem('unavailable')
  const params = new URLSearchParams(filters)
  params.delete('cursor')
  const chunks = ['\ufeff']
  let total = 0
  let header
  const seen = new Set()
  for (;;) {
    const response = await requestReport(params, coupon, true)
    const next = response.headers.get('x-report-next')
    const count = Number(response.headers.get('x-report-rows'))
    const lines = (await response.text()).replace(/^\ufeff/, '').split('\r\n')
    const title = lines.shift()
    if (
      !title || (header && title !== header) || lines.pop() !== '' ||
      !Number.isInteger(count) || count < 1 || count > 500 || lines.length !== count ||
      total + count > expected
    )
      throw new Problem('conflict')
    let last
    for (const line of lines) {
      last = /^"(o_[0-9a-f]{32})",/.exec(line)?.[1]
      if (!last || seen.has(last)) throw new Problem('conflict')
      seen.add(last)
    }
    if (next && (count !== 500 || validCursor.exec(next)?.[1] !== last || total + count === expected))
      throw new Problem('conflict')
    if (!header) {
      header = title
      chunks.push(header, '\r\n')
    }
    chunks.push(lines.join('\r\n'), '\r\n')
    total += count
    progress(total)
    if (!next) break
    params.set('cursor', next)
  }
  if (total !== expected) throw new Problem('conflict')
  return new Blob(chunks, { type: 'text/csv;charset=utf-8' })
}

export function saveOrders(file, filters) {
  const href = URL.createObjectURL(file)
  const download = 'orders-' + filters.get('from') + '-' + filters.get('to') + '.csv'
  const anchor = el('a', { download, href, hidden: true })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
}
