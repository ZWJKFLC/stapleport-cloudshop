import { h, t, box, icon, link, note } from './ui.js'
import { storefront } from './catalog.js'

const deploy = 'https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop'
const markets = [
  { network: 'BSC', symbol: 'USDT' },
  { network: 'Base', symbol: 'USDC' },
]

function marketChoices(select) {
  return h(
    'fieldset',
    { class: 'sample-markets' },
    h('legend', {}, t('选择示例网络和币种', 'Choose a network and token')),
    markets.map((market) =>
      h(
        'label',
        { translate: 'no' },
        h('input', {
          type: 'radio', name: 'sample-market', value: market.network, checked: market === markets[0],
          autocomplete: 'off', change: () => select(market),
        }),
        market.network + ' ' + market.symbol,
      ),
    ),
  )
}

function walkthrough() {
  const steps = [
    [
      t('选择商品', 'Choose'),
      t('独立创作者手册 · 兑换码', 'Independent creator handbook · access code'),
      t('切换币种时标价不变，不换汇或跨链。演示不会下单、连接钱包或扣款。', 'Switching tokens keeps the same amount. No swaps, transfers, orders or wallet connections.'),
      t('预览收款流程', 'Preview payment'),
    ],
    [
      t('确认收款', 'Verify'),
      t('每笔订单有独立收款地址', 'A separate address for each order'),
      t('下单后不能换链或换币。只有指定代币在截止前按准确金额到达本单地址，并经链上最终确认，店铺才会发货。', 'The invoice locks the network and token. The store only delivers after the exact amount reaches the order address on time and the payment is final on-chain.'),
      t('查看示例交付', 'Preview delivery'),
    ],
    [
      t('自动发卡', 'Deliver'),
      t('买家在原店的订单页取货', 'Retrieve the code on the original order page'),
      t('自有库存按订单保留一份，核收后发码。买家可导出加密订单凭证。下方示例码无法兑换。', 'The store reserves one code and releases it after payment verification. Buyers can export an encrypted receipt. This sample code cannot be redeemed.'),
      t('重新体验', 'Start over'),
    ],
  ]
  const progress = h('ol', { class: 'sample-progress' })
  const content = h('div', { class: 'sample-step', 'aria-live': 'polite', 'aria-atomic': 'true' })
  const total = h('strong', { translate: 'no' })
  const detail = box('sample-detail', h('span', {}, t('示例应付金额', 'Example total')), total)
  let index = 0
  const advance = h('button', { type: 'button', class: 'btn primary', click() {
    index = (index + 1) % steps.length
    render()
    if (index === 0) content.querySelector('input').focus()
  } })
  function select({ network, symbol }) {
    total.textContent = '0.10 ' + symbol + ' · ' + network
  }
  function render() {
    const [, title, body, action] = steps[index]
    progress.replaceChildren(...steps.map(([name], i) =>
      h('li', { 'aria-current': i === index && 'step' }, h('span', {}, String(i + 1)), name)))
    content.replaceChildren(h('h2', {}, title), note(body))
    if (index === 0) {
      select(markets[0])
      content.append(marketChoices(select))
    }
    content.append(detail)
    if (index === 1) content.append(box('sample-caution', icon('alert'),
      t('演示不生成收款地址，请勿转账。', 'No payment address is issued here. Do not send funds.')))
    if (index === 2) content.append(box('sample-code', icon('ticket'), h('code', { translate: 'no' }, 'DEMO-ONLY-0001')))
    advance.replaceChildren(action, icon(index === 2 ? 'refresh' : 'arrow'))
  }
  render()
  return box('sample-order', progress, content, advance, ownerChecks())
}

function ownerChecks() {
  return box(
    'sample-checks',
    h('h3', {}, t('店主如何核价？', 'What should a seller check?')),
    note(t(
      '供货订单核收后才采购，货款从店主在供货商处的预存余额扣除。买家付款不会自动充值。订单款可以稍后再归集到店主钱包。',
      'After verification, supplier purchases use a separate prepaid balance. Buyer payments never top it up. Sellers can sweep funds to their wallet later.',
    )),
    note(t(
      '0.10 的订单未必达到自动归集门槛。官方托管店可在店铺设置中试算，试算不授权扣费。新的限额扣费授权仅在本地分叉测试，尚未上主网。',
      'A 0.10 order may fall below the automatic sweep threshold. Hosted stores can check estimates in settings without authorizing charges. The new capped fee authorization is only available on local forks for testing. It is unavailable on mainnet.',
    )),
    link(t('https://shop.stapleport.com/guide/cloudflare/#networks', 'https://shop.stapleport.com/guide/cloudflare/en/#networks'),
      'back', t('查看收款网络与归集指南', 'Network and sweep guide'), icon('external')),
  )
}

export function sample(shop) {
  return box(
    'storefront',
    storefront({
      ...shop,
      markets,
      headline: t('只读演示 · 商家已暂停接单', 'Read-only preview · sales are paused'),
    }),
    box(
      'sample-grid',
      walkthrough(),
      box(
        'sample-owner',
        h('h2', {}, t('开一家自己的店', 'Open your own store')),
        note(t(
          '用自己的 Cloudflare 账号和 BSC 收款地址开店。新店默认收 BSC USDT，核对钱包后可增选 Base USDC。',
          'Use your Cloudflare account and BSC payout address. New stores start with BSC USDT. Verify your wallet on Base before enabling Base USDC.',
        )),
        link(deploy + '/tree/web', 'btn', t('只填收款地址开店', 'Start with a payout address'), icon('external')),
        link(deploy, 'back', t('同时接入 Telegram', 'Set up with Telegram'), icon('external')),
        note(t(
          '可稍后添加自己的机器人。要自建只读演示店，选 Telegram 入口，两栏都填 demo。',
          'You can add a bot later. For a read-only demo of your own, use the Telegram form and enter demo in both fields.',
        )),
        note(t('仅本店店主可登录，请勿输入其他店铺的管理钥匙。', 'Only the owner can sign in. Never enter credentials for another store.')),
        link('/admin', 'back', t('店主管理', 'Owner login'), icon('arrow')),
      ),
    ),
  )
}
