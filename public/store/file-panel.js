import { now } from './api.js'
import { authorizeFile, collectFile, mediaType, validFile } from './download.js'
import { validProof } from './model.js'
import { box, dateText, h, icon, link, message, note, t, warning } from './ui.js'

function sizeText(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
}

function action(id, label, click, glyph, className = 'btn') {
  return h(
    'button',
    { type: 'button', class: className, 'data-testid': 'order-file-' + id, click },
    glyph && icon(glyph),
    label,
  )
}

function status(text) {
  return h('p', { class: 'note', role: 'status' }, text)
}

export function downloadError(error, temporary) {
  switch (error?.code) {
    case 'download_expired':
    case 'not_found':
    case 'missing':
      return temporary
        ? t('链接无效或已过期。请回到原订单重新获取。', 'This link is invalid or expired. Get a new one from the original order.')
        : t('下载授权已失效。请重试，或刷新订单核对取货期限。', 'Download access expired. Retry or refresh the order to check the deadline.')
    case 'media_unsupported':
      return t('此文件无法在线播放，请下载后打开。', 'Preview unavailable. Download the file to open it.')
    case 'invalid_part':
    case 'download_invalid':
      return t('文件信息或大小不符，已停止下载。请重试或联系商家。', 'File details or size did not match. Retry or contact the merchant.')
    case 'telegram_blocked':
    case 'rate_limited':
      return message(error)
    default:
      return t('暂时无法获取文件，请稍后再试。', 'Unable to retrieve the file. Please try again.')
  }
}

function linkPanel(file, receipt, allowed) {
  const open = action('link-open', t('在其他设备下载', 'Download on another device'), toggle, null, 'copy')
  const panel = h('div', { class: 'stack', id: 'order-file-link' })
  const result = box('stack')
  const copy = action('link-copy', t('复制临时链接', 'Copy temporary link'), issue, 'copy')
  open.setAttribute('aria-controls', 'order-file-link')
  open.setAttribute('aria-expanded', 'false')
  let pending, timer

  function close() {
    clearTimeout(timer)
    pending?.abort()
    pending = null
    result.replaceChildren()
    panel.replaceChildren()
    open.setAttribute('aria-expanded', 'false')
    copy.disabled = false
  }
  function toggle() {
    if (!allowed()) return
    if (panel.childElementCount) return close()
    open.setAttribute('aria-expanded', 'true')
    panel.append(
      note(t(
        '任何持有链接的人都能下载文件，请勿转发。链接最长有效 10 分钟，取货期结束时立即失效。',
        'Anyone with this link can download the file. Keep it private. It expires in up to 10 minutes or when order access ends, whichever comes first.',
      )),
      copy,
      result,
    )
  }
  async function issue() {
    if (pending || !allowed() || !copy.isConnected) return
    clearTimeout(timer)
    pending = new AbortController()
    const { signal } = pending
    copy.disabled = true
    result.replaceChildren(status(t('正在获取链接…', 'Getting link…')))
    try {
      const { ticket, expiresAt } = await authorizeFile(receipt, file, signal)
      if (signal.aborted || !allowed()) return
      const url = location.origin + '/#download=' + ticket
      const deadline = t('有效期至 ', 'Expires ') + dateText(expiresAt, true)
      timer = setTimeout(close, Math.max(0, expiresAt - now()))
      try {
        await navigator.clipboard.writeText(url)
        if (!signal.aborted && allowed())
          result.replaceChildren(status(t('临时链接已复制。', 'Link copied. ') + deadline))
      } catch {
        if (signal.aborted || !allowed()) return
        const input = h('input', {
          type: 'text', readonly: true, autocomplete: 'off', spellcheck: 'false', dir: 'ltr',
          'aria-label': t('临时下载链接', 'Temporary download link'),
        })
        input.value = url
        result.replaceChildren(status(t('请手动复制。', 'Copy manually. ') + deadline), input)
        input.select()
      }
    } catch (error) {
      if (!signal.aborted && allowed()) result.replaceChildren(warning(downloadError(error, false)))
    } finally {
      if (!signal.aborted) {
        copy.disabled = false
        pending = null
      }
    }
  }
  return { node: box('stack file-link', open, panel), close }
}

export function filePanel(file, receipt) {
  const until = receipt ? receipt.accessUntil : file.expiresAt
  const node = h('section', { class: 'stack file-panel', 'data-testid': 'order-file', 'data-nosnippet': true })
  const save = action('download', t('下载文件', 'Download file'), () => start(false), 'download', 'btn primary')
  const play = mediaType(file.name) && action('play', t('在线播放', 'Play here'), () => start(true), 'play')
  const result = box('stack')
  let pending, player, objectURL, timer
  let destroyed = false
  const allowed = () => !destroyed && node.isConnected && !document.hidden && now() < until
  const share = receipt && linkPanel(file, receipt, allowed)
  node.append(
    box('row file-name', h('strong', { dir: 'auto', translate: 'no' }, file.name), note(sizeText(file.size))),
    box('row file-actions', save, play),
    result,
  )
  if (share) node.append(share.node)

  function clear() {
    clearTimeout(timer)
    pending?.abort()
    pending = null
    if (player) {
      player.pause()
      player.removeAttribute('src')
      player.load()
      player = null
    }
    if (objectURL) URL.revokeObjectURL(objectURL)
    objectURL = null
    result.replaceChildren()
    save.disabled = destroyed
    if (play) play.disabled = destroyed
  }
  function download() {
    const anchor = link(objectURL, 'copy', t('再次保存', 'Save again'))
    anchor.setAttribute('download', file.name)
    result.replaceChildren(
      box('row file-actions', status(t('文件已就绪，请在浏览器中确认保存。', 'File ready. Check your browser’s downloads.')), anchor),
    )
    timer = setTimeout(clear, Math.min(30_000, Math.max(0, until - now())))
    anchor.click()
  }
  function preview() {
    const media = h(mediaType(file.name) === 'audio/mpeg' ? 'audio' : 'video', {
      controls: true,
      playsinline: true,
      'aria-label': file.name,
      'data-testid': 'order-file-media',
      error: () => {
        if (player !== media || !allowed()) return
        clear()
        result.append(warning(downloadError({ code: 'media_unsupported' })))
      },
    })
    player = media
    media.src = objectURL
    const stop = action('stop', t('关闭播放', 'Close player'), () => {
      clear()
      play.focus()
    })
    result.replaceChildren(media, stop)
    media.play().catch(() => {})
  }
  async function start(previewing) {
    if (pending || !allowed()) return
    clear()
    share?.close()
    pending = new AbortController()
    const { signal } = pending
    const trigger = previewing ? play : save
    const label = previewing ? t('正在载入媒体', 'Loading media') : t('正在下载', 'Downloading')
    const bar = h('progress', { max: file.size, value: 0, 'aria-label': label })
    const count = status(label + ' 0%')
    const cancel = action('cancel', t('取消', 'Cancel'), () => {
      clear()
      result.append(status(t('已取消。', 'Canceled.')))
      trigger.focus()
    })
    save.disabled = true
    if (play) play.disabled = true
    result.replaceChildren(bar, box('row', count, cancel))
    function progress(bytes) {
      if (!allowed() || signal.aborted) return
      bar.value = bytes
      count.textContent = label + ' ' + Math.floor(100 * bytes / file.size) + '%'
    }
    try {
      const info = receipt ? await authorizeFile(receipt, file, signal) : file
      if (!allowed() || signal.aborted) return
      const blob = await collectFile(info, signal, progress, previewing)
      if (!allowed() || signal.aborted) return
      objectURL = URL.createObjectURL(blob)
      if (previewing) preview()
      else download()
    } catch (error) {
      if (signal.aborted || !allowed()) return
      clear()
      result.append(warning(downloadError(error, !receipt)))
      if (error?.code !== 'media_unsupported' && (receipt || !['download_expired', 'not_found'].includes(error?.code)))
        result.append(action('retry', t('重试', 'Retry'), () => start(previewing), 'refresh'))
    } finally {
      if (!signal.aborted) {
        pending = null
        save.disabled = false
        if (play) play.disabled = false
      }
    }
  }
  function destroy() {
    destroyed = true
    clear()
    share?.close()
    node.replaceChildren()
  }
  return { node, destroy }
}

export function orderFilePanel(order, receipt) {
  if (order.state !== 'delivered' || !['file', 'content'].includes(order.fulfillment)) return
  if (order.fulfillment === 'content' && !order.file) return
  if (!validFile(order.file) || !validProof(receipt?.proof) || receipt.id !== order.id ||
      receipt.productId !== order.productId || receipt.accessUntil !== order.accessUntil ||
      receipt.createdAt !== order.createdAt || !Number.isSafeInteger(order.accessUntil) || order.accessUntil <= now()) {
    return { node: warning(t('文件暂不可用，请刷新订单或联系商家。', 'File unavailable. Refresh the order or contact the merchant.')) }
  }
  return filePanel(order.file, receipt)
}
