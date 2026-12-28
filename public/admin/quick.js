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
import { claimWithWallet } from './wallet-claim.js'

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
    '请在本店 Worker 的密钥中核对 TELEGRAM_BOT_TOKEN，填入 @BotFather 为本店签发的完整令牌。暂不用机器人可填 skip，再部署。',
  ],
  [
    'setup_required',
    '请核对本店 Worker 的 SHOP_TREASURY 收款地址、ShopStore 绑定和 SQLite 存储。部署后重试。',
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
  ['wallet_origin', '请从本店的 HTTPS 网址打开 /admin，再认领店铺。'],
  ['wallet_missing', '未检测到钱包。请在有钱包的浏览器中打开本店，或改用下方 Data Studio 认领码。'],
  ['wallet_network', '请在钱包中切换至 BSC 主网（链 ID 56）后重试。'],
  ['wallet_cancelled', '已取消连接或签名。你可以重试，或使用下方的 Data Studio 认领码。'],
  ['wallet_unauthorized', '钱包未授权连接。请在钱包中选择本店的收款地址并允许连接。'],
  ['wallet_disconnected', '钱包已断开，请重新连接后再试。'],
  ['wallet_unsupported', '钱包不支持此签名方式。请改用下方的 Data Studio 认领码。'],
  ['wallet_pending', '钱包中还有待处理的请求。请先确认或取消该请求。'],
  ['wallet_timeout', '等待钱包响应超时。请检查钱包中的请求，或改用 Data Studio 认领码。'],
  ['wallet_mismatch', '当前钱包与本店不匹配。请使用部署时指定的收款地址，或改用 Data Studio 认领码。'],
  ['wallet_changed', '钱包或地址已变化，本次认领已停止。请核对收款地址后重试。'],
  ['wallet_expired', '认领请求已过期。请重新点击「用收款钱包认领」。'],
  ['wallet_challenge', '未能获取完整的认领消息，尚未签名。请检查网络后重试。'],
  ['wallet_message', '认领消息与本店不符，已停止签名。请核对域名和设备时间。'],
  ['wallet_signature', '未收到有效的钱包签名。请使用个人钱包，或改用 Data Studio 认领码。'],
  ['wallet_failed', '钱包请求未完成。请检查钱包连接，或改用下方的 Data Studio 认领码。'],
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
    await ctx.sync(backup ? 'overview' : undefined)
  }

  function showBackup(key) {
    secret = privateField('管理钥匙', '', true)
    secret.input.value = key
    const next = submit(demo ? '登录只读演示' : '登录并查看开店清单', 'arrow')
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
      div(
        'safety',
        icon('shield'),
        hint(demo ? '请勿转发或截图。' : '请勿转发或截图。首次开店需在登录后选择收款方案。稍后可在「店铺设置」连接 Telegram 机器人。'),
      ),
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
    return receiveKey(target, api('/activate', { code }))
  }

  async function receiveKey(target, request) {
    let result
    try {
      result = await request
      if (typeof result.key !== 'string' || !keyPattern.test(result.key)) throw new Problem('uncertain')
    } catch (error) {
      if (!closed)
        fieldError(
          target,
          error?.code === 'uncertain'
            ? '未收到完整的认领结果。请先刷新核对状态。若原码已失效且未保存管理钥匙，请在 Data Studio 重发认领码。'
            : error?.code === 'invalid_address'
              ? message(error)
              : explain(error),
        )
      return
    }
    if (!closed && target.isConnected) {
      secret.input.value = ''
      showBackup(result.key)
    }
  }

  function showLogin(claim, wallet) {
    secret = privateField(
      claim ? '一次性认领码或管理钥匙' : '管理钥匙或认领码',
      claim ? 'claim_… 或 admin_…' : 'admin_… 或 claim_…',
    )
    const { input } = secret
    const action = submit('进入商家后台', 'arrow')
    const loginForm = form('login', submitLogin, secret.field, action)
    let walletForm
    function update() {
      const value = input.value.trim()
      const claiming = value.startsWith('claim_') || (claim && !value.startsWith('admin_'))
      action.lastChild.textContent = claiming ? '认领店铺' : '进入商家后台'
    }
    async function submitLogin(target) {
      if (closed || secret?.input !== input || walletForm?.getAttribute('aria-busy') === 'true') return
      const lock = walletForm?.querySelector('fieldset')
      if (lock) lock.disabled = true
      try {
        await authenticate(target)
        if (secret?.input === input) update()
      } finally {
        if (lock) lock.disabled = false
      }
    }
    input.addEventListener('input', update)
    update()
    let methods = [
      ...(claim ? [instructions()] : []),
      loginForm,
      fold(
        '丢失认领码或管理钥匙？',
        hint('仅限店主操作。重发会立即作废旧认领码，管理钥匙保持不变。请勿将查询结果发给他人。'),
        claim ? hint('按上方步骤打开 store，在 Query 中执行下方的重发 SQL。') : instructions(true),
        query(renew),
        hint('把返回的 claim_ 认领码粘贴到上方输入框，重新取得原管理钥匙。'),
      ),
    ]
    if (wallet) {
      const fallback = fold('改用 Data Studio 认领码或管理钥匙', ...methods)
      fallback.setAttribute('id', 'manual-claim')
      const connect = submit('用收款钱包认领', 'wallet')
      connect.setAttribute('id', 'wallet-claim')
      const status = el('small', { role: 'status', class: 'muted' })
      const current = () => !closed && secret?.input === input && walletForm.isConnected
      async function submitWallet(target) {
        if (!current() || loginForm.getAttribute('aria-busy') === 'true') return
        secret.hide()
        fallback.inert = true
        loginForm.querySelector('fieldset').disabled = true
        try {
          await receiveKey(
            target,
            claimWithWallet(current, (text) => (status.textContent = text)),
          )
        } finally {
          fallback.inert = false
          loginForm.querySelector('fieldset').disabled = false
          status.textContent = ''
        }
      }
      walletForm = form(
        'wallet-claim-form',
        submitWallet,
        hint('在 BSC 主网（链 ID 56）签署认领消息即可取得管理钥匙。不会发起交易或授权转账。'),
        connect,
        status,
        hint('仅支持个人钱包（EOA），暂不支持多签、合约钱包或交易所地址。'),
      )
      methods = [walletForm, fallback]
    }
    panel.replaceChildren(
      claim
        ? heading(
            '认领你的店铺',
            wallet ? '请使用部署时指定的收款钱包。' : '首次登录，请先获取一次性认领码。',
          )
        : heading('商家登录', '请使用认领时保存的 admin_ 管理钥匙。'),
      ...(demo ? [banner(message({ code: 'demo_only' }), 'neutral')] : []),
      ...(expired ? [banner('登录已过期，请重新验证管理钥匙。')] : []),
      ...methods,
      div('safety', icon('shield'), hint('核对本店域名。请勿输入 Bot Token、钱包私钥或助记词。')),
    )
  }

  async function load() {
    panel.replaceChildren(skeleton())
    try {
      const { stage, wallet } = await api('/activation')
      if (closed) return
      if (stage === 'manual') {
        close()
        return ctx.manual()
      }
      if (stage !== 'claim' && stage !== 'active') throw new Problem('unavailable')
      showLogin(stage === 'claim', stage === 'claim' && wallet === true && !demo)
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
