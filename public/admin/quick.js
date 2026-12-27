import { api } from './api.js'
import { loginShell } from './shop.js'
import {
  banner,
  button,
  code,
  copy,
  div,
  el,
  fieldError,
  fold,
  form,
  hint,
  icon,
  label,
  row,
  secretAttrs,
  skeleton,
  storefront,
  submit,
} from './ui.js'
import { keyPattern, message, Problem } from './values.js'

const claimPattern = /^claim_[0-9a-f]{64}$/
const lookup = 'SELECT activation_code FROM shop_activation WHERE id=1;'
const renew =
  "UPDATE shop_activation SET activation_code='claim_'||lower(hex(randomblob(32))) WHERE id=1 RETURNING activation_code;"
const guidance = new Map([
  [
    'invalid_address',
    '请在本店 Worker 中将 SHOP_TREASURY 设为你控制的非零 EVM 公开地址。核对能接收 BSC 上的 USDT 后重新部署。',
  ],
  [
    'telegram_token',
    '请在本店 Worker 的密钥中核对 TELEGRAM_BOT_TOKEN，填入 @BotFather 为本店签发的完整令牌并重新部署。',
  ],
  [
    'setup_required',
    '请检查本店 Worker 的 ShopStore 绑定和 SQLite 存储，并核对 TELEGRAM_BOT_TOKEN 与 SHOP_TREASURY。部署后重试。',
  ],
  [
    'key_mismatch',
    '店铺密钥与 SQLite 记录不符。请核对原来的 ShopStore 绑定，恢复原部署配置。不要更换密钥或清空数据。',
  ],
  [
    'invalid_activation',
    '认领码有误或已失效。请核对本店 Data Studio 中的最新认领码，或用已备份的管理钥匙登录。',
  ],
  [
    'activation_unavailable',
    '目前无法认领。请刷新核对店铺状态。已认领的店铺可用管理钥匙登录，丢失钥匙可在 Data Studio 重发认领码。',
  ],
  ['invalid_key', '管理钥匙不匹配，请用认领这家店时保存的 admin_ 钥匙。'],
])

function explain(error) {
  return guidance.get(error?.code) ?? message(error)
}

function query(sql) {
  return div(
    'quick-query',
    el('code', { class: 'mono' }, sql),
    div(
      'row end',
      button(sql === renew ? '复制重发 SQL' : '复制 SQL', 'copy', () => copy(sql), 'compact'),
    ),
  )
}

function instructions(reissue = false) {
  return div(
    'quick-guide',
    div(
      'spread',
      label('本店的 SQLite 数据库'),
      storefront(
        '打开 Cloudflare',
        'https://dash.cloudflare.com/?to=/:account/workers/durable-objects',
        'text-link',
      ),
    ),
    el(
      'ol',
      { class: 'quick-steps' },
      el(
        'li',
        {},
        '在自己的 Cloudflare 进入 Durable Objects，选择本店 Worker 对应的 ',
        code('ShopStore'),
        '。',
      ),
      el('li', {}, '在 Data Studio 按名称（Name）搜索 ', code('store'), '，选「使用此名称」，点「探索」。'),
      reissue
        ? el('li', {}, '打开 Query，执行下方的重发 SQL。')
        : el(
            'li',
            {},
            '点击 ',
            code('shop_activation'),
            ' 表，复制 ',
            code('activation_code'),
            ' 的完整值。',
          ),
    ),
    !reissue && fold('也可以在 Query 中执行 SQL', query(lookup)),
  )
}

function privateField(title, placeholder, readonly = false) {
  const input = el('input', {
    ...secretAttrs,
    class: 'mono',
    id: 'quick-key',
    name: 'key',
    maxlength: 128,
    required: !readonly,
    readonly,
    placeholder,
  })
  const toggle = button('显示', null, () => setVisible(input.type === 'password'), 'compact quiet')
  toggle.setAttribute('aria-controls', 'quick-key')
  if (readonly) input.addEventListener('focus', () => input.select())
  function setVisible(visible) {
    input.type = visible ? 'text' : 'password'
    toggle.textContent = visible ? '隐藏' : '显示'
    toggle.setAttribute('aria-pressed', String(visible))
  }
  setVisible(false)
  const field = div('field', el('label', { for: 'quick-key' }, title), div('quick-secret', input, toggle))
  return { field, input, hide: () => setVisible(false) }
}

function heading(title, sub, symbol = 'key') {
  return row(div('emblem', icon(symbol)), div('tight', el('h1', { tabindex: -1 }, title), hint(sub)))
}

export function quickLogin(app, ctx, expired) {
  const panel = div('login-panel quick-panel')
  app.replaceChildren(loginShell(panel))
  const demo = ctx.demo === true
  let secret
  let closed = false

  function conceal() {
    if (document.visibilityState === 'hidden') secret?.hide()
  }

  function close() {
    closed = true
    document.removeEventListener('visibilitychange', conceal)
    if (secret) secret.input.value = ''
    secret = undefined
    panel.replaceChildren()
  }

  async function login(target, backup) {
    secret.hide()
    const key = secret.input.value.trim()
    if (!backup) secret.input.value = ''
    if (!keyPattern.test(key)) return fieldError(target, guidance.get('invalid_key'))
    try {
      await api('/login', { key })
    } catch (error) {
      if (!closed) fieldError(target, explain(error))
      return
    }
    if (closed) return
    secret.input.value = ''
    await ctx.sync(backup ? (demo ? 'overview' : 'telegram') : undefined)
  }

  function showBackup(key) {
    secret = privateField('管理钥匙', '', true)
    secret.input.value = key
    const next = submit(demo ? '登录只读演示' : '登录并设置 Telegram', 'arrow')
    next.disabled = true
    const saved = el('input', { type: 'checkbox', name: 'backedUp', required: true })
    saved.addEventListener('change', () => (next.disabled = !saved.checked))
    const backup = form(
      'activation-backup',
      (target) => {
        if (saved.checked) return login(target, true)
        fieldError(target, '请先备份管理钥匙并确认。')
      },
      secret.field,
      button('复制管理钥匙', 'copy', () => copy(secret.input.value)),
      hint(
        demo
          ? '请将演示店的管理钥匙保存到密码管理器，之后登录演示后台仍需使用。'
          : '请保存到密码管理器。今后登录和更改收款地址都需要这把钥匙。离开后本页不会再显示它。',
      ),
      el('label', { class: 'choice' }, saved, '我已备份管理钥匙'),
      next,
    )
    panel.replaceChildren(
      heading('保存管理钥匙', '认领成功，一次性认领码已失效。', 'checkRing'),
      backup,
      div('safety', icon('shield'), hint(demo ? '请勿转发或截图。' : '请勿转发或截图。机器人设置可以跳过。')),
    )
    panel.querySelector('h1').focus()
  }

  async function authenticate(target) {
    const code = secret.input.value.trim()
    if (code.startsWith('admin_')) return login(target, false)
    secret.hide()
    secret.input.value = ''
    if (!claimPattern.test(code))
      return fieldError(
        target,
        '请输入 claim_ 开头的一次性认领码或 admin_ 开头的管理钥匙，后面应有 64 位小写十六进制字符。',
      )
    let result
    try {
      result = await api('/activate', { code })
      if (typeof result.key !== 'string' || !keyPattern.test(result.key)) throw new Problem('uncertain')
    } catch (error) {
      if (!closed)
        fieldError(
          target,
          error.code === 'uncertain'
            ? '未收到完整的认领结果。请先刷新核对状态。若原码已失效且未保存管理钥匙，请在 Data Studio 重发认领码。'
            : explain(error),
        )
      return
    }
    if (!closed) showBackup(result.key)
  }

  function showLogin(claim) {
    secret = privateField(
      claim ? '一次性认领码或管理钥匙' : '管理钥匙或认领码',
      claim ? 'claim_… 或 admin_…' : 'admin_… 或 claim_…',
    )
    const { input } = secret
    const action = submit('进入商家后台', 'arrow')
    function update() {
      const value = input.value.trim()
      const claiming = value.startsWith('claim_') || (claim && !value.startsWith('admin_'))
      action.lastChild.textContent = claiming ? '认领店铺' : '进入商家后台'
    }
    async function submitLogin(target) {
      await authenticate(target)
      if (secret?.input === input) update()
    }
    input.addEventListener('input', update)
    update()
    panel.replaceChildren(
      claim
        ? heading('认领你的店铺', '首次登录，请先获取一次性认领码。')
        : heading('商家登录', '请使用认领时保存的 admin_ 管理钥匙。'),
      ...(demo ? [banner(message({ code: 'demo_only' }), 'neutral')] : []),
      ...(expired ? [banner('登录已过期，请重新验证管理钥匙。')] : []),
      ...(claim ? [instructions()] : []),
      form('login', submitLogin, secret.field, action),
      fold(
        '丢失认领码或管理钥匙？',
        hint('仅限店主操作。重发会立即作废旧认领码，管理钥匙保持不变。请勿将查询结果发给他人。'),
        claim ? hint('按上方步骤打开 store，在 Query 中执行下方的重发 SQL。') : instructions(true),
        query(renew),
        hint('把返回的 claim_ 认领码粘贴到上方输入框，重新取得原管理钥匙。'),
      ),
      div('safety', icon('shield'), hint('核对本店域名。请勿输入 Bot Token、钱包私钥或助记词。')),
    )
  }

  async function load() {
    panel.replaceChildren(skeleton())
    try {
      const { stage } = await api('/activation')
      if (closed) return
      if (stage === 'manual') {
        close()
        return ctx.manual()
      }
      if (stage !== 'claim' && stage !== 'active') throw new Problem('unavailable')
      showLogin(stage === 'claim')
    } catch (error) {
      if (!closed)
        panel.replaceChildren(
          heading('检查店铺配置', '请在自己的 Cloudflare 账号中核对。', 'settings'),
          banner(explain(error), 'bad'),
          button('重试', 'refresh', load, 'primary'),
        )
    }
  }

  document.addEventListener('visibilitychange', conceal)
  load()
  return close
}
