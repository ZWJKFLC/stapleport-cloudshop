import { h, t, box, icon, link, empty, note, textBlock, message, productPath, warning } from './ui.js'
import { cover, productArt } from './art.js'
import { filterProducts, inTelegram, maximum } from './model.js'
import { productPrice, saleDetails } from './sale.js'
import { tokenName } from './markets.js'

export function notice(shop) {
  return shop.notice && box('notice', icon('announce'), textBlock('p', 'multiline', shop.notice))
}

export function stockLabel(product) {
  if (!maximum(product)) return t('已售罄', 'Sold out')
  const { stock, stockDisplay = 'exact', stockBand } = product
  if (stockDisplay === 'hidden') return ''
  if (stockDisplay === 'range') {
    if (stockBand === 'low') return t('余量不多', 'Low stock')
    if (stockBand === 'medium') return t('库存适中', 'Moderate stock')
    if (stockBand === 'high') return t('库存充足', 'Plenty in stock')
  }
  if (stock === null || stockDisplay !== 'exact') return t('有货', 'Available')
  return t(`库存 ${stock}`, `${stock} in stock`)
}

export function stockBadge(product, className = 'stock') {
  const label = stockLabel(product)
  return label ? h('span', { class: className }, label) : null
}

export function deliveryLabel(product) {
  if (product.fulfillment === 'file') return t('文件下载', 'File download')
  if (product.fulfillment === 'content') return t('付费内容', 'Paid content')
  if (product.fulfillment === 'api') return t('API 交付', 'API delivery')
  return product.fulfillment === 'manual' ? t('人工交付', 'Manual delivery') : t('自动交付', 'Automatic delivery')
}

function productCard(product, index) {
  const available = maximum(product) > 0
  const variant = [product.group, product.variant].filter(Boolean).join(' · ')
  return h(
    'a',
    {
      class: 'product-card' + (available ? '' : ' unavailable'),
      href: productPath(product.id),
      'data-testid': 'store-product',
    },
    productArt(product, index),
    box(
      'product-info',
      box(
        'row product-meta',
        textBlock('span', 'category', product.category || t('数字商品', 'Digital item')),
        stockBadge(product),
      ),
      textBlock('h3', 'product-title', product.name),
      variant && textBlock('p', 'product-option', variant),
      product.description && textBlock('p', 'excerpt', product.description),
      box(
        'product-services',
        h('span', {}, deliveryLabel(product)),
        product.tiers?.some((tier) => tier.quantity <= maximum(product)) &&
          h('span', {}, t('阶梯价', 'Volume pricing')),
      ),
      saleDetails(product.sale),
      box('row product-foot', productPrice(product.price), box('open-product', icon('arrow'))),
    ),
  )
}

export function storefront(shop) {
  const long = shop.name.length > 15
  const markets = shop.markets
  const networks = new Set(markets?.map(({ network }) => network))
  const payment = markets?.length
    ? [...new Set(markets.map(tokenName))].join(' / ') + ' · ' +
      (networks.size === 1 ? markets[0].network : t(networks.size + ' 条链', networks.size + ' networks'))
    : 'USDT · BSC'
  return box(
    'hero',
    cover(),
    box(
      'hero-copy',
      box('eyebrow', h('span', { class: 'ruler' }), t('数字商店', 'Digital store')),
      textBlock('h1', long ? 'long-name' : '', shop.name),
      shop.headline && shop.headline !== t('数字商店', 'Digital store') && textBlock('p', 'headline', shop.headline),
      box(
        'features',
        h('span', {}, icon('stack'), payment),
        h('span', {}, icon('code'), t('网页交付', 'Web delivery')),
        h('span', {}, icon('message'), t('订单售后', 'Order support')),
      ),
    ),
  )
}

export function unopened() {
  return box(
    'hero unconfigured',
    cover(),
    box(
      'hero-copy',
      box('eyebrow', h('span', { class: 'ruler' }), t('数字商店', 'Digital store')),
      h('h1', {}, t('商店尚未开张', 'Opening soon')),
      note(
        t(
          '店主可前往管理台设置店铺并发布第一件商品。',
          'The owner can set up this store and publish the first item in the dashboard.',
        ),
      ),
      link('/admin', 'btn primary', t('开设店铺', 'Set up shop'), icon('arrow')),
    ),
  )
}

export function catalog({ shop, products, guides, quick }) {
  products = [...products].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0))
  const main = box('storefront', storefront(shop), notice(shop))
  const opening = quick && shop.paymentModeRequired === true
  if (!shop.open && !opening) {
    main.append(
      warning(
        t(
          '商家已暂停接单。已下单的买家仍可在本机订单中查看交付内容或联系售后。',
          'Sales are paused. Use Orders to retrieve purchases or request support.',
        ),
      ),
    )
  } else if (inTelegram()) {
    main.append(warning(message({ code: 'telegram_blocked' })))
  }
  if (!products.length) {
    if (quick && (shop.open || opening)) {
      main.append(
        empty(
          'stack',
          opening ? t('商店尚未开张', 'Opening soon')
            : t('店铺已就绪，等待首件商品', 'Your storefront is ready for its first item'),
          opening
            ? t(
                '店主请进入后台认领店铺，备份管理钥匙并选择收款方案，再上架商品。',
                'Claim the store in the dashboard, save the admin key and choose a payment method before listing items.',
              )
            : t(
                '店主可进入后台导入卡密或对接供货商。已有订单仍可查看。',
                'Owners can add codes or connect a supplier in the dashboard. Existing orders remain available.',
              ),
          box(
            'features storefront-actions',
            link('/admin', 'btn primary', t('前往后台开店', 'Set up shop'), icon('arrow')),
            link('/orders', 'btn', icon('orders'), t('本机订单', 'Orders')),
          ),
        ),
      )
      return main
    }
    main.append(
      empty(
        'inbox',
        t('暂无上架商品', 'No items for sale'),
        t('可稍后再来，已有订单仍可查看。', 'Check back later or open your orders.'),
        box(
          'features',
          link('/orders', 'btn', icon('orders'), t('本机订单', 'Orders')),
          link('/admin', 'btn', icon('arrow'), t('店主管理', 'Owner login')),
        ),
      ),
    )
    return main
  }

  if (guides) main.append(guides)
  let category = null
  const categories = [...new Set(products.map((product) => product.category || ''))]
  const group = box('categories')
  const search = h('input', {
    id: 'search',
    type: 'search',
    autocomplete: 'off',
    maxlength: 120,
    placeholder: t('搜索商品', 'Search products'),
    'aria-label': t('搜索商品', 'Search products'),
  })
  const count = h('span', { class: 'result-count', 'aria-live': 'polite', 'aria-atomic': true })
  const grid = box('product-grid')
  const results = box('results')
  const indices = new Map(products.map((product, index) => [product, index]))
  let limit = 12
  const more = h(
    'button',
    {
      type: 'button',
      class: 'btn show-more',
      click: () => {
        limit += 12
        render(true)
      },
    },
    t('显示更多', 'Show more'),
    icon('plus'),
  )
  function reset() {
    search.value = ''
    category = null
    render()
    search.focus()
  }
  function render(append = false) {
    const found = filterProducts(products, category, search.value)
    count.textContent = String(found.length)
    for (const [index, button] of [...group.children].entries()) {
      button.setAttribute('aria-pressed', String((index === 0 ? null : categories[index - 1]) === category))
    }
    if (!append) {
      limit = 12
      grid.replaceChildren()
    }
    const cards = found
      .slice(grid.childElementCount, limit)
      .map((item) => productCard(item, indices.get(item)))
    grid.append(...cards)
    if (!found.length) {
      results.replaceChildren(
        empty(
          'search',
          t('没有找到匹配商品', 'No matching products'),
          t('请更换关键词或浏览全部分类。', 'Try a new search or browse all categories.'),
          h('button', { type: 'button', class: 'btn', click: reset }, t('清除筛选', 'Clear filters')),
        ),
      )
      return
    }
    results.replaceChildren(grid)
    if (limit < found.length) results.append(more)
    if (append) cards[0]?.focus()
  }
  search.addEventListener('input', () => render())
  window.addEventListener('keydown', (event) => {
    if (
      event.key === '/' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      document.activeElement !== search
    ) {
      event.preventDefault()
      search.focus()
    }
  })
  if (categories.length > 1 || categories[0]) {
    for (const item of [null, ...categories]) {
      group.append(
        h(
          'button',
          {
            type: 'button',
            dir: 'auto',
            click: () => {
              category = item
              render()
            },
          },
          item === null ? t('全部', 'All') : item || t('未分类', 'Uncategorized'),
        ),
      )
    }
  }
  main.append(
    box(
      'row catalog-head',
      h('h2', {}, t('商品目录', 'Catalog'), count),
      h('label', { class: 'search' }, icon('search'), search, h('kbd', {}, '/')),
    ),
    group,
    results,
  )
  render()
  return main
}
