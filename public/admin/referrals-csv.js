import { Problem, message } from './values.js'
import { act, div, el, toast } from './ui.js'

export const validSource = (id) => typeof id === 'string' && /^r_[a-f0-9]{32}$/.test(id)
const positive = (text) => /^[1-9]\d{0,15}$/.test(text) && Number.isSafeInteger(Number(text))

async function batch(path) {
  try {
    const response = await fetch(path, {
      credentials: 'same-origin',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(45000),
      headers: { Accept: 'text/csv' },
    })
    if (response.status === 401) throw new Problem('unauthorized', 401)
    if (!response.ok || !/^text\/csv(?:;|$)/i.test(response.headers.get('content-type')))
      throw new Problem('unavailable')
    const rows = response.headers.get('x-report-rows')
    const next = response.headers.get('x-report-next')
    if (!positive(rows) || Number(rows) > 500 || (next !== null && !positive(next)))
      throw new Problem('conflict')
    const lines = (await response.text()).replace(/^\ufeff/, '').split('\r\n')
    const header = lines.shift()
    if (!header || lines.pop() !== '' || lines.length !== Number(rows)) throw new Problem('conflict')
    return { lines, next, header }
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem('unavailable')
  }
}

export async function referralFile({ id, orders }, progress = () => {}) {
  if (!validSource(id) || !Number.isSafeInteger(orders) || orders < 1) throw new Problem('bad_request')
  const path = '/api/admin/referrals/' + id + '/orders.csv'
  const chunks = ['\ufeff']
  const seen = new Set()
  let title
  let cursor = null
  do {
    const { lines, next, header } = await batch(path + (cursor ? '?cursor=' + cursor : ''))
    if (title && title !== header) throw new Problem('conflict')
    if (!title) {
      title = header
      chunks.push(title, '\r\n')
    }
    for (const line of lines) {
      const order = /^"(o_[a-f0-9]{32})",/.exec(line)?.[1]
      if (!order || seen.has(order) || /[\r\n]/.test(line)) throw new Problem('conflict')
      seen.add(order)
    }
    if (next ? lines.length !== 500 || seen.size >= orders || (cursor && Number(next) >= Number(cursor))
      : seen.size !== orders)
      throw new Problem('conflict')
    chunks.push(lines.join('\r\n'), '\r\n')
    cursor = next
    progress(seen.size)
  } while (cursor)
  return new Blob(chunks, { type: 'text/csv;charset=utf-8' })
}

function save(file, id) {
  const href = URL.createObjectURL(file)
  const download = 'referrals-' + id + '.csv'
  const anchor = el('a', { download, href, hidden: true })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
}

export function downloadButton(ctx, source) {
  const progress = el('small', { class: 'muted', role: 'status' })
  const button = act('导出 CSV', 'receipt', async () => {
    try {
      const file = await referralFile(source, (total) => {
        if (!button.isConnected) throw new Problem('conflict')
        progress.textContent = '已读取 ' + total + ' / ' + source.orders + ' 笔'
      })
      save(file, source.id)
      toast('已导出 ' + source.orders + ' 笔渠道订单')
    } catch (error) {
      if (!button.isConnected) return
      if (error.status === 401) return ctx.sync()
      const conflict = '导出期间订单有变化或明细不完整，请刷新后重新导出。'
      toast(error.code === 'conflict' ? conflict : message(error), 'bad')
    } finally {
      progress.textContent = ''
    }
  }, 'compact')
  return div('referral-download tight', button, progress)
}
