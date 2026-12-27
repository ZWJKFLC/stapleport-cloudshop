import { h, t, box, icon, link, note, price } from './ui.js'
import { storefront } from './catalog.js'

const deploy = 'https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop'

function walkthrough() {
  const steps = [
    [
      t('选择商品', 'Choose an item'),
      t('独立创作者手册 · 兑换码', 'Independent creator handbook · access code'),
      t('自有库存按订单锁定一份。演示只在这个页面运行，不会下单或扣款。', 'One code is reserved per order. This preview stays on this page. No order or charge is created.'),
      price('1.00'),
      t('预览收款流程', 'Preview payment'),
    ],
    [
      t('确认收款', 'Confirm receipt'),
      t('每笔订单有独立收款地址', 'A separate address for each order'),
      t('正式店会核对网络、订单地址、到账金额和截止时间，等链上最终确认。这里不生成地址，请勿转账。', 'The live store checks the network, order address, amount and deadline, then waits for finality. This preview has no payment address. Do not send funds.'),
      t('示例应付金额 · 1.00 USDT · BSC', 'Example total · 1.00 USDT · BSC'),
      t('查看示例交付', 'Preview delivery'),
    ],
    [
      t('自动发卡', 'Deliver a code'),
      t('买家在原店的订单页取货', 'The buyer retrieves the code from the order page'),
      t('仅示例，无法兑换。正式店在核收后交付，归集可以稍后处理。买家可导出加密订单凭证。', 'Sample only, not redeemable. A live store releases the code after payment confirmation. The merchant can sweep later. Buyers can export an encrypted receipt.'),
      h('code', { translate: 'no' }, 'DEMO-ONLY-0001'),
      t('重新体验', 'Start over'),
    ],
  ]
  const progress = h('ol', { class: 'sample-progress' }, steps.map(([name], i) =>
    h('li', {}, h('span', {}, String(i + 1)), name)))
  const content = h('div', { class: 'sample-step', 'aria-live': 'polite', 'aria-atomic': 'true' })
  let index = 0
  const advance = h('button', { type: 'button', class: 'btn primary', click() {
    index = (index + 1) % steps.length
    render()
  } })
  function render() {
    const [, title, body, detail, action] = steps[index]
    Array.from(progress.children).forEach((el, i) => {
      if (i === index) el.setAttribute('aria-current', 'step')
      else el.removeAttribute('aria-current')
    })
    content.replaceChildren(h('h2', {}, title), note(body), box('sample-detail', detail))
    advance.replaceChildren(action, icon(index === 2 ? 'refresh' : 'arrow'))
  }
  render()
  return box('sample-order', progress, content, advance)
}

export function sample(shop) {
  return box(
    'storefront',
    storefront({
      ...shop,
      name: t('CloudShop · 部署演示', 'CloudShop · Demo'),
      headline: t('只读演示 · 暂不接单', 'Read-only preview · no sales'),
    }),
    box(
      'sample-grid',
      walkthrough(),
      box(
        'sample-owner',
        h('h2', {}, t('开一家自己的店', 'Open your own store')),
        note(t('用自己的 Cloudflare 账号和 BSC 收款地址开店。可稍后添加自己的 Telegram 机器人。', 'Use your own Cloudflare account and BSC payout address. Connect a Telegram bot later if needed.')),
        link(deploy + '/tree/web', 'btn', t('只填收款地址开店', 'Start with a payout address'), icon('external')),
        link(deploy, 'back', t('同时接入 Telegram', 'Set up with Telegram'), icon('external')),
        note(t('本演示店的商家已暂停接单。仅此部署的店主可登录后台，请勿输入其他店铺的管理钥匙。', 'Sales are paused. The dashboard belongs to the owner of this deployment. Never enter credentials for a different store.')),
        link('/admin', 'back', t('店主管理', 'Owner login'), icon('arrow')),
      ),
    ),
  )
}
