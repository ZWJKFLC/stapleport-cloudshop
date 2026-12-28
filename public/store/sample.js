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

function guide(section, label) {
  const url = 'https://shop.stapleport.com/guide/cloudflare/' + t('', 'en/') + '#' + section
  return link(url, 'back', label, icon('external'))
}

function ownerChecks() {
  return box(
    'sample-checks',
    h('h3', {}, t('货款什么时候进钱包？', 'When do funds reach my wallet?')),
    note(t(
      '验款后即可交付，货款归集后才转入收款钱包。供货订单另扣店主的预存余额，买家付款不会自动充值。',
      'You can deliver after verification. A sweep moves the funds to your wallet. Supplier purchases use a separate prepaid balance that buyer payments never top up.',
    )),
    note(t(
      '0.10 的订单未必达到自动归集门槛。官方托管可在设置中试算，试算不授权扣费。正式环境尚未启用限额自动扣费。',
      'A 0.10 order may fall below the automatic sweep threshold. Hosted fee estimates in Settings do not authorize charges. Capped automatic debits are disabled in production.',
    )),
    h('h3', {}, t('直连和委托如何自动归集？', 'How can I automate Direct and Delegated sweeps?')),
    note(t(
      '两种方式都默认手动归集。要自动归集，先部署店铺，再用本店后台的另一个部署按钮，在同一 Cloudflare 账号创建私有签名 Worker。',
      'Both modes default to manual sweeps. For automation, deploy your store first. Then use the separate deploy button in your store dashboard to add a private signing Worker in the same Cloudflare account.',
    )),
    note(t(
      '用独立的小额钱包付 Gas。按网络和币种设置起归金额、延后时间和费用上限。先选「仅观察」，核对模拟结果后再开启自动执行。',
      'Use a separate low-balance wallet to pay gas. Set a threshold, delay and fee cap for each network and token. Start in observe-only mode and check the simulation before enabling automatic sweeps.',
    )),
    guide('merchant-sweeps', t('查看商家自动归集指南', 'Set up automatic sweeps')),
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
          '用自己的 Cloudflare 账号和 BSC 公开收款地址开店。可稍后添加 Telegram 机器人。',
          'Use your own Cloudflare account and public BSC payout address. You can add a Telegram bot later.',
        )),
        link(deploy + '/tree/web', 'btn', t('只填收款地址开店', 'Start with a payout address'), icon('external')),
        link(deploy, 'back', t('同时接入 Telegram', 'Set up with Telegram'), icon('external')),
        note(t(
          '要自建只读演示店，选 Telegram 入口，两栏都填 demo。',
          'For a read-only demo of your own, use the Telegram form and enter demo in both fields.',
        )),
        h('h3', {}, t('首次开店先选收款方案', 'Before taking orders')),
        note(t(
          '认领新店并备份管理钥匙后，在钱包直连、自托管或第三方委托、官方托管中选一项。没有预选，确认后才可接单。',
          'Claim your store and back up your admin key. Choose Direct, Delegated or Hosted. No mode is preselected. Confirm your choice to start taking orders.',
        )),
        guide('payment-modes', t('比较三种收款方案', 'Compare payment modes')),
        note(t(
          '新店默认收 BSC USDT，核对钱包后可增选 Base USDC。',
          'New stores start with BSC USDT. Verify your wallet on Base before enabling Base USDC.',
        )),
        guide('networks', t('查看收款网络与币种', 'Networks and tokens')),
        note(t('仅本店店主可登录。演示店不会签名，请勿输入真实密钥。', 'Only the owner can sign in. This demo never signs transactions. Never enter real keys here.')),
        link('/admin', 'back', t('店主管理', 'Owner login'), icon('arrow')),
      ),
    ),
  )
}
