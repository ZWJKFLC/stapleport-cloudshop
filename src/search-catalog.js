import { safeId } from './basic.js'

export const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const line = (value) => String(value).replace(/[\s\u0000-\u001F\u007F-\u009F]+/gu, ' ').trim()
const excerptLimit = 180
const excerpt = (value) => Array.from(line(value)).slice(0, excerptLimit).join('')
export const safeText = (value) =>
  line(value).replace(/[\\[\]<>`]/g, (c) => ({ '\\': '＼', '[': '［', ']': '］', '<': '＜', '>': '＞', '`': '｀' })[c])
const path = (p) => '/p/' + safeId(p.id)
const label = (p) => [p.name, p.variant].filter(Boolean).join(' · ')
export { label as productLabel }
const groupId = (p) => p.group.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
const payment = '仅支持 BNB Smart Chain（BSC）上的 USDT。请在截止前按订单金额付款。'
const digital = {
  file: {
    zh: '文件下载', en: 'File download',
    action: '请在本机订单下载文件', actionEn: 'download the file from Orders',
  },
  content: {
    zh: '付费内容', en: 'Paid content',
    action: '请在本机订单查看正文并保存随附文件（如有）', actionEn: 'open Orders to read the content and save any attachment',
  },
  api: {
    zh: 'API 交付', en: 'API delivery',
    action: '店铺将自动提交开通请求。请在本机订单查看并保存结果',
    actionEn: 'the store requests activation automatically. Check Orders and save the result',
  },
}
const delivery = (p) => digital[p.fulfillment]?.zh ?? (p.fulfillment === 'manual' ? '商家人工交付' : '自动发货或启动采购')
const chinese = {
  home: '/',
  product: path,
  payment,
  delivery,
  paused: '暂停接单',
  sold: '售罄',
  stock: (n) => n === null ? '有货' : `库存 ${n} 件`,
  stockLevel: '库存状态',
  bands: { low: '余量不多', medium: '库存适中', high: '库存充足' },
  each: ' USDT / 件',
  tier: (count, price) => `买 ${count} 件时每件 ${price} USDT`,
  join: '，',
  sale: '限时特价',
  regular: '原价',
  ends: '截止',
  tiers: '可享阶梯价',
  unit: '件',
  method: '交付方式',
  variant: '规格',
  variants: '其他规格',
  other: (group) => group + '的其他规格',
  store: '数字商店',
  warning: '店铺已暂停接单。',
  empty: '<p>暂无上架商品</p><p><a class="btn" href="/admin">店主管理</a></p>',
  purchase: '购买信息',
  category: '数字商品',
  limit: (n) => `每单限购 ${n} 件`,
}
const english = {
  home: '/en/',
  product: (p) => '/en' + path(p),
  payment: 'Pay the exact amount in USDT on BNB Smart Chain (BSC) before the order deadline.',
  delivery: (p) => digital[p.fulfillment]?.en ?? (p.basket ? 'Automatic delivery' : 'Automatic delivery via supplier'),
  paused: 'Sales paused',
  sold: 'Sold out',
  stock: (n) => n === null ? 'In stock' : `${n} in stock`,
  stockLevel: 'Stock level',
  bands: { low: 'Low stock', medium: 'Moderate stock', high: 'Plenty in stock' },
  each: ' USDT each',
  tier: (count, price) => `Buy ${count} at ${price} USDT each`,
  join: ' · ',
  sale: 'Limited-time sale',
  regular: 'Regular price',
  ends: 'Ends',
  tiers: 'Volume pricing available',
  unit: 'item',
  method: 'Delivery method',
  variant: 'Variant',
  variants: 'Other variants',
  other: (group) => 'Other variants of ' + group,
  store: 'Digital store',
  warning: 'Sales are paused.',
  empty: '<p>No items for sale.</p>',
  purchase: 'Purchase details',
  category: 'Digital item',
  limit: (n) => `Limit of ${n} per order`,
}
const copyFor = (shop) => shop.locale === 'en' ? english : chinese

const symbol = (m) => m.chainId === 42161 && m.symbol === 'USDT' ? 'USD₮0' : m.symbol

function paymentText(shop) {
  const en = shop.locale === 'en'
  if (!(shop.markets?.length > 1)) return copyFor(shop).payment
  const options = shop.markets.map((m) => m.network + ' ' + symbol(m)).join(en ? ', ' : '、')
  return en
    ? 'Choose from ' + options + '. Pay the exact amount on the network shown in your order before it expires.'
    : '可选' + options + '。请按订单指定的网络和币种，在截止前足额付款。'
}

export function imageOf(owner, logo = false) {
  const key = logo ? 'logo' : 'image'
  const link = owner?.[key]
  const match = typeof link === 'string' && /^\/media\/(logo|p_[a-f0-9]{32})\/[a-f0-9]{32}\.png$/.exec(link)
  if (!match || match[1] !== (logo ? 'logo' : owner.id)) return
  return { url: link, alt: owner[key + 'Alt'] || owner.name }
}

export function brand(shop) {
  const media = imageOf(shop, true)
  const logo = media
    ? `<img class="brand-mark shop-logo" src="${media.url}" width="256" height="256"
         alt="${escapeHtml(media.alt)}" referrerpolicy="no-referrer" decoding="async">`
    : ''
  return `${logo}<bdi>${escapeHtml(shop.name)}</bdi>`
}

export function shopEntity(origin, shop) {
  const logo = imageOf(shop, true)
  return {
    '@type': 'OnlineStore',
    name: shop.name,
    url: origin + copyFor(shop).home,
    ...(logo ? { logo: origin + logo.url } : {}),
  }
}

function cover(p, lazy = true) {
  const image = imageOf(p)
  if (!image) return ''
  const loading = lazy ? ' loading="lazy"' : ''
  return `<div class="art-frame product-cover"><img class="cover product-image" src="${image.url}"
    width="640" height="480" alt="${escapeHtml(image.alt)}" referrerpolicy="no-referrer" decoding="async"${loading}></div>`
}

const publicStock = (p) =>
  p.stock === 0 || p.stockDisplay === undefined || p.stockDisplay === 'exact' ? p.stock : null

function bandLabel(p, shop, copy) {
  if (!shop.open || p.stock === 0 || p.stockDisplay !== 'range') return ''
  return Object.hasOwn(copy.bands, p.stockBand) ? copy.bands[p.stockBand] : ''
}

function status(p, shop, copy) {
  if (!shop.open) return copy.paused
  if (p.stock === 0) return copy.sold
  if (p.stockDisplay === 'hidden') return ''
  return bandLabel(p, shop, copy) || copy.stock(publicStock(p))
}

function prices(p) {
  const limit = Math.min(p.maxQuantity, publicStock(p) ?? p.maxQuantity)
  const tiers = p.tiers?.filter((tier) => tier.quantity <= limit)
  if (!tiers?.length) return []
  const levels = [{ quantity: 1, price: p.price }, ...tiers]
  return levels.map(({ quantity, price }, i) => ({
    min: quantity,
    max: levels[i + 1] ? levels[i + 1].quantity - 1 : limit,
    price,
  }))
}

function priceText(p, copy) {
  const ranges = prices(p)
  if (!ranges.length) return p.price + copy.each
  return ranges
    .map(({ min, max, price }) => copy.tier(min === max ? min : min + '–' + max, price))
    .join(copy.join)
}

const saleEnd = (sale) => new Date(sale.endsAt).toISOString()
const saleDate = (sale) => saleEnd(sale).replace('T', ' ').replace(/(?:\.000)?Z$/, ' UTC')
const saleText = (sale, copy) =>
  sale && [copy.sale, copy.regular + ' ' + sale.regularPrice + ' USDT', copy.ends + ' ' + saleDate(sale)].join(copy.join)

function saleInfo(sale, copy) {
  if (!sale) return ''
  return `<div class="sale-info"><div class="sale-heading">
<span class="sale-label">${copy.sale}</span>
<span class="sale-regular">${copy.regular} <del translate="no">${escapeHtml(sale.regularPrice)} USDT</del></span></div>
<span class="sale-end">${copy.ends} <time datetime="${saleEnd(sale)}" translate="no">${saleDate(sale)}</time></span></div>`
}

function facts(p, shop, copy = chinese, includeSale = true) {
  const sale = includeSale && saleText(p.sale, copy)
  const required = copy === chinese && (p.prompt || p.fields?.some((f) => f.required))
  return [p.category, priceText(p, copy), sale, status(p, shop, copy), copy.delivery(p), required && '下单需填写非敏感需求']
    .filter(Boolean)
    .join(' · ')
}

function deliveryProperty(p, copy) {
  return { '@type': 'PropertyValue', name: copy.method, value: copy.delivery(p) }
}

export const digitalProperty = (p, shop) => digital[p.fulfillment] && deliveryProperty(p, copyFor(shop))

function item(origin, shop, p) {
  const copy = copyFor(shop)
  const url = origin + copy.product(p)
  const image = imageOf(p)
  const offers = {
    '@type': 'Offer',
    url,
    price: p.price,
    priceCurrency: 'USDT',
    ...(p.sale ? { validThrough: saleEnd(p.sale) } : {}),
    availability: 'https://schema.org/' + (shop.open && p.stock !== 0 ? 'InStock' : 'OutOfStock'),
    seller: shopEntity(origin, shop),
  }
  const ranges = prices(p)
  if (ranges.length) {
    offers.priceSpecification = ranges.map(({ min, max, price }) => ({
      '@type': 'UnitPriceSpecification',
      price,
      priceCurrency: 'USDT',
      eligibleQuantity: { '@type': 'QuantitativeValue', minValue: min, maxValue: max, unitText: copy.unit },
    }))
  }
  const properties = [deliveryProperty(p, copy)]
  if (p.variant) properties.push({ '@type': 'PropertyValue', name: copy.variant, value: p.variant })
  const band = bandLabel(p, shop, copy)
  if (band) properties.push({ '@type': 'PropertyValue', name: copy.stockLevel, value: band })
  return {
    '@type': 'Product',
    '@id': url + '#product',
    name: p.name,
    description: p.description || p.name,
    sku: p.id,
    url,
    ...(image ? { image: origin + image.url } : {}),
    ...(p.category ? { category: p.category } : {}),
    ...(p.group ? { inProductGroupWithID: groupId(p) } : {}),
    additionalProperty: properties,
    offers,
  }
}

export function guideCard(p, shop) {
  const copy = copyFor(shop)
  const stock = status(p, shop, copy)
  const tiered = prices(p).length > 0
  const method = copy === english || p.fulfillment === 'manual' || digital[p.fulfillment]
    ? copy.delivery(p)
    : p.basket ? '自动发卡' : '上游供货'
  const form = p.prompt || p.fields?.some((f) => f.required)
  const section = copy === english ? p.category || p.group : p.group || p.category
  const details = [method, form && '下单需填写非敏感需求', copy.limit(p.maxQuantity)].filter(Boolean).join(' · ')
  return `<article class="product-card${p.stock === 0 ? ' unavailable' : ''}">${cover(p)}
<div class="product-info"><div class="row product-meta">
<span class="category">${escapeHtml(section || copy.category)}</span>
${stock ? `<span class="stock">${escapeHtml(stock)}</span>` : ''}</div>
<h2><a href="${copy.product(p)}">${escapeHtml(label(p))}</a></h2>
${p.description ? `<p class="multiline description">${escapeHtml(p.description)}</p>` : ''}
<p class="category">${escapeHtml(details)}</p>
${saleInfo(p.sale, copy)}
${tiered ? `<p class="category">${escapeHtml(priceText(p, copy))}</p>` : ''}
<div class="row product-foot"><span class="price"><strong>${escapeHtml(p.price)}</strong> <small>${copy.each.trim()}</small></span>
<span class="open-product" aria-hidden="true">→</span></div></div></article>`
}

export function card(p, shop) {
  const copy = copyFor(shop)
  return `<article class="product-card">${cover(p)}<div class="product-info">
<h2><a class="accent" href="${copy.product(p)}">${escapeHtml(label(p))}</a></h2>
${p.group ? `<p class="category">${escapeHtml(p.group)}</p>` : ''}
${saleInfo(p.sale, copy)}
<p>${escapeHtml(facts(p, shop, copy, false))}</p>
${p.description ? `<p class="multiline description">${escapeHtml(p.description)}</p>` : ''}
</div></article>`
}

const notice = (shop) => (shop.notice ? `<p class="notice multiline">${escapeHtml(shop.notice)}</p>` : '')

export function catalogMetadata(origin, shop, products) {
  const copy = copyFor(shop)
  const url = origin + copy.home
  const title = line(shop.name + ' · ' + (shop.headline || copy.store))
  const categories = [...new Set(products.map((p) => p.category).filter(Boolean))].slice(0, 3)
  const en = copy === english
  const join = (...parts) => parts.filter(Boolean).join(en ? ' · ' : ' ')
  const topics = categories.join(en ? ', ' : '、')
  let summary = en
    ? join(shop.name, topics, shop.open ? paymentText(shop) : copy.warning)
    : join(shop.headline || shop.name, shop.open ? paymentText(shop) : copy.paused, topics)
  if (shop.open && shop.markets?.length > 1 && Array.from(line(summary)).length > excerptLimit) {
    const tokens = [...new Set(shop.markets.map(symbol))].join(en ? ', ' : '、')
    summary = en
      ? join(shop.name, `Choose a network and token (${tokens}) at checkout. Pay the exact amount before expiry.`, topics)
      : join(shop.headline || shop.name, `下单时选择网络与币种（${tokens}），请在订单截止前按指定网络足额付款。`, topics)
  }
  const description = excerpt(join(summary, shop.notice))
  return {
    title,
    description,
    schema: {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      url,
      name: shop.name,
      mainEntityOfPage: {
        '@type': 'CollectionPage',
        url,
        name: title,
        description,
        ...(copy === english ? { inLanguage: 'en' } : {}),
        publisher: shopEntity(origin, shop),
      },
      numberOfItems: products.length,
      itemListElement: products.map((p, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: item(origin, shop, p),
      })),
    },
  }
}

export function catalogPage(origin, shop, products, help = '') {
  const copy = copyFor(shop)
  const terms = shop.open ? `<p>${escapeHtml(paymentText(shop))}</p>` : ''
  const catalog = products.length
    ? `${terms}<div class="results"><div class="product-grid">${products.map((p) => card(p, shop)).join('')}</div></div>`
    : copy.empty
  return {
    ...catalogMetadata(origin, shop, products),
    body: `<main class="stack"><h1><span class="brand">${brand(shop)}</span></h1>
${shop.headline ? `<p class="headline">${escapeHtml(shop.headline)}</p>` : ''}
${notice(shop)}${shop.open ? '' : `<p class="warning">${copy.warning}</p>`}
${help}${catalog}</main>`,
  }
}

function variants(shop, p, others) {
  if (!others.length) return ''
  const copy = copyFor(shop)
  const links = others.map(
    (other) =>
      `<li><a class="accent" href="${copy.product(other)}">${escapeHtml(label(other))}</a> · ${escapeHtml(facts(other, shop, copy))}</li>`,
  )
  return `<nav aria-label="${copy.variants}"><h2>${escapeHtml(copy.other(p.group))}</h2><ul>${links.join('')}</ul></nav>`
}

export function productMetadata(origin, shop, p, others = []) {
  const copy = copyFor(shop)
  const title = line(p.seoTitle || label(p) + ' · ' + shop.name)
  const details = [
    p.price + copy.each,
    saleText(p.sale, copy),
    prices(p).length > 0 && copy.tiers,
    status(p, shop, copy),
    copy.delivery(p),
  ]
  const description = excerpt(p.seoDescription || [...details, label(p), p.description].filter(Boolean).join(' · '))
  const product = item(origin, shop, p)
  if (p.group) {
    product.isVariantOf = {
      '@type': 'ProductGroup',
      name: p.group,
      productGroupID: groupId(p),
      ...(others.length ? { hasVariant: others.map((other) => item(origin, shop, other)) } : {}),
    }
  }
  const breadcrumb = {
    '@type': 'BreadcrumbList',
    itemListElement: [shop.name, label(p)].map((name, i) => ({
      '@type': 'ListItem',
      name,
      position: i + 1,
      item: i ? product.url : origin + copy.home,
    })),
  }
  return {
    title,
    description,
    schema: {
      '@context': 'https://schema.org',
      ...product,
      mainEntityOfPage: {
        '@type': 'ItemPage',
        url: product.url,
        name: title,
        description,
        inLanguage: copy === english ? 'en' : 'zh-Hans',
        breadcrumb,
      },
    },
  }
}

function orderNote(shop, p) {
  const available = shop.open && p.stock !== 0
  const method = digital[p.fulfillment]
  if (copyFor(shop) === english) {
    const fulfillment = method
      ? `After final on-chain confirmation, ${method.actionEn} within 7 days of placing your order.`
      : p.basket
        ? 'Automatic delivery starts after final on-chain confirmation.'
        : 'The store orders this item from its supplier after final on-chain confirmation.'
    return `<p class="note">${available ? escapeHtml(paymentText(shop)) + ' ' : ''}${fulfillment}</p>
<p class="note">Your cart, orders and support requests use the original product name.</p>`
  }
  const action = method ? method.action + '。取货期限为下单后 7 天' : delivery(p)
  const forwards = p.fulfillment === 'api' && (p.prompt || p.fields?.length)
  const warning = '请勿提供密码或验证码。'
  return `<p class="note">${available ? escapeHtml(paymentText(shop)) : ''}链上最终确认后，${action}。</p>
${forwards ? `<p>店铺会将填写的需求发送给开通服务。${warning}</p>` : ''}
${p.prompt ? `<p class="multiline">下单需填写非敏感需求。商家提示　${escapeHtml(p.prompt)}</p>` : ''}
${p.fields ? `<p>仅填写非敏感交付需求。${forwards ? '' : warning}</p><ul>${p.fields.map((f) =>
  `<li>${escapeHtml(f.label)}（${f.required ? '必填' : '可选'}）</li>`).join('')}</ul>` : ''}`
}

export function productPage(origin, shop, [p, ...others], help = '') {
  const copy = copyFor(shop)
  const details = [p.category || copy.category, status(p, shop, copy), copy.limit(p.maxQuantity)]
  if (digital[p.fulfillment]) details.push(copy.delivery(p), copy === english ? 'Buy separately' : '单独购买')
  return {
    ...productMetadata(origin, shop, p, others),
    body: `<main class="stack"><nav class="row"><a class="brand" href="${copy.home}">${brand(shop)}</a>${help}</nav>
<article class="split"><div class="stack summary">${cover(p, false)}
${p.group ? `<p class="category">${escapeHtml(p.group)}</p>` : ''}
<h1>${escapeHtml(label(p))}</h1>
${p.description ? `<p class="multiline description">${escapeHtml(p.description)}</p>` : ''}
${notice(shop)}
</div><section class="sheet stack purchase"><h2>${copy.purchase}</h2>
<p class="price">${escapeHtml(priceText(p, copy))}</p>
${saleInfo(p.sale, copy)}
<p>${details.filter(Boolean).map(escapeHtml).join(' · ')}</p>
${orderNote(shop, p)}
</section></article>${variants(shop, p, others)}</main>`,
  }
}

export function englishSummary(origin, shop, products) {
  if (!products.length) return ''
  const terms = shop.open
    ? paymentText(shop) + ' The store processes the order after final on-chain confirmation.'
    : english.warning
  const listings = products.map((p) => {
    const details = [
      p.group,
      facts(p, shop, english),
      english.limit(p.maxQuantity),
      digital[p.fulfillment] && 'Buy separately. Access your order for 7 days from the time you place it.',
      excerpt(p.seoDescription || p.description || ''),
    ]
    return `- [${safeText(label(p))}](${origin}${english.product(p)}) · ${safeText(details.filter(Boolean).join(' · '))}`
  })
  return `
## English catalogue

> ${safeText(terms)}

- [Store home](${origin}${english.home})
${listings.join('\n')}
`
}

export function sitemapPaths(products, extra = []) {
  return products.length ? ['/', ...products.map(path), ...extra] : []
}

export function sitemap(origin, products, extra = []) {
  const paths = sitemapPaths(products, extra)
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    paths.map((url) => '<url><loc>' + escapeHtml(origin + url) + '</loc></url>').join('') +
    '</urlset>'
  )
}

export function llms(origin, shop, products, help = '') {
  const terms = shop.open ? paymentText(shop) + '链上最终确认后按商品说明安排交付。' : '店铺已暂停接单。'
  const summary = [shop.headline, terms].filter(Boolean).join(' ')
  const listings = products.map((p) => {
    const details = [
      p.group, facts(p, shop), digital[p.fulfillment] && '单独购买，下单后 7 天内可查单',
      excerpt(p.seoDescription || p.description),
    ].filter(Boolean)
    return `- [${safeText(label(p))}](${origin}${path(p)}) · ${safeText(details.join(' · '))}`
  })
  return `# ${safeText(shop.name)}

> ${safeText(summary)}

## 商品

- [店铺首页](${origin}/)
${listings.join('\n')}${help}
`
}
