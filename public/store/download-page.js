import { now } from './api.js'
import { inspectTicket } from './download.js'
import { downloadError, filePanel } from './file-panel.js'
import { validTicket } from './model.js'
import { dateText, h, icon, link, note, skeleton, t, warning } from './ui.js'

export function downloadFragment() {
  if (!/^#download=/i.test(location.hash)) return
  const value = location.hash.slice(10)
  try {
    history.replaceState(history.state, '', location.pathname)
  } catch {
    location.replace(location.pathname)
    return ''
  }
  if (!['/', '/en/'].includes(location.pathname)) return
  return validTicket(value) ? value : ''
}

export function downloadPage(ticket) {
  const node = h('section', { class: 'sheet stack download-page', 'data-testid': 'download-page' })
  let panel, timer, pending
  let destroyed = false
  function clear() {
    clearTimeout(timer)
    pending?.abort()
    pending = null
    panel?.destroy()
    panel = null
    node.replaceChildren(skeleton())
  }
  function render(...children) {
    node.replaceChildren(
      h('h1', {}, t('临时下载', 'Temporary download')),
      ...children,
      link('/orders', 'btn', icon('orders'), t('查看本机订单', 'View orders on this device')),
    )
  }
  function expire() {
    ticket = ''
    clear()
    render(warning(downloadError({ code: 'download_expired' }, true)))
  }
  async function load() {
    clear()
    if (destroyed || document.hidden) return
    document.title = t('临时下载', 'Temporary download')
    if (!ticket) return expire()
    pending = new AbortController()
    const { signal } = pending
    try {
      const file = await inspectTicket(ticket, signal)
      if (signal.aborted || document.hidden) return
      panel = filePanel(file)
      timer = setTimeout(expire, Math.max(0, file.expiresAt - now()))
      render(
        note(t('链接有效期至 ', 'Link expires ') + dateText(file.expiresAt, true)),
        panel.node,
        note(t(
          '请勿分享此链接。刷新后需重新打开链接，过期后请到原订单重新获取。',
          'Keep this link private. Reopen it if you refresh. After it expires, get a new one from the original order.',
        )),
      )
    } catch (error) {
      if (signal.aborted || document.hidden) return
      if (['download_expired', 'not_found', 'download_invalid'].includes(error?.code)) return expire()
      render(
        warning(downloadError(error, true)),
        h('button', { class: 'btn', type: 'button', click: load }, icon('refresh'), t('重试', 'Retry')),
      )
    }
  }
  function destroy() {
    destroyed = true
    ticket = ''
    clear()
    document.removeEventListener('visibilitychange', load)
    window.removeEventListener('pagehide', destroy)
  }
  document.addEventListener('visibilitychange', load)
  window.addEventListener('pagehide', destroy, { once: true })
  load()
  return { node, load, destroy }
}
