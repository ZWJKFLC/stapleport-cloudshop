import { catalogRoute, h, t } from './ui.js'

const key = 'cloudshop:referral:v1'
const lifetime = 24 * 60 * 60 * 1000
let disabled = false

function clear() {
  disabled = true
  try {
    sessionStorage.removeItem(key)
    return sessionStorage.getItem(key) === null
  } catch {
    return false
  }
}

function current() {
  if (disabled) return
  try {
    const raw = sessionStorage.getItem(key)
    if (raw === null) return
    const match = /^(r_[a-f0-9]{32}):(\d{1,16})$/.exec(raw)
    const remaining = Number(match?.[2]) - Date.now()
    if (match && remaining > 0 && remaining <= lifetime) return { id: match[1], remaining }
  } catch {}
  clear()
}

export function referralId() {
  return current()?.id
}

function capture() {
  if (!catalogRoute(location.pathname)?.canonical) return false
  const match = /^#ref=(r_[a-f0-9]{32})$/.exec(location.hash)
  if (!match) return false
  try {
    history.replaceState(history.state, '', new URL('', location))
    const value = match[1] + ':' + (Date.now() + lifetime)
    sessionStorage.setItem(key, value)
    if (sessionStorage.getItem(key) !== value) throw new Error()
    disabled = false
  } catch {
    clear()
  }
  return true
}

export function captureReferral() {
  let footer, notice, timer
  function render() {
    clearTimeout(timer)
    notice?.remove()
    notice = null
    const source = current()
    if (!footer || !source) return
    const button = h('button', {
      type: 'button',
      class: 'copy',
      'data-testid': 'referral-clear',
      click: () => {
        if (clear()) render()
        else notice.replaceChildren(t(
          '本页已停用推广来源。浏览器无法清除记录，请关闭此标签页。',
          'Referrals are off on this page. Close this tab to clear the session record.',
        ))
      },
    }, t('清除来源', 'Clear referral'))
    notice = h(
      'div',
      { class: 'row footer-line', 'data-testid': 'referral-notice', 'data-nosnippet': true },
      h('span', {}, t(
        '下单时会附上推广来源，仅本次会话有效，最长 24 小时。',
        'Orders include a referral source for this session, up to 24 hours.',
      )),
      button,
    )
    footer.append(notice)
    timer = setTimeout(render, source.remaining)
  }
  capture()
  window.addEventListener('hashchange', () => {
    if (capture()) render()
  })
  window.addEventListener('pagehide', () => clearTimeout(timer), { once: true })
  return (target) => {
    footer = target
    render()
  }
}
