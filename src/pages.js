import { id, nowOf } from './basic.js'
import { storefront } from './catalog.js'

const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const line = (value) =>
  String(value)
    .replace(/[\s\u0000-\u001F]+/gu, ' ')
    .trim()
const seo = (s) =>
  JSON.stringify(s)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
function response(body, content, status = 200, privatePage = false, nonce = '') {
  const headers = {
    'content-type': content + '; charset=utf-8',
    'cache-control': privatePage ? 'private, no-store' : 'public, max-age=0, must-revalidate',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'microphone=(), camera=(), geolocation=(), payment=()',
    'content-security-policy': `default-src 'none'; script-src 'self' 'nonce-${nonce}'; connect-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
    ...(privatePage ? { 'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet' } : {}),
  }
  return new Response(body, { status, headers })
}
const plain = (content, status = 200, privatePage = false) =>
  response(content, 'text/plain', status, privatePage)
function html({
  title,
  description = '',
  canonical,
  body = '',
  schema,
  display,
  admin = false,
  quick = false,
  demo = false,
  status = 200,
}) {
  const nonce = id()
  const app = admin ? 'admin' : 'store'
  const head = `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/${app}/style.css">
${
  canonical
    ? `<link rel="canonical" href="${escapeHtml(canonical)}">
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(canonical)}">`
    : '<meta name="robots" content="noindex,nofollow,noarchive,nosnippet">'
}
${schema ? `<script id="store-schema" nonce="${nonce}" type="application/ld+json">${seo(schema)}</script>` : ''}
${display ? `<script id="store-data" nonce="${nonce}" type="application/json">${seo(display)}</script>` : ''}
</head>
<body>
<div id="app"${quick ? ' data-quick="1"' : ''}${demo ? ' data-demo="1"' : ''}>${body}</div>
<noscript>下单、取码及管理功能需要启用 JavaScript。</noscript>
<script type="module" src="/${app}/app.js"></script>
</body></html>`
  return response(head, 'text/html', status, !canonical, nonce)
}

function item(product, shop, origin) {
  const url = origin + '/p/' + product.id
  const available = shop.open && product.stock !== 0
  return {
    '@type': 'Product',
    name: product.name,
    description: product.description || product.name,
    sku: product.id,
    url,
    ...(product.category ? { category: product.category } : {}),
    offers: {
      '@type': 'Offer',
      url,
      price: product.price,
      priceCurrency: 'USDT',
      availability: 'https://schema.org/' + (available ? 'InStock' : 'OutOfStock'),
      seller: { '@type': 'Organization', name: shop.name },
    },
  }
}
function entry(product, shop) {
  return `<article><h2><a href="/p/${product.id}">${escapeHtml(product.name)}</a></h2>
  <p>${escapeHtml(product.category)} · ${product.price} USDT · ${shop.open ? (product.stock === 0 ? '售罄' : '可购买') : '暂停营业'}</p>
  <p>${escapeHtml(product.description)}</p></article>`
}
function displayData(ctx, path, shop, products) {
  const time = nowOf(ctx)
  if (!shop) return { path, time, shop: null, products: [] }
  const { name, headline, notice, support, open } = shop
  return {
    path,
    time,
    shop: { name, headline, notice, support, open },
    products: products.map(({ id, stock, maxQuantity, description }) => ({
      id,
      stock,
      maxQuantity,
      emptyDescription: !description,
    })),
  }
}
export async function page(ctx, path) {
  const { origin } = ctx
  if (path === '/admin' || path === '/admin/')
    return html({ title: '商家后台 · CloudShop', admin: true, quick: ctx.quick, demo: ctx.demo })
  if (path === '/orders' || /^\/order\/[a-z0-9_]{1,64}$/.test(path)) return html({ title: '我的订单' })
  if (path === '/robots.txt') {
    return plain(
      'User-agent: *\nAllow: /\nAllow: /p/\nDisallow: /admin\nDisallow: /api/\nDisallow: /orders\nDisallow: /order/\nSitemap: ' +
        origin +
        '/sitemap.xml\n',
    )
  }
  if (!['/', '/llms.txt', '/sitemap.xml'].includes(path) && !/^\/p\/[a-z0-9_]{1,64}$/.test(path))
    return plain('页面不存在', 404, true)
  const productId = path.startsWith('/p/') ? path.slice(3) : null
  const { shop, products } = await storefront(ctx, productId)
  const listed = shop && !ctx.demo && (!ctx.quick || products.length > 0)
  if (path === '/sitemap.xml') {
    const links = listed ? [origin + '/', ...products.map((p) => origin + '/p/' + p.id)] : []
    return response(
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        links.map((url) => '<url><loc>' + escapeHtml(url) + '</loc></url>').join('') +
        '</urlset>',
      'application/xml',
      200,
      !listed,
    )
  }
  if (path === '/llms.txt') {
    if (!listed) return plain('店铺暂无公开商品', 404, true)
    const safe = (s) => line(s).replace(/[\\[\]<>#*`]/g, ' ')
    return plain(`# ${safe(shop.name)}

> ${safe(shop.headline)} 数字商品使用 BSC 网络 USDT 结账，订单按有效期内最终确认的实收金额处理。

## 商品

${products.map((p) => `- [${safe(p.name)}](${origin}/p/${p.id}) · ${p.price} USDT · ${shop.open ? (p.stock === 0 ? '售罄' : '在售') : '暂停营业'}`).join('\n')}
`)
  }
  if (!shop)
    return html({
      title: '开设数字商店 · CloudShop',
      display: displayData(ctx, path, null, []),
      body: '<main><h1>商店尚未开张</h1><p><a href="/admin">开设店铺</a></p></main>',
    })
  const canonical = origin + path
  const text = `<h1><a href="/">${escapeHtml(shop.name)}</a></h1><p>${escapeHtml(shop.headline)}</p>`
  if (productId) {
    const product = products.find((p) => p.id === productId)
    if (!product)
      return html({
        title: '商品不可用',
        status: 404,
        display: displayData(ctx, path, shop, []),
        body: '<main>' + text + '<p>商品已下架或不存在</p></main>',
      })
    return html({
      title: product.name + ' · ' + shop.name,
      canonical,
      display: displayData(ctx, path, shop, [product]),
      description: line(product.name + ' · ' + product.price + ' USDT · ' + product.description).slice(
        0,
        180,
      ),
      schema: { '@context': 'https://schema.org', ...item(product, shop, origin) },
      body: '<main>' + text + entry(product, shop) + '</main>',
    })
  }
  return html({
    title: shop.name + (shop.headline ? ' · ' + line(shop.headline) : ' · 数字商店'),
    canonical: listed ? canonical : undefined,
    display: displayData(ctx, path, shop, products),
    description: line(shop.headline || shop.notice || shop.name + '的数字商品，支持 BSC USDT 结账。').slice(
      0,
      180,
    ),
    schema: {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: shop.name,
      itemListElement: products.map((p, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: item(p, shop, origin),
      })),
    },
    body:
      '<main>' +
      text +
      '<p>' +
      escapeHtml(shop.notice) +
      '</p>' +
      (ctx.quick && !products.length ? '<p><a href="/admin">店主管理</a></p>' : '') +
      products.map((p) => entry(p, shop)).join('') +
      '</main>',
  })
}
