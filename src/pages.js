import { categoryLinks, categoryPage, categoryText, liveCategories } from './categories.js'
import { englishCatalog } from './english.js'
import { redirectTarget } from './redirects.js'
import { id, nowOf } from './basic.js'
import { getShop, listProducts, storefront } from './catalog.js'
import { publicArticles } from './articles.js'
import { publicEnglishArticles } from './article-english.js'
import { catalogPage, englishSummary, escapeHtml, imageOf, llms, productPage, sitemap } from './search-catalog.js'
import { articlePage, helpLinks, helpPage, helpPaths, helpText } from './search-help.js'

const seo = (s) =>
  JSON.stringify(s)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
function response(body, content, status = 200, privatePage = false, nonce = '', allowMedia = false) {
  const media = allowMedia ? " media-src 'self' blob:;" : ''
  const headers = {
    'content-type': content + '; charset=utf-8',
    'cache-control': privatePage ? 'private, no-store' : 'public, max-age=0, must-revalidate',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'microphone=(), camera=(), geolocation=(), payment=()',
    'content-security-policy': `default-src 'none'; script-src 'self' 'nonce-${nonce}'; connect-src 'self'; style-src 'self'; img-src 'self' data:;${media} font-src 'self'; form-action 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
    ...(privatePage ? { 'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet' } : {}),
  }
  return new Response(body, { status, headers })
}
const plain = (content, status = 200, privatePage = false) =>
  response(content, 'text/plain', status, privatePage)

function socialImage(canonical, image) {
  if (!canonical || !image) return ''
  const url = escapeHtml(new URL(image.url, canonical).href)
  const alt = escapeHtml(image.alt)
  return `<meta property="og:image" content="${url}">
<meta property="og:image:alt" content="${alt}">
<meta name="twitter:image" content="${url}">
<meta name="twitter:image:alt" content="${alt}">`
}

function html({
  title,
  description = '',
  canonical,
  body = '',
  schema,
  display,
  shop = display?.shop,
  image,
  langPath = display?.path,
  bilingual = false,
  help = false,
  staticPage = false,
  admin = false,
  team = false,
  quick = false,
  demo = false,
  status = 200,
}) {
  const nonce = id()
  const app = admin ? 'admin' : 'store'
  const theme = !admin && ['paper', 'plum'].includes(shop?.theme) ? shop.theme : 'night'
  const type = { Product: 'product', Article: 'article' }[schema?.['@type']] || 'website'
  const en = !!langPath?.startsWith('/en/')
  const zhPath = en ? langPath.slice(3) : langPath
  const base = bilingual ? new URL(canonical).origin : ''
  const alternate = bilingual ? ['zh-Hans', 'en', 'x-default'].map((lang) =>
    `<link rel="alternate" hreflang="${lang}" href="${escapeHtml(base + (lang === 'en' ? '/en' : '') + zhPath)}">`).join('\n') : ''
  const language = bilingual
    ? `<a class="store-language" href="${escapeHtml(en ? zhPath : '/en' + zhPath)}" lang="${en ? 'zh-Hans' : 'en'}">${en ? '中文' : 'English'}</a>`
    : ''
  const head = `<!doctype html>
<html lang="${en ? 'en' : 'zh-Hans'}"${theme === 'night' ? '' : ` data-theme="${theme}"`}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="${theme === 'paper' ? 'light' : 'dark'}">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/${app}/style.css">
${
  canonical
    ? `<link rel="canonical" href="${escapeHtml(canonical)}">
${alternate}
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="${escapeHtml(shop.name)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(canonical)}">
${socialImage(canonical, image || imageOf(shop, true))}
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">`
    : '<meta name="robots" content="noindex,nofollow,noarchive,nosnippet">'
}
${canonical ? `<script id="store-schema" nonce="${nonce}" type="application/ld+json">${seo(schema)}</script>` : ''}
${display ? `<script id="store-data" nonce="${nonce}" type="application/json">${seo(display)}</script>` : ''}
</head>
<body>
<div id="app"${bilingual ? ' data-bilingual="1"' : ''}${quick ? ' data-quick="1"' : ''}${demo ? ' data-demo="1"' : ''}${help ? ' data-help="1"' : ''}>${typeof body === 'function' ? body(language) : language + body}</div>
${staticPage ? '' : `<noscript>${en ? 'Enable JavaScript to order, collect a delivery or manage the shop.' : '下单、查看交付内容及管理店铺需要启用 JavaScript。'}</noscript>
<script type="module" src="/${app}/${team ? 'team-portal' : 'app'}.js"></script>`}
</body></html>`
  return response(head, 'text/html', status, !canonical, nonce, !admin && !staticPage)
}

function displayData(ctx, path, shop, products) {
  const time = nowOf(ctx)
  if (!shop) return { path, time, shop: null, products: [] }
  const { name, headline, notice, support, open, paymentModeRequired } = shop
  const logo = imageOf(shop, true)
  return {
    path,
    time,
    shop: {
      name, headline, notice, support, open, paymentModeRequired,
      markets: shop.markets, theme: shop.theme, logo: logo?.url, logoAlt: logo?.alt,
    },
    products: products.map((p) => ({
      id: p.id,
      stock: p.stock,
      maxQuantity: p.maxQuantity,
      emptyDescription: !p.description,
      group: p.group,
      variant: p.variant,
      rank: p.rank,
      seoTitle: p.seoTitle,
      seoDescription: p.seoDescription,
      stockDisplay: p.stockDisplay,
      stockBand: p.stockBand,
      fulfillment: p.fulfillment,
      prompt: p.prompt,
      fields: path === '/p/' + p.id ? p.fields : undefined,
      ...(p.basket === true ? { basket: true } : {}),
      ...(imageOf(p) ? { image: p.image, imageAlt: p.imageAlt } : {}),
      version: p.version,
      ...(p.sale ? { sale: { regularPrice: p.sale.regularPrice, endsAt: p.sale.endsAt } } : {}),
      tiers: p.tiers?.map(({ quantity, price }) => ({ quantity, price })),
    })),
  }
}

async function categoryResponse(ctx, path, slug) {
  const missing = () => plain(path.startsWith('/en/') ? 'Page not found' : '页面不存在', 404, true)
  if (ctx.demo || slug.length > 64) return missing()
  const { shop, products } = await storefront(ctx, null, true)
  const pages = await liveCategories(ctx, shop, products, englishCatalog(shop, products), { slug })
  const entry = pages.find((item) => item.path === path)
  if (!entry) return missing()
  return html({
    ...categoryPage(ctx.origin, entry),
    shop: entry.shop,
    langPath: path,
    bilingual: pages.length === 2,
    canonical: ctx.origin + path,
    staticPage: true,
  })
}

async function helpResponse(ctx, path, slug) {
  const en = path.startsWith('/en/')
  const missing = () => plain(en ? 'Page not found' : '页面不存在', 404, true)
  if (ctx.demo) return missing()
  const store = await getShop(ctx)
  if (!store?.open) return missing()
  const articles = await (en ? publicEnglishArticles : publicArticles)(ctx, store, { slug })
  const entry = articles[0]
  if (!entry) return missing()
  const shop = en ? { ...store, locale: 'en' } : store
  let product
  if (slug && entry.productId) {
    const matches = await listProducts(ctx, false, entry.productId, en)
    product = en ? englishCatalog(store, matches).products[0] : matches[0]
    if (product?.id !== entry.productId) return missing()
  }
  const bilingual = en || (await publicEnglishArticles(ctx, store, { slug, limit: 1 })).length > 0
  return html({
    ...(slug ? articlePage(ctx.origin, shop, entry, product) : helpPage(ctx.origin, shop, articles)),
    shop,
    langPath: path,
    bilingual,
    canonical: ctx.origin + path,
    staticPage: true,
  })
}

export async function page(ctx, path) {
  const { origin } = ctx
  if (path === '/admin' || path === '/admin/')
    return html({
      title: '商家后台 · CloudShop',
      admin: true,
      quick: ctx.quick,
      demo: ctx.demo,
      body: ctx.quick
        ? '<main class="preload blank"><strong role="status">正在打开商家后台…</strong>' +
          '<p class="muted">首次发布可能需要几十秒。若仍未打开，请刷新页面，无需重复部署。</p>' +
          '<a class="button" href="/admin">重新打开后台</a></main>'
        : '',
    })
  if (path === '/team' || path === '/team/')
    return html({ title: '员工工作台 · CloudShop', admin: true, team: true, demo: ctx.demo })
  if (path === '/basket') return html({ title: '购物车', shop: ctx.db ? await getShop(ctx) : null })
  if (path === '/orders' || /^\/order\/[a-z0-9_]{1,64}$/.test(path)) return html({ title: '我的订单', shop: ctx.db ? await getShop(ctx) : null })
  if (path.startsWith('/buy/') || path.startsWith('/products/')) {
    const target = await redirectTarget(ctx, path)
    if (!target) return plain('页面不存在', 404, true)
    return new Response(null, {
      status: 301,
      headers: {
        location: target,
        'cache-control': 'private, no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      },
    })
  }
  if (path === '/robots.txt') {
    const rules =
      'User-agent: *\nAllow: /\nAllow: /p/\nAllow: /help/\n' +
      'Disallow: /admin\nDisallow: /team\nDisallow: /api/\nDisallow: /basket\nDisallow: /orders\nDisallow: /order/\n'
    return ctx.demo ? plain(rules, 200, true) : plain(rules + 'Sitemap: ' + origin + '/sitemap.xml\n')
  }
  const help = /^\/(?:en\/)?help\/([a-z0-9-]{1,64})?$/.exec(path)
  if (help) return helpResponse(ctx, path, help[1])
  const collection = /^\/(?:en\/)?c\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path)
  if (collection) return categoryResponse(ctx, path, collection[1])
  const en = path.startsWith('/en/')
  if (en && !/^\/en\/(?:p\/p_[a-f0-9]{32})?$/.test(path))
    return plain('Page not found', 404, true)
  const route = en ? path.slice(3) : path
  if (!['/', '/llms.txt', '/sitemap.xml'].includes(route) && !/^\/p\/[a-z0-9_]{1,64}$/.test(route))
    return plain('页面不存在', 404, true)
  const productId = route.startsWith('/p/') ? route.slice(3) : null
  const original = await storefront(ctx, productId, true)
  const source = ctx.demo ? [] : original.products
  const translated = englishCatalog(original.shop, source)
  const bilingual = !!translated.products.length && (!productId || translated.products[0].id === productId)
  if (en && !bilingual) return plain('Page not found', 404, true)
  const shop = en ? translated.shop : original.shop
  const products = en ? translated.products : source
  const listed = !!shop && products.length > 0
  const overview = path === '/sitemap.xml' || path === '/llms.txt'
  const limit = productId ? 1 : overview ? 200 : 3
  const articles = listed && !en ? await publicArticles(ctx, shop, { listed, limit }) : []
  const englishHelp = listed && (en || (overview && articles.length && translated.products.length))
    ? await publicEnglishArticles(ctx, shop, { limit })
    : []
  const pages = listed ? await liveCategories(ctx, original.shop, source, translated, {
    category: productId ? source[0]?.category : undefined,
    compact: path !== '/llms.txt',
  }) : []
  if (path === '/sitemap.xml') {
    const extra = [...helpPaths(articles), ...translated.paths, ...helpPaths(englishHelp, true), ...pages.map((p) => p.path)]
    return response(sitemap(origin, products, extra), 'application/xml', 200, !listed)
  }
  if (path === '/llms.txt') {
    if (!listed) return plain('店铺暂无公开商品', 404, true)
    return plain(llms(origin, shop, products, helpText(origin, articles)) +
      englishSummary(origin, translated.shop, translated.products) +
      helpText(origin, englishHelp, true) + categoryText(origin, pages))
  }
  if (!shop)
    return html({
      title: '开设数字商店 · CloudShop',
      display: displayData(ctx, path, null, []),
      body: '<main><h1>商店尚未开张</h1><p><a href="/admin">开设店铺</a></p></main>',
    })
  if (productId && products[0]?.id !== productId)
    return html({
      title: '商品不可用',
      status: 404,
      display: displayData(ctx, path, shop, []),
      body: `<main class="stack"><a href="/">${escapeHtml(shop.name)}</a><h1>商品已下架或不存在</h1></main>`,
    })
  if (ctx.quick && shop.paymentModeRequired)
    return html({
      title: '商店尚未开张 · CloudShop',
      quick: true,
      display: displayData(ctx, path, shop, []),
      body: '<main class="stack"><h1>商店尚未开张</h1><p>店主请进入后台认领店铺，备份管理钥匙并选择收款方案，再上架商品。</p>' +
        '<p><a class="btn primary" href="/admin">前往后台开店</a></p></main>',
    })
  const render = productId ? productPage : catalogPage
  const visibleHelp = en ? englishHelp : articles
  const result = render(origin, shop, products, helpLinks(visibleHelp, productId, en))
  return html({
    ...result,
    body: result.body + categoryLinks(pages, en),
    quick: !listed && ctx.quick,
    demo: ctx.demo,
    bilingual,
    help: visibleHelp.length > 0,
    image: productId ? imageOf(products[0]) : undefined,
    canonical: listed ? origin + path : undefined,
    display: displayData(ctx, path, shop, products),
  })
}
