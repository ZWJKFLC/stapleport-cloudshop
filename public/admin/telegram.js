import { api } from './api.js'
import { alertPanel } from './alerts.js'
import { adminKey, marketName, message, modeNames, Problem } from './values.js'
import {
  act,
  badge,
  banner,
  code,
  control,
  div,
  el,
  errorPage,
  facts,
  field,
  fold,
  form,
  heading,
  hint,
  icon,
  keyField,
  label,
  link,
  panel,
  row,
  skeleton,
  stack,
  storefront,
  submit,
  summary,
  titleBar,
} from './ui.js'

const stages = new Map([
  ['missing', '未配置'],
  ['idle', '待连接'],
  ['pending', '等待 START'],
  ['confirm', '待确认'],
  ['bound', '已绑定'],
  ['mismatch', '配置已变更'],
])
const validBot = (name) => typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(name)

export function telegramStatus(data) {
  const { stage, configured, botUsername, ownerId, candidateId, expiresAt } = data ?? {}
  const pairing = stage === 'pending' || stage === 'confirm'
  if (
    !stages.has(stage) ||
    typeof configured !== 'boolean' ||
    (!configured && stage !== 'missing' && stage !== 'mismatch') ||
    (botUsername != null && !validBot(botUsername)) ||
    [ownerId, candidateId].some(
      (id) => id != null && (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id)),
    ) ||
    (pairing && (!Number.isSafeInteger(expiresAt) || expiresAt < 1 || expiresAt > 9999999999))
  )
    throw new Problem('unavailable')
  return {
    stage,
    botUsername,
    ownerId: stage === 'bound' ? ownerId : undefined,
    candidateId: stage === 'confirm' ? candidateId : undefined,
    deadline: pairing ? expiresAt * 1000 : null,
  }
}

export function telegramDestination(state, pairUrl, now = Date.now()) {
  if (!validBot(state.botUsername)) return null
  const bot = 'https://t.me/' + state.botUsername
  if (state.stage === 'bound') return bot + '?start=openstore'
  if (state.stage !== 'pending' || !(state.deadline > now) || typeof pairUrl !== 'string') return null
  const match = /^https:\/\/t\.me\/([a-zA-Z0-9_]+)\?start=bind_[a-f0-9]{32}$/.exec(pairUrl)
  return match?.[1] === state.botUsername ? pairUrl : null
}

function setupGuide() {
  return panel(
    heading(row(icon('shield'), '在自己的 Cloudflare 上配置')),
    div(
      'records',
      div(
        'record tight',
        label('1 · 创建本店专用机器人'),
        hint('私聊 @BotFather，发送 /newbot，按提示创建机器人。无需使用 Stapleport 的机器人。'),
        row(storefront('打开 @BotFather', 'https://t.me/BotFather', 'text-link')),
      ),
      div(
        'record tight',
        label('2 · 在本店 Worker 添加密钥'),
        hint('进入 Cloudflare 的 Workers & Pages，选择本店 Worker，在设置的「变量和密钥」中添加 Secret。'),
        code('TELEGRAM_BOT_TOKEN'),
        hint('名称填上面这行，值填 BotFather 给你的 Bot Token。保存并部署后，回这里刷新状态。'),
      ),
    ),
    banner('Bot Token 只放在你自己的 Worker Secret 中。不要在店铺网页填写，也不要发给 Stapleport。'),
  )
}

function shortcuts() {
  return panel(
    heading('店主私聊命令'),
    facts(
      summary(code('/openstore'), '快捷开店'),
      summary(code('/stock'), '查看库存'),
      summary(code('/orders'), '查看订单'),
      summary(code('/tickets'), '查看工单'),
    ),
    hint('只在自己的机器人私聊中使用。请勿发送管理钥匙、部署密钥、钱包私钥或卡密。'),
  )
}

function startSelling(shop) {
  return panel(
    heading(row(icon('shop'), '上架第一款商品')),
    div(
      'tight',
      label(shop.name),
      hint((shop.markets?.map(marketName).join('、') || 'BSC · USDT') + ' · ' + modeNames.get(shop.paymentMode ?? 'hosted')),
      code(shop.treasury),
      row(link('核对收款与定时任务', '#settings/checks', 'right', 'text-link')),
    ),
    hint('店铺已创建。可以直接导入自有库存，也可以从供应商目录选品。'),
    row(
      link('添加自有商品', '#products/new', 'plus'),
      link('对接供应商', '#suppliers', 'supplier'),
      link('迁入原店卡密', '#products/migration', 'upload'),
    ),
    link('查看开店清单', '#overview', 'right', 'text-link'),
  )
}

function connectForm(update, retry) {
  return form(
    'telegram-connect',
    () => update('connect', {}),
    hint('连接会将本店 Worker 设为该机器人的 Webhook，用于接收 Telegram 消息。'),
    retry && hint('重新连接后，原配对链接和配对码会失效。'),
    row(submit(retry ? '重新连接' : '连接我的机器人', 'link', retry ? '' : 'primary')),
  )
}

function disconnectForm(update, pairing) {
  const action = pairing ? '撤销配对' : '断开连接'
  return fold(
    action,
    hint('请重新输入本店管理钥匙。此操作会撤销本地授权、停止私聊提醒，并尝试移除 Telegram 的 Webhook。'),
    form(
      'telegram-disconnect',
      (target) => {
        const input = control(target, 'key')
        const value = input.value.trim()
        input.value = ''
        return update('disconnect', { key: adminKey(value) })
      },
      keyField(),
      row(submit('确认' + action, 'lock', 'danger')),
    ),
  )
}

function confirmForm(update, expire, candidateId) {
  return form(
    'telegram-confirm',
    (target) => {
      if (expire()) return
      if (!candidateId) return update()
      const input = control(target, 'code')
      const value = input.value
      input.value = ''
      if (!/^\d{6}$/.test(value)) throw new Problem('telegram_code')
      return update('confirm', { code: value, candidateId })
    },
    field(candidateId ? '私聊收到的 6 位配对码' : '6 位配对码（可先填写）', 'code', {
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      pattern: candidateId ? '[0-9]{6}' : null,
      required: !!candidateId,
      placeholder: '6 位数字',
    }),
    row(candidateId ? submit('确认绑定', 'checkRing') : submit('刷新状态', 'refresh')),
  )
}

function resultNotice(action, telegram) {
  if (action === 'confirm')
    return telegram.menuReady
      ? banner('已绑定。私聊中的配对码已换成店铺菜单，可以直接选货源或管理店铺。', 'good')
      : banner('已绑定。请打开自己的机器人，发送 /openstore 获取菜单。', 'neutral')
  if (action === 'disconnect')
    return telegram.webhookRemoved === false
      ? banner(
          '本店已断开。Telegram 回调可能仍在，请自行用 Telegram Bot API 的 deleteWebhook 移除原机器人的回调。',
        )
      : banner('本店已断开机器人连接。', 'good')
  return null
}

export function telegramPage(main, back, newShop) {
  const output = div('stack', skeleton())
  const skip = newShop && link('跳过，先选货源', '#products', 'box')
  main.replaceChildren(
    stack(
      titleBar(
        'Telegram 机器人',
        '仅限店主管理自己的商店。可随时跳过，继续使用网页后台。',
        skip ? row(back, skip) : back,
      ),
      output,
    ),
  )
  let closed = false
  let timer
  let pair
  let active
  let returning = false

  function checkReturn() {
    if (!returning || document.visibilityState !== 'visible') return
    returning = false
    if (closed || active?.stage !== 'pending' || active.deadline <= Date.now()) return
    output.querySelector('#telegram-confirm')?.requestSubmit()
  }

  function clear() {
    clearTimeout(timer)
    returning = false
    active = undefined
    pair?.removeAttribute('href')
    pair = undefined
    output.querySelectorAll('input').forEach((input) => (input.value = ''))
    output.replaceChildren()
  }

  async function update(action, body) {
    if (closed) return
    let result
    try {
      result = await api(action ? '/telegram/' + action : '/telegram', body)
    } catch (error) {
      if (closed) return
      if (error.code === 'telegram_expired') return show({ stage: 'pending', deadline: 0 })
      if (error.code === 'telegram_mismatch') return show({ stage: 'mismatch' })
      throw error
    }
    if (closed) return
    const state = telegramStatus(result.telegram)
    if (action) state.candidateId = undefined
    const samePair =
      !action &&
      active?.deadline &&
      state.deadline === active.deadline &&
      state.botUsername === active.botUsername &&
      (!active.candidateId || active.candidateId === state.candidateId)
    const previousCode = samePair && output.querySelector('[name=code]')?.value
    const pairUrl =
      action === 'connect' ? result.telegram.pairUrl : samePair ? pair?.getAttribute('href') : null
    show(state, telegramDestination(state, pairUrl), resultNotice(action, result.telegram), result.telegram.alerts)
    const input = output.querySelector('[name=code]')
    if (input && /^\d{6}$/.test(previousCode)) input.value = previousCode
  }

  function show(state, destination, notice, alerts) {
    clear()
    const { stage, botUsername, ownerId, candidateId, deadline } = state
    active = state
    const expired = deadline != null && deadline <= Date.now()
    const bound = stage === 'bound'
    const status = badge(expired ? '配对已过期' : stages.get(stage), bound ? 'mint' : 'amber')
    const current = panel(
      heading(row(icon('send'), '连接状态'), el('span', { role: 'status' }, status)),
      notice,
      botUsername && row(hint('专用机器人'), code('@' + botUsername)),
    )
    if (stage === 'missing') {
      current.append(hint('尚未检测到 TELEGRAM_BOT_TOKEN。配置并部署后，点击刷新状态。'))
    } else if (stage === 'idle') {
      current.append(hint('已检测到 Worker 密钥。请确认这是本店专用的机器人。'), connectForm(update, false))
    } else if (stage === 'mismatch') {
      current.append(banner(message(new Problem('telegram_mismatch'))))
    } else if (bound) {
      if (ownerId) current.append(row(hint('店主账号 ID'), code(ownerId)))
      if (destination)
        current.append(
          hint('在私聊点击 START 或发送 /openstore，随时打开店铺菜单。'),
          row(storefront('打开我的机器人', destination, 'button primary')),
        )
    } else if (expired) {
      current.append(hint('请先刷新状态核对最新配对。若已过期，请重新连接。'), connectForm(update, true))
    } else {
      const expire = () => {
        if (closed || state !== active) return true
        if (Date.now() < deadline) return false
        show(state)
        return true
      }
      const schedule = () => {
        timer = setTimeout(
          () => {
            if (!expire()) schedule()
          },
          Math.min(deadline - Date.now(), 2147483647),
        )
      }
      schedule()
      if (destination) {
        pair = storefront('去私聊配对', destination, 'button primary')
        pair.addEventListener('click', (event) => {
          if (expire()) event.preventDefault()
          else returning = true
        })
        current.append(hint('请用店主账号打开私聊并点击 START。链接仅此处展示，请勿转发。'), row(pair))
      } else if (stage === 'pending') {
        current.append(hint('如果还没打开私聊，请重新连接以生成新链接。'), connectForm(update, true))
      }
      if (candidateId)
        current.append(
          row(label('待绑定账号 ID'), code(candidateId)),
          banner('核对机器人私聊显示的账号 ID 与这里一致后，再确认绑定。', 'neutral'),
        )
      else current.append(hint('返回此页点「刷新状态」，核对机器人私聊显示的账号 ID 与这里一致。'))
      current.append(
        hint(
          '仅填写你本人收到的配对码。有效至本机时间 ' + new Date(deadline).toLocaleTimeString('zh-CN') + '。',
        ),
        confirmForm(update, expire, candidateId),
      )
      if (destination || stage === 'confirm')
        current.append(fold('重新获取配对链接', connectForm(update, true)))
    }
    if (deadline == null || expired || candidateId)
      current.append(row(act('刷新状态', 'refresh', () => update(), 'compact')))
    if (bound || stage === 'mismatch' || deadline != null)
      current.append(disconnectForm(update, deadline != null))
    if (skip) skip.lastChild.textContent = bound ? '去选货源' : '跳过，先选货源'
    const guide = bound ? shortcuts() : !newShop || stage === 'missing' ? setupGuide() : null
    const setup = newShop && startSelling(newShop)
    output.replaceChildren(
      bound
        ? div('duo align-top', stack(current, guide), stack(setup, alertPanel(alerts)))
        : div('duo align-top', current, setup ? stack(setup, guide) : guide),
    )
  }

  function load() {
    output.replaceChildren(skeleton())
    update().catch((error) => {
      if (!closed) output.replaceChildren(errorPage(error, load))
    })
  }

  document.addEventListener('visibilitychange', checkReturn)
  load()
  return () => {
    document.removeEventListener('visibilitychange', checkReturn)
    closed = true
    clear()
  }
}
