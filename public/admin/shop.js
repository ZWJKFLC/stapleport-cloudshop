import { api } from './api.js'
import { checksPanel } from './checks.js'
import { collectionEstimate } from './collection-estimate.js'
import { svg } from './icons.js'
import { modeChoices, modeDetails, rpcSetup, workerCollection } from './onboarding.js'
import { paymentMarkets, walletLabel } from './payment-markets.js'
import { adminKey, amount, modeNames, paymentMode, Problem, required, wallet } from './values.js'
import {
  badge,
  banner,
  brand,
  button,
  checked,
  code,
  control,
  decision,
  div,
  el,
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
  priceAttrs,
  read,
  row,
  feeHint,
  stack,
  storefront,
  submit,
  titleBar,
  toggle,
  treasuryField,
} from './ui.js'
import { stockInput, stockOf, progressArea, saveWithStock } from './stock.js'

function shopIllustration() {
  const line = (d, fill = 'none', stroke = 'currentColor', opacity = 1) =>
    svg('path', {
      d,
      fill,
      stroke,
      opacity,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      'stroke-width': 1.5,
    })
  const ink = 'var(--art-shadow)'
  const blue = 'var(--art-blue)'
  const light = 'var(--art-face)'
  const mint = 'var(--mint)'
  return svg(
    'svg',
    { class: 'shop-art', viewBox: '0 0 350 240', 'aria-hidden': 'true' },
    line('M28 158 175 79 322 158 175 237Z', ink, blue),
    line('M56 147 175 83 294 147 175 211Z', blue, mint, 0.68),
    line('M71 146 175 90 279 146 175 202Z', ink, blue),
    line('M90 83v58l85 46v-58Z', ink, mint),
    line('M175 129v58l85-46V83Z', blue, mint),
    line('M111 152v-39l25 14v38Z', light, mint),
    line('M119 138v4M195 135l44-24v23l-44 24Z', ink),
    line('M121 52 175 23 229 52l-54 29Z', light),
    line('M121 52 79 77v13l96 52V81Z', blue),
    line('M229 52 271 77v13l-96 52V81Z', ink),
    ...Array.from({ length: 6 }, (_, index) => {
      const x = 79 + 16 * index
      const y = 77 + 8.66 * index
      return line('M' + x + ' ' + y + 'l16 8.66v10c-1 13-16 5-16-8.66Z', index % 2 ? ink : mint)
    }),
    ...Array.from({ length: 6 }, (_, index) => {
      const x = 175 + 16 * index
      const y = 129 - 8.66 * index
      return line('M' + x + ' ' + y + 'l16-8.66v10c0 13-16 21-16 8.66Z', index % 2 ? light : ink)
    }),
    line('M79 77l42-25 54 29v48ZM175 81l54-29 42 25-96 52Z', light),
    line('M95 86l35-29 9 5-28 32Zm32 17 21-36 9 5-14 40Zm32 17 7-44 9 5v48Z', mint),
    line('M191 120l-7-44 9-4 14 40Zm32-17-21-36 9-5 28 32Zm32-17-35-29 9-5 42 25Z', blue),
    line('M36 82l27-15v32l-27 15Zm7 6 13-7m-13 15 8-4', ink),
    line('M277 36l29-15v33l-29 15Z', mint),
    line('M284 47l5 4 10-17', 'none', ink),
    line('M77 35h13m-6.5-6.5v13M289 107h10m-5-5v10M312 162h10m-5-5v10'),
    line('M34 122v19l35 19M304 65v17l-22 12M237 185l28 15 36-19', 'none', mint, 0.55),
  )
}

export function loginPage(ctx, expired) {
  const login = form(
    'login',
    async (target) => {
      const key = adminKey(read(target, 'key'))
      control(target, 'key').value = ''
      await api('/login', { key })
      await ctx.sync()
    },
    expired && banner('登录已过期，请重新验证管理钥匙。'),
    keyField(),
    submit('进入商家后台', 'arrow'),
    fold(
      '第一次登录？',
      hint('在自己的设备上离线打开安装包里的 CloudShop.html 或源码里的 shop-keys.html，用开店时的原 SHOP_KEY 找回管理钥匙。'),
    ),
  )
  return loginShell(
    div(
      'login-panel',
      div('emblem', icon('key')),
      stack(el('h1', {}, '商家登录'), hint('输入本店专属的 admin_ 管理钥匙。')),
      login,
      div('safety', icon('shield'), hint('请勿输入钱包私钥、助记词或 SHOP_KEY。')),
    ),
  )
}

export function loginShell(content) {
  return div(
    'entry',
    div('entry-head', brand(), storefront('打开店铺', '/', 'button quiet')),
    el(
      'main',
      { class: 'sign-in' },
      div(
        'login-art',
        shopIllustration(),
        div('eyebrow', 'STAPLEPORT  /  CLOUDSHOP'),
        el('h2', {}, '管理你的数字商店'),
        hint('商品、卡密、收款与售后，集中在一个后台。'),
      ),
      content,
    ),
  )
}

function modePicker(ctx) {
  const mode = ctx.data.shop?.paymentMode ?? 'hosted'
  const configured = ctx.data.rpcConfigured === true
  const picker = field('收款方案', 'paymentMode', { value: mode, choices: [...modeNames] })
  const select = picker.querySelector('select')
  select.querySelector('[value=delegated]').disabled = !configured
  const note = hint('')
  function update() {
    note.textContent = modeDetails.get(select.value)
  }
  select.addEventListener('change', update)
  update()
  const markets = ctx.data.shop?.markets
  const networks = new Set(Array.isArray(markets) ? markets.map((item) => item?.chainId) : [])
  networks.delete(56)
  const rpc = networks.size
    ? hint('委托收款需为每条已开通的网络配置独立 RPC。BSC 使用 SHOP_RPC_URL，其余使用 ' +
      [...networks].map((id) => 'SHOP_RPC_URL_' + id).join('、') + '。')
    : configured
      ? hint('已配置独立 RPC。')
      : hint('自托管或第三方委托暂不可选。' + rpcSetup)
  return div('tight', picker, note, rpc, hint(workerCollection))
}

export function setupSource(hash) {
  if (hash === '#setup?source=stock') return 'stock'
  if (hash === '#setup?source=supplier') return 'supplier'
  return null
}

export function telegramReturn(hash, opened) {
  if (opened) return hash === '#settings/checks' ? hash : '#settings'
  return setupSource(hash) ? hash : '#setup'
}

function telegramEntry(...forms) {
  const entry = link('Telegram 机器人（可选）', '#telegram', 'send')
  let editing = false
  for (const item of forms) item.addEventListener('input', () => (editing = true))
  entry.addEventListener('click', async (event) => {
    if (!editing || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (await decision('前往机器人设置？', '离开后，当前未提交的内容会丢失。', '继续前往', false))
      location.hash = 'telegram'
  })
  return entry
}

export function setupPage(ctx, hash) {
  const name = label('你的店铺')
  const product = label('首款商品')
  const nextStep = el('span')
  const price = el('strong', { class: 'display-number' }, '—')
  const quantity = badge('待导入')
  const address = code('待填写')
  const review = div('mobile-review mono')
  const vendorGuide = stack(
    banner('开店后选择供应商，验证授权即可浏览货源和批量定价。', 'neutral'),
    div(
      'records',
      div(
        'record tight',
        row(icon('shop'), label('CloudShop 商店')),
        hint('向上游申请分销授权，取得对接凭据。可在本店后台申请 USDT 预存单。'),
      ),
      div(
        'record tight',
        row(icon('supplier'), label('独角 · Dujiao-Next')),
        hint('使用上游的站点对接凭据。采购按上游币种结算，请先确认余额和汇率。'),
      ),
    ),
    hint('买家默认用 BSC USDT 付款。开店后可在店铺设置添加收款网络与币种，也可以稍后添加自有库存。'),
  )
  const preview = div(
    'setup-preview',
    div('spread', row(icon('shop'), name), quantity),
    div('spread', row(icon('box'), product), row(price, hint('USDT'))),
    div('tight', hint('BSC 收款地址'), address),
  )
  const details = el(
    'fieldset',
    { class: 'stack' },
    div(
      'duo product-main',
      field('商品名称', 'productName', { required: true, maxlength: 80, placeholder: '如 软件授权码' }),
      field('单价', 'price', priceAttrs),
    ),
    hint(feeHint),
    stockInput(true),
    fold(
      '分类与商品说明（可选）',
      field('分类', 'category', { maxlength: 32 }),
      field('商品说明', 'description', {
        rows: 3,
        maxlength: 800,
        placeholder: '写明使用方法、有效期和售后规则',
      }),
    ),
  )
  const action = submit('开店并上架商品', 'arrow')
  const setup = form(
    'setup',
    async (target) => {
      const shop = {
        setup: true,
        name: required(read(target, 'name')),
        treasury: wallet(read(target, 'treasury')),
        headline: '',
        support: read(target, 'support'),
        notice: '',
        open: true,
        paymentMode: paymentMode(read(target, 'paymentMode'), ctx.data.rpcConfigured),
      }
      if (!checked(target, 'includeProduct')) {
        await api('/shop', shop)
        return ctx.sync('suppliers', '店铺已创建，可连接供应商或添加自有商品。')
      }
      const item = {
        name: required(read(target, 'productName')),
        price: amount(read(target, 'price')),
        active: true,
        category: read(target, 'category'),
        description: read(target, 'description'),
      }
      return saveWithStock(ctx, target, {
        stock: stockOf(target, true),
        name: item.name,
        share: true,
        active: true,
        title: '店铺已开通，商品已上架',
        create: (codes) => api('/shop', { ...shop, firstProduct: { ...item, codes } }),
      })
    },
    modeChoices(ctx, action),
    panel(
      heading(row(badge('01', 'mint'), '店铺与收款地址')),
      field('店铺名称', 'name', { required: true, maxlength: 48, placeholder: '买家看到的店名' }),
      treasuryField(),
      field('售后联系方式（可选）', 'support', { maxlength: 160, placeholder: '邮箱或其他公开联系方式' }),
      preview,
    ),
    panel(
      heading(row(badge('02', 'mint'), nextStep)),
      toggle(
        '同时导入卡密并上架',
        'includeProduct',
        setupSource(hash) !== 'supplier',
        '要销售文件、付费内容、API 或人工交付商品，可关闭此项，先开空店再到「商品库存」添加。也可在开店后从供应商选品。',
      ),
      details,
      vendorGuide,
    ),
    progressArea(),
    div(
      'setup-action',
      div('tight', div('safety', icon('shield'), hint('核对收款方案和地址，请勿提交钱包私钥。')), review),
      action,
    ),
  )
  function reflect() {
    const enabled = checked(setup, 'includeProduct')
    nextStep.textContent = enabled ? '首款商品' : '对接供应商'
    vendorGuide.hidden = enabled
    details.disabled = details.hidden = !enabled
    name.textContent = read(setup, 'name') || '你的店铺'
    product.textContent = enabled ? read(setup, 'productName') || '首款商品' : '开店后添加商品'
    price.textContent = (enabled && read(setup, 'price')) || '—'
    quantity.textContent = enabled ? '本批 ' + control(setup, 'codes').dataset.count + ' 条' : '暂不上架'
    const treasury = read(setup, 'treasury')
    review.textContent = ''
    try {
      address.textContent = treasury ? wallet(treasury) : '待填写'
      review.textContent = treasury
    } catch {
      address.textContent = '请核对完整地址'
    }
    action.lastChild.textContent = enabled ? '开店并上架商品' : '开店并选择货源'
  }
  setup.addEventListener('input', reflect)
  reflect()
  return el(
    'main',
    { class: 'setup-page stack' },
    titleBar(
      '开设你的商店',
      '开店后，建议先到「店铺设置」运行「开店自检」，再分享商品直链。',
      telegramEntry(setup),
    ),
    setup,
  )
}

export function retailPanel(ctx) {
  if (ctx.data.retailMinimum !== '1') return null
  const upgrade = form(
    'retail-upgrade',
    async (target) => {
      const key = adminKey(read(target, 'key'))
      control(target, 'key').value = ''
      if (!(await decision(
        '启用 0.1 USDT 零售底价？',
        '升级会重建交易表，不能直接降级。原价不变，已有折扣可能使实付降至 0.1 USDT。请先备份并核对优惠。',
        '确认升级',
      ))) return
      const result = await api('/retail/minimum', { key, minimum: '0.1' })
      if (!result?.ok || result.minimum !== '0.1') throw new Problem('uncertain')
      await ctx.sync('settings', '零售底价已更新为 0.1 USDT')
    },
    hint('请先备份原库。预存和首次领会员卡仍须满 1 USDT。小额收入可能暂时不足以支付归集费。'),
    keyField(),
    row(submit('检查并升级')),
  )
  return panel(
    heading('零售底价', badge('1 USDT')),
    hint('当前店铺沿用原底价。启用小额零售需要升级数据库。'),
    fold('启用 0.1 USDT 零售底价', upgrade),
  )
}

export function settingsPage(ctx, section) {
  if (section === 'appearance') return import('./appearance.js').then(({ appearancePage }) => appearancePage(ctx))
  const { shop, paymentMarkets: markets } = ctx.data
  const policies = !ctx.demo && markets && ctx.data.retailMinimum === '0.1' && shop.paymentMode === 'hosted'
  if (section === 'policy' && policies) return import('./policy.js').then(({ policyPage }) => policyPage(ctx))
  const multi = markets?.enabled?.length > 1
  const settings = form(
    'settings',
    async (target) => {
      const selected = read(target, 'paymentMode')
      const updated = {
        name: required(read(target, 'name')),
        treasury: shop.treasury,
        headline: read(target, 'headline'),
        notice: read(target, 'notice'),
        support: read(target, 'support'),
        open: checked(target, 'open'),
      }
      if (selected !== shop.paymentMode) updated.paymentMode = paymentMode(selected, ctx.data.rpcConfigured)
      if (
        updated.paymentMode &&
        !(await decision(
          '切换收款方案？',
          '新订单将使用' + modeNames.get(updated.paymentMode) + '，已有订单仍按原方案核对。' +
            (updated.paymentMode === 'hosted' || policies
              ? '切换方案不会撤销限额归集授权。切回官方托管后，请核对同一收款地址的已有授权。' : ''),
          '确认切换',
          false,
        ))
      )
        return
      if (
        shop.open &&
        !updated.open &&
        !(await decision('暂停营业？', '将停止接受新订单，已有订单仍可查看和处理。', '暂停营业'))
      )
        return
      await api('/shop', updated)
      await ctx.sync('settings', '店铺设置已更新')
    },
    field('店铺名称', 'name', { value: shop.name, required: true, maxlength: 48 }),
    field('店铺简介', 'headline', { value: shop.headline, maxlength: 80 }),
    field('店铺公告', 'notice', { value: shop.notice, rows: 4, maxlength: 400 }),
    field(
      '公开售后联系方式',
      'support',
      { value: shop.support, maxlength: 160 },
      '供买家在订单凭证丢失时联系你。',
    ),
    modePicker(ctx),
    toggle('开放营业', 'open', shop.open, '关闭后停止接受新订单。'),
    row(submit('保存设置')),
  )
  const treasury = form(
    'treasury',
    async (target) => {
      const next = wallet(read(target, 'treasury'))
      const key = adminKey(read(target, 'key'))
      control(target, 'key').value = ''
      if (
        !(await decision(
          '变更收款地址？',
          stack(
            hint('请逐字核对新地址。仅影响此后创建的订单。'), code(next),
            policies && hint('换址不会撤销旧钱包的授权。请先核对已有授权，更换地址后只能管理新钱包的授权。'),
          ),
          '确认变更',
        ))
      )
        return
      await api('/treasury', { treasury: next, key })
      await ctx.sync('settings', '新订单将使用新的收款地址')
    },
    treasuryField('新收款地址'),
    keyField(),
    submit('更换地址', 'shield', 'danger'),
  )
  const checks = checksPanel(shop, ctx.quick)
  return stack(
    titleBar('店铺设置', '管理公开资料、营业状态与收款地址。', row(telegramEntry(settings, treasury), storefront())),
    section === 'checks' && checks,
    div(
      'duo align-top',
      panel(heading('营业与收款', link('店面外观', '#settings/appearance', 'right', 'text-link')), settings),
      stack(
        section !== 'checks' && checks,
        retailPanel(ctx),
        panel(
          heading('收款钱包', badge(walletLabel(markets), 'mint')),
          code(shop.treasury),
          hint('归集时转入此地址。换址不会改变已创建订单。'),
          hint(feeHint),
          multi
            ? hint('更换收款地址前，请先在下方只保留 BSC USDT 并保存。')
            : fold('更换收款地址', treasury),
          paymentMarkets(ctx),
          collectionEstimate(ctx),
          policies && link('限额归集授权（可选）', '#settings/policy', 'shield'),
        ),
        panel(
          heading('管理钥匙'),
          row(
            icon('lock'),
            hint(
              ctx.quick
                ? '妥善保管认领时保存的钥匙，离开共享设备前请退出登录。'
                : '妥善保管离线生成的钥匙，离开共享设备前请退出登录。',
            ),
          ),
          button('退出登录', 'logout', ctx.logout),
        ),
      ),
    ),
  )
}
