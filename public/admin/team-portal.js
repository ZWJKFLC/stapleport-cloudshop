import { message, timestamp } from './values.js'
import { roles, teamApi } from './team-api.js'
import { stockPage, supportPage } from './team-work.js'
import {
  act, badge, banner, brand, button, control, div, el, field, fieldError, form, hint, icon,
  label, link, panel, read, row, secretAttrs, skeleton, stack, submit, toast,
} from './ui.js'

const app = document.querySelector('#app')
const feedback = el('div', { id: 'feedback', role: 'status', 'aria-live': 'polite' })
app.after(feedback)
const channel = typeof BroadcastChannel === 'function' && new BroadcastChannel('cloudshop-team')
let current
let timer
let version = 0
let activeHash = ''
const expired = '员工登录已失效，请重新登录。'

function clear() {
  version++
  current = null
  clearTimeout(timer)
  document.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close('cancel'))
  app.replaceChildren()
  feedback.replaceChildren()
}

function home() {
  const logo = brand()
  logo.href = '/'
  return logo
}

function login(notice, demo = false) {
  clear()
  history.replaceState(null, '', location.pathname)
  document.title = '员工登录 · CloudShop'
  const editor = demo ? banner('演示店不开放员工登录。', 'neutral') : form(
    'team-login',
    async (target) => {
      const key = read(target, 'key')
      control(target, 'key').value = ''
      let session
      try {
        session = await teamApi.login(key)
      } catch (error) {
        if (!target.isConnected) return
        if (error.code === 'demo_only') return login(null, true)
        if (error.code === 'invalid_staff_key' || error.code === 'unauthorized')
          return fieldError(target, '员工钥匙有误或已撤销，请向店主核对。')
        throw error
      }
      if (!target.isConnected) return
      if (channel) channel.postMessage('login')
      await render(session)
    },
    notice && banner(notice),
    field('员工钥匙', 'key', { ...secretAttrs, maxlength: 70, placeholder: 'staff_…', class: 'mono' }),
    submit('进入工作台', 'arrow'),
  )
  app.replaceChildren(div(
    'entry',
    div('entry-head', home(), link('打开店铺', '/', 'shop', 'button quiet')),
    el(
      'main',
      { class: 'panel login-panel team-login' },
      div('emblem', icon('shield')),
      stack(el('h1', {}, '员工登录'), hint('使用店主分配给你的员工钥匙。')),
      editor,
      !demo && div('safety', icon('lock'), hint('登录有效期为 2 小时。再次登录会让之前的登录失效。')),
    ),
  ))
}

function expire(error) {
  if (error.code === 'demo_only') login(null, true)
  else if (error.status === 401 || error.code === 'forbidden') login(expired)
  else return false
  return true
}

async function logout(target) {
  try {
    await teamApi.logout()
  } catch (error) {
    if (!target.isConnected || expire(error)) return
    throw error
  }
  if (target.isConnected) {
    if (channel) channel.postMessage('logout')
    login()
  }
}

function toolbar({ member }) {
  const role = roles.get(member.role)
  return el(
    'header',
    { class: 'topbar' },
    div(
      'top-inner',
      home(),
      div(
        'top-tools',
        div('team-account', icon(role.icon), label(member.name), badge(role.name)),
        act('刷新', 'refresh', () => render(), 'quiet compact'),
        act('退出', 'logout', logout, 'compact'),
      ),
    ),
  )
}

async function render(session, notice) {
  const authenticated = !!current
  const ticket = ++version
  const fresh = () => ticket === version
  const main = el('main', { class: 'preload' }, skeleton())
  activeHash = location.hash
  app.replaceChildren(main)
  feedback.replaceChildren()
  window.scrollTo(0, 0)
  if (app.dataset.demo === '1') return login(null, true)
  try {
    const result = session || await teamApi.session()
    if (!fresh()) return
    current = result
    const { member, expiresAt } = result
    const remaining = expiresAt - Date.now()
    if (remaining <= 0) return login(expired)
    clearTimeout(timer)
    timer = setTimeout(() => login(expired), remaining)
    const support = member.role === 'support'
    document.title = (support ? '售后工单' : '商品库存') + ' · CloudShop'
    const footer = el(
      'footer', {},
      hint(roles.get(member.role).name + ' · ' + member.name),
      hint('登录有效至 ' + timestamp(expiresAt)),
    )
    app.replaceChildren(toolbar(result), div('content team-content', main, footer))
    if (notice) toast(notice)
    const ctx = {
      expire: (error) => !fresh() || expire(error),
      refresh: (success) => fresh() && render(undefined, success),
    }
    const view = support ? await supportPage(ctx, activeHash) : await stockPage()
    if (fresh()) main.replaceChildren(view)
  } catch (error) {
    if (!fresh()) return
    if (!authenticated && !current && error.status === 401) return login()
    if (expire(error)) return
    main.replaceChildren(panel(
      banner(message(error), 'bad'),
      row(button('重试', 'refresh', () => render()), current && activeHash && link('返回工作台', '#tickets', 'back')),
    ))
  }
}

if (channel) channel.onmessage = () => login('员工账号已在其他页面切换或退出。')
window.addEventListener('hashchange', () => {
  if (!current || activeHash === location.hash) return
  if (app.querySelector('[aria-busy=true]')) {
    history.replaceState(null, '', location.pathname + activeHash)
    return toast('请等待当前操作完成。', 'warn')
  }
  render()
})
window.addEventListener('pagehide', clear)
window.addEventListener('pageshow', (event) => {
  if (event.persisted) render()
})
document.addEventListener('visibilitychange', () => {
  if (current && Date.now() >= current.expiresAt) login(expired)
})
render()
