import { h, t, box, icon, link, empty, note, textBlock, price, message, warning } from './ui.js'
import { cover } from './art.js'
import { filterProducts, inTelegram, maximum } from './model.js'

export function notice(shop) {
  return shop.notice && box('notice', icon('announce'), textBlock('p', 'multiline', shop.notice))
}

export function stockLabel(product) {
  if (!maximum(product)) return t('已售罄', 'Sold out')
  return product.stock === null
    ? t('有货', 'Available')
    : t(`库存 ${product.stock}`, `${product.stock} in stock`)
}

function productCard(product, index) {
  const available = maximum(product) > 0
  return h(
    'a',
    {
      class: 'product-card' + (available ? '' : ' unavailable'),
      href: '/p/' + product.id,
      'data-testid': 'store-product',
    },
    box('art-frame', cover(product.id, index)),
    box(
      'product-info',
      box(
        'row product-meta',
        textBlock('span', 'category', product.category || t('数字商品', 'Digital item')),
        h('span', { class: 'stock' }, stockLabel(product)),
      ),
      textBlock('h3', 'product-title', product.name),
      product.description && textBlock('p', 'excerpt', product.description),
      box('row product-foot', price(product.price), box('open-product', icon('arrow'))),
    ),
  )
}

function storefront(shop) {
  const long = shop.name.length > 15
  return box(
    'hero',
    cover(),
    box(
      'hero-copy',
      box('eyebrow', h('span', { class: 'ruler' }), t('数字商店', 'Digital store')),
      textBlock('h1', long ? 'long-name' : '', shop.name),
      shop.headline && textBlock('p', 'headline', shop.headline),
      box(
        'features',
        h('span', {}, icon('stack'), 'USDT · BSC'),
        h('span', {}, icon('code'), t('网页取码', 'Web delivery')),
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

export function catalog({ shop, products }) {
  const main = box('storefront', storefront(shop), notice(shop))
  if (!shop.open) {
    main.append(
      warning(
        t(
          '商家已暂停接单。已下单的买家仍可在本机订单中取码或联系售后。',
          'Sales are paused. Use Orders to retrieve purchases or request support.',
        ),
      ),
    )
  } else if (inTelegram()) {
    main.append(warning(message({ code: 'telegram_blocked' })))
  }
  if (!products.length) {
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
