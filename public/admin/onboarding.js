import { api } from './api.js'
import { div, el, form, heading, hint, label, read, submit, titleBar } from './ui.js'
import { modeNames, paymentMode } from './values.js'

export const modeDetails = new Map([
  ['direct', '用内置公共节点核对链上到账，无需配置 RPC。'],
  ['delegated', '用自建或指定的第三方 RPC 节点核对链上到账。节点只读，无需签名。'],
  ['hosted', '通过 Stapleport 服务建单和查单。满足条件时可由官方代归集，可能收取费用。'],
])

export const rpcSetup = '请在本店 Cloudflare Worker 的密钥中设置 SHOP_RPC_URL，填入独立的 BSC HTTPS JSON-RPC 地址，生效后刷新。'
export const workerCollection = '直连和委托由本店 Cloudflare Worker 建单和验款，无需 Stapleport 服务。默认手动归集。开店后可在「资金归集」选配自动归集执行器，按网络和币种设置延后条件。网络费由独立的 Gas 钱包支付。'

export function modeChoices(ctx, action) {
  action.disabled = true
  const choices = [...modeNames].map(([mode, name]) => {
    const disabled = mode === 'delegated' && ctx.data.rpcConfigured !== true
    const input = el('input', {
      type: 'radio',
      name: 'paymentMode',
      value: mode,
      required: true,
      disabled,
      'aria-label': name,
      'aria-describedby': 'details-' + mode,
      onchange: () => {
        if (input.checked && !disabled) action.disabled = false
      },
    })
    return el(
      'label',
      { class: 'mode-option' },
      input,
      el('span', { class: 'tight' },
        label(name),
        el('span', { class: 'tight', id: 'details-' + mode },
          hint(modeDetails.get(mode)),
          disabled && hint('暂不可选。' + rpcSetup),
        ),
      ),
    )
  })
  return div(
    'panel stack setup-modes',
    heading('选择收款方案'),
    el('div', { class: 'mode-options', role: 'radiogroup', 'aria-label': '收款方案' }, choices),
    hint(workerCollection + (ctx.data.shop ? '快捷版可用内置执行器，无需再部署。' : 'D1 版需独立部署执行器。')),
  )
}

export function paymentModePage(ctx) {
  const action = submit('确认方案并开店', 'arrow')
  const setup = form(
    'payment-mode',
    async (target) => {
      const mode = paymentMode(read(target, 'paymentMode'), ctx.data.rpcConfigured)
      await api('/payment-mode', { paymentMode: mode })
      await ctx.sync(undefined, '已选择' + modeNames.get(mode) + '，店铺已开通。')
    },
    modeChoices(ctx, action),
    div('setup-action', hint('请勿提交收款钱包私钥或助记词。'), action),
  )
  return el(
    'main',
    { class: 'setup-page stack' },
    titleBar('开设你的商店', '确认方案后店铺才会营业。以后可在「店铺设置」切换，新方案仅用于新订单。'),
    setup,
  )
}
