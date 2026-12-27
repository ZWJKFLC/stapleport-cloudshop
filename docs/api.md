# CloudShop · 浏览器与 Worker 接口

同源 HTTPS，路径精确匹配。浏览器 POST 使用 `Content-Type: application/json` 和同源 Origin，不带查询参数，空参传 `{}`。JSON 顶层直接返回下列字段，`?` 表示可选。失败为非 2xx 与 `{error:'snake_case'}`，请按错误码提示用户。资源 ID 按原值传回。时间默认 UTC 毫秒，Telegram 另有说明。BSC USDT 用十进制字符串，下单金额最多 6 位小数，链上实收可有 18 位。服务端自行核定金额、收款地址、供货成本和履约结果。私有页面和响应禁止浏览器及 CDN 缓存。

## 店面与买家

公开页面有首页 `/`、商品 `/p/:id`、分类页 `/c/:slug`、对应英文页 `/en/`、`/en/p/:id`、`/en/c/:slug`、中英文文章目录 `/help/`、`/en/help/` 与正文 `/help/:slug`、`/en/help/:slug`。购物车 `/basket`、本机订单 `/orders`、单笔付款取货 `/order/:id`、店主后台 `/admin` 和成员工作台 `/team` 为私有页面。店面用 `<div id="app">`、`/store/app.js` 和 `/store/style.css`。首页和单品页可读取 Worker 嵌入并转义的公开数据。二维码组件 `/assets/qr.mjs` 仅编码该单收款地址。不要把凭证、卡密或买家填写的内容写进 URL、日志或埋点。

### 目录和规格

- `GET /api/shop` 返回 `{shop,products}`，未开店时 `shop:null`。店铺为 `{name,headline,notice,support,open,theme?,logo?,logoAlt?}`，`support` 为纯文本售后方式。`shop.theme` 省略时按默认深色 `night` 渲染，另有浅色 `paper` 和深色 `plum`。暂停新购时仍可查历史订单。`GET /api/shop?summary=1` 仅取店铺信息，`products` 为空数组。
- 商品为 `{id,name,description,category,price,stock,maxQuantity,version,group?,variant?,rank?,stockDisplay?,stockBand?,seoTitle?,seoDescription?,basket?,tiers?,sale?,fulfillment?,prompt?,fields?,image?,imageAlt?}`。同一 `group` 下各 `variant` 都有独立 ID、单价和库存。选择规格后按对应 ID 和版本下单。`stock:0` 表示当前不可买，`null` 可能是不限量或仅显示有货状态，不能据此推断可买件数。
- `price` 是下单时的有效零售单价。活动期间有 `sale:{regularPrice,endsAt}`，仅显示低于活动单价的数量阶梯。预告和已到期活动不公开。`quantity` 为 1 至 `maxQuantity` 的整数，自有自动发货商品最多 10 件，人工交付和上游供货每单 1 件。只把 `basket:true` 的商品合并结账。`fulfillment:'manual'` 表示人工交付，`prompt` 为单个问题，`fields` 为多项提问。

公开目录支持 `GET` 和 `HEAD`。`/robots.txt` 指示爬虫避开私有页面和 API。非演示店有上架商品时，`/sitemap.xml` 列出首页、上架商品、已发布的分类页和可见帮助页面，`/llms.txt` 提供公开商品摘要及帮助链接。售罄商品仍在目录中。暂停营业保留首页和商品，隐藏分类和帮助页面。演示店、未开店或无上架商品时，站点地图为空，`/llms.txt` 返回 404。

英文商品目录 `/en/` 和 `/en/p/商品ID` 仅列出已上架且通过店主复核并启用的自动交付译文。不存在、未发布、已停用、下架、待复核和演示店均返回不可索引的 404。两种语言的页面使用各自的规范网址，`hreflang` 互指 `zh-Hans` 和 `en`，`x-default` 为中文页。英文公开链接进入站点地图及公开摘要。默认 `/api/shop` 仍使用原文。

帮助目录为 `CollectionPage`，正文为 `Article`。二者按语言生成独立的规范链接，正文可附同语言、同规格的在售商品。原文与英文版使用同一 `slug`。店铺未营业、演示店、文章不公开或该语言无符合条件的商品，返回禁止索引的 404。各语言的首页展示最多三篇最新公开文章。目录、站点地图与公开摘要列出该语言全部可见文章。

分类页 `/c/slug` 和 `/en/c/slug` 为服务端渲染的 `CollectionPage`，含 `ItemList` 和面包屑。按商品原分类精确匹配。要求店铺营业、已发布分类页且有对应语言的上架商品。英文还要求已填英文标题和说明。其他情况返回不可索引的 404。只为可见的语言版本生成互指链接、站点地图和公开摘要。

迁店后 `GET` 或 `HEAD` 访问已启用的旧商品路径，目标仍上架则返回 `301` 和相对 `Location: /p/商品ID`，丢弃查询参数。无规则、目标下架或演示店返回不可索引的 404。旧链接不进入站点地图。

### 试算和下单

`POST /api/quote` 试算，不占库存或券次，也不保证上游最终可供货。`POST /api/orders` 用同一组商品字段创建订单，返回 `{order}`。在 Telegram 内置浏览器遇到 `403 open_in_browser` 时，请切换系统浏览器后再试算、下单、刷新或领取会员码。

| 购买方式 | 请求字段 | 下单时的要求 |
| --- | --- | --- |
| 单品或同一规格多件 | `{productId,price,quantity,version?,coupon?}` | 传页面上的基础单价和最新版本。用会员码时必须加 `expectedAmount`，其余单品建议加。人工交付且 `prompt` 非空时必须加 `answer`，纯文本 1–240 字。有 `fields` 时提交当前 `version` 和 `answers`。其余情况省略回答。 |
| 多商品购物车 | `{productId:'p_basket',items:[{productId,quantity,price,version}],coupon?}` | 2–10 个不同商品 ID，合计最多 10 件。下单必须加 `expectedAmount`。不传顶层 `price`、`quantity`、`version`、`answer` 或 `answers`。 |

人工交付的回答只随下单提交。`answers` 是与 `fields` 等长同序的字符串数组，选填留空传 `""`。单行最多 80 字，多行最多 240 字，下拉选择须匹配原选项。请勿收集账号凭据、私钥或其他敏感资料。缺字段、同时传两种答案、非法选项等返回 `400 invalid_answer`。改表单会更新商品版本，旧页面新购返回 `409 price_changed`。原凭证重试必须保留原答案和原版本。

试算直接返回 `{amount,discount,tierDiscount,couponDiscount,unitPrice,items?}`。先按各商品件数算阶梯价，再对小计应用 `coupon` 中的一张优惠券或一个会员码，减免额均计入 `couponDiscount`。会员码仅适用于本店自有商品，含人工交付和购物车，不适用于上游供货或预存单。单品 `unitPrice` 是阶梯单价。购物车 `unitPrice` 是应用 `coupon` 前的整篮小计，`items` 各行 `{productId,name,variant,quantity,price,amount}` 的 `amount` 也是应用前的小计。

顶层 `amount` 是原价合计减去 `discount` 后的最终应付。试算无需传 `expectedAmount`。买家确认后，下单时将顶层 `amount` 原样传给 `expectedAmount`，必填时缺失返回 `400 bad_request`。金额不符返回 `409 price_changed`，预留库存时会员比例有变也可能返回 `409 invalid_coupon`。请重新试算并让买家确认。

例如一款商品基础单价 `"7.2"`，满两件单价 `"6.5"`。购两件再加一件 `"3.4"` 的商品，原价合计 `"17.8"`，阶梯优惠 `"1.4"`。再用减 10% 的全店券，券减 `"1.64"`，总优惠 `"3.04"`，整单支付 `"14.76"`。

推广链接用 `/#ref=<渠道ID>` 或 `/p/:id#ref=<渠道ID>`。店面读取片段中 `r_` 加 32 位小写十六进制字符的 ID，移除片段，用 `sessionStorage` 在本标签页保留最近一次格式正确的来源，最长 24 小时。买家可在页脚清除。仅在 `POST /api/orders` 的顶层传可选 `referral`，单品和购物车通用。下单时只记录已启用的渠道，忽略无效来源。重试不能增改原单来源，来源不影响价格和付款。

创建前在浏览器本地用安全随机数生成 `wc_` 加 64 个小写十六进制字符的凭证，先持久化，再用 `Authorization: Bearer <凭证>` 发送。后续所有买家单笔接口使用同一凭证，无须传订单号。原凭证和原请求重试复用同一单，改变商品、顺序、金额、券或交付信息可能返回 `409 conflict`。响应丢失或结果不确定时先用 `GET /api/order` 恢复，明确新购才换凭证。

创建时重新校验价格、数量、库存和优惠，同一笔订单占用卡密或人工名额及券次，未付款过期后释放。遇到 `price_changed`、`quantity_limit`、`basket_unavailable`、`out_of_stock`、`invalid_coupon`、`invalid_answer` 时检查相应字段并重新确认。暂停或上游异常可能返回 `shop_paused`、`supplier_unavailable`、`payment_unavailable`。遇到 `429 rate_limited` 请退避。

### 取货和恢复

- `GET /api/order` 返回 `{order}`，含 `{id,productId,name,price,quantity,amount,discount,state,createdAt,expiresAt,address,received,tx,codes,ticket,accessUntil,support}`。按商品和优惠附 `group`、`variant`、`unitPrice`、`tierDiscount`、`couponDiscount` 等。`received` 为已核实总额，`tx` 可空，指归集交易。付款截止看 `expiresAt`，取回截止看 `accessUntil`，后者从下单起算 7 天。
- `state` 取 `creating`、`pending`、`partial`、`confirming`、`paid`、`procuring`、`delivered`、`expired` 或 `review`。仅在 `pending`、尚未收款、未到期且有 `address` 时展示付款二维码。按 `amount` 一次支付，部分到账后停止全额付款指引。链上足额核收后即可自动发货、等待店主交付或采购，无需先归集。`paid` 仍可能在等待人工交付，`review` 需店主核对。
- 自动发货的 `codes` 为字符串数组，交付前为空。私有 `instructions` 随交付显示，内容取自下单快照。人工订单附 `fulfillment:'manual'` 和适用的 `prompt`、`answer` 或按原问题顺序排列的 `answers:[{label,value}]`，交付后读 `delivery`，`codes` 仍为空。
- 购物车在买家订单中用 `productId:'p_basket'`、`quantity:1`、`price` 表示一整篮及原价合计。逐项件数取 `items[].quantity`。各项在试算字段外另有 `codes`，交付后可有 `instructions`。顶层 `codes` 是各行卡密合并结果，展示时只取一处。
- `POST /api/order/refresh` 主动核验，返回 `{order}`。可见标签页对非终态订单每 12–20 秒刷新一次，失败退避。后台可独立核验。`POST /api/order/ticket` 输入 `{body}`，纯文本 1–800 字，创建、追问或重开，返回 `{order}`。`ticket` 为 null 或 `{status:'open'|'replied'|'closed',messages:[{role:'buyer'|'merchant'|'system',body,createdAt}]}`。
- 启用会员折扣后，本店自有订单已核收且已交付时，`order` 另含 `loyalty:true`。在取回期内用原订单凭证向 `POST /api/order/loyalty` 提交空对象 `{}`，直接返回 `{code,name,percent}`。重复领取返回同一会员码和当前等级。用会员码购买的订单沿用原码。未启用或尚未满足条件返回 `409 loyalty_unavailable`。会员码只用于折扣，不能用来取货，请勿放进 URL 或日志。

换设备前可在浏览器导出单笔加密恢复文件 `cloudshop-order.json`。文件保存店铺来源、订单标识、凭证与时间，不含卡密或交付正文。口令至少 12 个字符，请与文件分开保管。回到同一来源的 `/orders` 或对应 `/order/:id`，浏览器本地解密，用原凭证请求 `GET /api/order`，核对订单后再保存。文件和口令不上传，导入不会延长有效期。凭证无效或过期返回 `404 not_found`。仅有订单号无法取货，遗失凭证和备份时请凭订单及转账记录联系商家。

## 商家

`/admin` 页面用 `<div id="app">`，快捷版额外设置 `data-quick="1"`，只读版还有 `data-demo="1"`。页面引用 `/admin/app.js` ES module 和 `/admin/style.css`。后台 UI 自行切换栏目，可用 hash。本节路径均以 `/api/admin` 开头。登录不依赖 Telegram。店主会话用 `__Host-shop-session`，有效期 12 小时，Cookie 设置 `Secure`、`HttpOnly` 和 `SameSite=Strict`。401 回登录。除 `GET /activation`、`POST /activate` 和 `POST /login` 外，`/api/admin` 接口都要求店主会话，包括查看设置、预览目录和导出 CSV。写操作成功返回 `{ok:true}` 及注明的数据，请刷新面板。`/appearance`、`/discovery`、`/loyalty` 和 `/referrals` 均不接受查询参数。

- `GET /activation` 返回 `{stage,wallet?}`。新店待认领为 `claim`，已认领为 `active`，手动版为 `manual`。仅新店部署时在收款地址前明确填写 `eoa:` 且仍可认领时出现 `wallet:true`。不提供认领码、地址、密钥或 Bot 信息。
- `POST /activate` 输入 `{code}`，使用 Cloudflare 账号在 [ShopStore 的 Data Studio](quick.md) 取得的 `claim_` 认领码。按原值原子消费，成功仅返回一次 `{ok:true,key}`，需另行登录。错误或已使用返回 403 `invalid_activation`。演示模式只允许认领、登录、退出三个写接口。
- `POST /wallet/challenge` 输入 `{address}`，要求 `wallet:true` 和同源 HTTPS 浏览器，返回 `{ok:true,message,expires}` 并设置 5 分钟的 `__Host-shop-wallet` Cookie。商家核对域名、地址、BSC 56 与用途后用该 EOA 签署登录消息。`POST /wallet/claim` 用同一浏览器传 `{address,signature}`，65 字节十六进制签名带 `0x` 前缀，返回与 `/activate` 相同的管理钥匙。错户、签名错误或过期返回 403。两种入口只能成功一次。重发认领码后只使用 Data Studio。不会发起链上交易。见[快捷开店](quick.md)。
- `POST /login` 输入 `{key}`，为 `admin_` 加 64 个小写十六进制字符。快捷版认领获取，手动版用原 `SHOP_KEY` 在本地派生，仅供管理登录和敏感操作确认。使用店铺密钥或钱包私钥都无法登录。缺少服务端配置返回 503 `setup_required`，登录成功 `{ok:true}`。退出 `POST /logout`。
- `POST /checks` 提交 `{}`，检查已保存的方案。返回 `{ok:true,mode,treasury,checkedAt,lastRunAt,schedule,chain,service}`。`ok` 表示自检请求已处理，各项独立判定。`chain` 为 `{ok:true,block,time}` 或 `{ok:false}`。官方方案下 `service` 为 `ok` 或 `failed`，其他方案为 `unused`。`lastRunAt` 为定时任务最近一次完成记录或 `null`，`schedule` 为 `recent`（10 分钟内）、`stale` 或 `missing`。不建单、不触发归集、不接收指定 RPC 地址。
- `GET /dashboard` 返回 `{shop,products,suppliers,coupons,dealers,stats,orders,rpcConfigured}`。未创建时 `shop:null`。店铺另含 `treasury` 和 `paymentMode`。`orders` 为最近 60 笔摘要。`stats` 为 `{sales,delivered,pending,review,manual,openTickets,unswept}`，`sales` 是已核收零售订单优惠后应付合计，未扣成本和链上费用。`manual` 是已核收待人工交付数。`unswept` 还包括预存款。
- `POST /shop` 创建或更改 `{name,treasury,headline,notice,support,open,firstProduct?,paymentMode?}`。首次需填店名和非零 EVM 地址，首次可同时传入一款自有库存商品 firstProduct，格式同下。已创建店铺的地址不会因普通编辑改变，换址使用 `POST /treasury` 单独输入 `{treasury,key}`，不影响已创建订单。可选 hosted、direct、delegated，默认 hosted，delegated 需店主为 Worker 配置只读网关 SHOP_RPC_URL。渠道与国库写入订单快照，后续改设置只影响新单。字段上限 48/80/400/160 字符（name/headline/notice/support）。

### 店面主题和公开目录

- `GET /appearance` 返回 `{theme,version}`，初始为 `{theme:'night',version:0}`。`POST /appearance` 提交 `{theme,version}`，主题限 `night`、`paper`、`plum`。成功返回 `{ok:true,version}`，版本加一。过期版本返回 `409 conflict`。主题独立于 `POST /shop` 保存，适用于店面、帮助、购物车和买家订单页，后台和成员工作台不变。
- `GET /english` 返回 `{items:[{id,version,productVersion,enabled,stale,name,description,category,variant,seoTitle,seoDescription}]}`，只列已保存的译文。商品版本使用 `dashboard.products[].version`，译文版本来自这里，初次为 0。改原文名称、分类、说明、规格或规格组会把已有译文标作 `stale:true`，待复核期间不公开。
- `POST /english` 提交一项，去掉只读字段 `stale`，其余 10 项全部必传。布尔值 `enabled` 控制是否启用。名称和说明分别 1–80、1–800 字，说明至少含一个英文字母。分类和规格各最多 32 字，只有原商品有规格时必须填英文规格。标题和摘要分别最多 80、180 字。选填字段传空串。保存后清除待复核状态，更新商品版本并返回 `{ok:true,version}`。版本冲突、人工交付或规格不匹配返回 `409 conflict`，格式错误返回 400。
- `GET /categories` 返回 `{items:[{slug,category,title,description,enTitle,enDescription,rank,published,version,count,englishCount}],availability:[{category,count,englishCount}]}`。`availability` 覆盖商品中所有非空分类，供新建和改绑时预览。两个计数分别为分类中的上架商品数和可公开的英文商品数。按排序值从高到低、同值按路径升序。最多保存 50 个分类页，含草稿。
- `POST /categories` 提交上面一项，去掉两个只读计数。每个现有分类只能绑定一个页面。路径名 `slug` 为 1–64 个小写字母、数字及分隔用的单个连字符，保存后固定。标题 1–80 字、说明 1–800 字。英文两项可同时传空串。`rank` 为 0–9999 的整数，`published` 为布尔值。新增传 `version:0`，编辑传现有版本。成功返回 `{ok:true,slug,version}`。表单无效返回 `400 invalid_category`，重复分类、版本过期或分类不存在返回 `409 conflict`，超过上限返回 `409 shop_limit`。失效页面可关闭或另选分类。
- `GET /discovery` 只读本店公开目录，返回 `{open,demo,counts,checks,pages}`。`counts` 含 `products`、`articles` 和站点地图中的网址数 `sitemap`，有英文商品时另含 `english` 商品数，有公开英文文章时另含 `englishArticles`，有公开分类页时另含 `categories` 页面数，同一分类的两个语言版本计两页。`checks` 各项为 `{code,level}`，`blocker` 包括 `demo`、`unconfigured`、`paused`、`no_products`，`suggestion` 包括 `no_help`。
- `pages` 按站点地图顺序返回 `{kind,name,path,canonical,title,description,schema,image?,suggestions}`。`kind` 为 `home`、`product`、`help`、`article`、`en_home`、`en_product`、`en_help`、`en_article`、`category` 或 `en_category`。`schema` 为结构化数据摘要，`image` 为 `{url,alt}`。页面建议有 `headline`、`logo`、`description`、`cover` 和 `duplicate_title`。预览只检查本店数据，不查询搜索引擎收录状态。

- `GET /redirects` 返回 `{rules:[{path,productId,enabled,version}]}`，最多 400 个路径，停用仍计入。只接受 `/buy/正整数`（不带前导零，最长 20 位）和 `/products/slug`。slug 解码一次，按 NFC 规范化，首位为字母或数字，后续可含组合标记及 `._-`，总长 1–96 个码点。请只提交路径，不传协议、域名、尾斜线、查询参数或片段。
- `POST /redirects` 提交上面的一条规则，新增传 `version:0`，同路径编辑传当前版本。成功返回 `{ok:true,version}`。启用要求商品已上架。路径重复、商品状态不允许或版本冲突返回 409。无法改名或删除，先停用再新增。见[旧商品链接](migration.md#旧商品链接)。
- `POST /redirects/bulk` 传 `{rules:[{path,productId,enabled,version}]}`，只提交变化的规则。每次 1–400 条，JSON 不超过 256 KiB，先在浏览器规范化路径。重复路径返回 `400 bad_request`。商品、状态或旧版本冲突返回 `409 conflict`，超过全店上限返回 `409 shop_limit`。一次全部生效或全部回滚，成功为 `{ok:true,updated}`。响应中断时先重读规则，避免再次修改已保存的记录。

### 商品和库存

面板 `products` 含下架商品与实际库存，增加 `{active,source:'local'|'dujiao'|'peer',supplierId,cost,currency,wholesale,held,sold,updatedAt,hasInstructions?,migrationSku?,sale?}`。`local` 包括本店自动发货与人工交付。供货商品另有 `upstreamId`、`skuId`、`stockCheckedAt` 和 `stockIssue`。列表最多 200 款，`rank` 高的优先展示。

管理面板的 `price` 始终是基础单价，`sale` 见下方活动规则。`hasInstructions:true` 表示存在私有说明。店主在编辑该款时调用 `GET /products/:id/instructions`，得到 `{version,instructions}`。无说明返回空串。版本与面板不同时先刷新，读取失败不得覆盖说明。编辑时省略 `instructions` 保留原说明，空串清除。旧订单保留下单快照。

`POST /product` 新建或更改 `{id?,version?,name,description,category,price,active,wholesale?,codes?}`，返回 `{ok:true,id,added}`。名称 1–80 字，说明最多 800 字，分类最多 32 字，零售价 1–1000000 USDT。编辑时带齐基础资料和上下架状态，建议传上次读取的 `products[].version`。版本冲突返回 `409 conflict`，同次提交的卡密也不会入库。成功或冲突后都应重读面板获取最新版本。修改人工名额仍要单独核对 `expectedStock`。`wholesale` 为本店向下游开放的单件 USDT 价格，省略或留空关闭，仅自有自动发货商品可设置。以下扩展字段编辑时省略保留原值。

| 可选字段 | 规则 |
| --- | --- |
| `group`、`variant` | 规格组最多 48 字，规格名最多 32 字，均为单行，一起填或一起传空串清除。同组规格名须唯一，下架仍占名，冲突返回 `variant_conflict`。 |
| `rank`、`maxQuantity`、`stockDisplay` | 排序值 0–9999。限购按单个商品计算。库存展示默认 `exact`，还可用 `status` 显示可售状态、`range` 分档或 `hidden` 仅显示售罄。后三者在公开零售接口的 `stock` 仅返回 `null` 或 `0`。有实际正库存且分档时，`stockBand` 为 `low`（1–5）、`medium`（6–20）或 `high`（21 以上）。 |
| `seoTitle`、`seoDescription`、`instructions` | 前两项单行，最多 80、180 字。最后一项为加密保存的私有使用说明，最多 2000 字。 |
| `fulfillment` | 新建时默认 `auto`，也可选 `manual`，建成后不能切换。人工商品不传卡密、批发价或阶梯价。 |
| `prompt`、`capacity`、`expectedStock` | 仅人工交付可用。单问题模式提示语最多 80 字，留空无需买家回答。`capacity` 是剩余名额，0–999999，`null` 表示不限，新建默认不限。更改名额须传上次读到的 `expectedStock`，包括 `null`。并发变化返回 `409 conflict`。 |
| `fields` | 仅人工交付，最多 5 项。每项 `{label,type,required,options?}`。`label` 为单行 1–48 字，`type` 选 `text`、`textarea` 或 `select`，`required` 为布尔值。只有 `select` 要求 2–10 个 `options`，每项单行 1–32 字。标题和同一问题内的选项去首尾空白后按 NFC 去重。提交多问题时同时传 `prompt:''`，改回单问题传 `fields:[]`。无效定义返回 `400 invalid_fields`。 |

- `POST /stock` 输入 `{id,codes}` 为自有自动发货商品补货，返回 `{ok:true,id,added}`。每次 1–25 条，单条 1–500 字且不换行，全店重复卡密跳过。`/product` 的 `codes` 适用相同格式，可省略。
- `POST /migration` 按[表格迁店流程](migration.md)分批传入 `{sku,name,category,description,price,codes}`。SKU 区分大小写，由 1–48 个英文字母、数字、`.`、`_` 或 `-` 组成。每批 1–25 条卡密。返回 `{ok:true,id,added,created}`。新建为下架，续传核对商品字段且不改现有上架状态。相同 SKU 资料冲突时返回 409。
- `GET /inventory?product=...&state=...&cursor=...` 返回 `{batches,next}`，批次含 `{id,productId,name,variant,createdAt,total,free,held,sent,disabled}`。可按商品、状态筛选。加 `batch` 正整数查指定批次，返回 `{batch,items,next}`，每项为 `{seq,state,orderId?,wholesaleId?}`。每页最多 20 条。`free`、`held`、`sent`、`disabled` 分别表示可售、占用、已发、停用。
- `POST /inventory/lookup` 输入 `{code}` 精确查单条卡密，返回 `{ok:true,match}`。未命中为 null，命中只含批次、商品及状态等信息，不回显卡密。
- `POST /inventory/disable` 和 `POST /inventory/restore` 输入 `{productId,batch,seq}` 操作一条，或 `{productId,batch,all:true}` 作用于跨页整批。只允许可售与停用互转，跳过已占用或已发项。返回 `{ok:true,changed}`，无可改项返回 409。

### 批量编辑商品

`POST /products/bulk` 提交 `{action,items:[{id,version}],category?,stockDisplay?}`。每批 1–50 个不同的商品 ID，逐项必传面板版本。成功返回 `{ok:true,updated}`，`updated` 为更新数量。商品不存在、版本变化或任一项不符合操作条件时整批不改，返回 `409 conflict`。不要附加其他字段。

| `action` | 条件和补充字段 |
| --- | --- |
| `publish` | 只上架已下架、库存为正或不限量且无 `stockIssue` 的商品。 |
| `unpublish` | 只下架已上架商品。 |
| `stockDisplay` | 顶层必传 `stockDisplay`，可用模式同商品编辑。可跨来源，保留限购、规格、私有说明和搜索资料。 |
| `category` | 顶层必传 `category`，单行最多 32 字，空串清除分类。 |
| `price` | 仅限 `source:'local'`，含人工商品。每项传 `{id,version,price}`，`price` 为新的零售价，范围同 `POST /product`。批发价和已创建订单不变。 |

### 阶梯价和优惠券

- `POST /sale` 提交 `{productId,version,sale:{price,startsAt,endsAt}}`，取消传 `sale:null`。从面板取产品版本，过时返回 `409 conflict`，成功返回 `{ok:true}` 并更新商品版本。每款自有商品（含人工）最多保留一个活动。售价至少 1 USDT，严格低于基础价。起止为毫秒整数，开始可早于当前，结束必须晚于开始和当前，最高 `253402300799999`。生效含起点、不含终点。店主面板可查看未来和已到期的规则。取消或变更基础价会停用规则。
- 单品与购物车每行以建单时的活动单价或常规单价作为 `price`，数量阶梯只在更低时适用。再从小计扣除优惠券或会员优惠。订单和报表的 `tierDiscount` 不包含常规价与活动价的差额。活动自然开始和结束不改变商品版本，仍要传当前价格，遇到 `price_changed` 重新报价。

- `POST /tiers` 输入 `{productId,tiers:[{quantity,price}]}` 整组替换，空数组清空。只支持自有自动发货商品，每款最多 9 档。件数从 2 到 `maxQuantity` 严格递增，单价从基础价起严格递减，每档起购总额至少 1 USDT。按同一规格满足的最高门槛给全部件数计价。降低基础价或限购数时不再适用的档位会停用。
- `POST /coupon` 输入 `{code,limit,active?,discount?,percent?,minimum?,productId?,startsAt?,endsAt?}`。券码转大写，3–24 位字母、数字、`-` 或 `_`。总次数 `limit` 为 1–999999，不得低于面板 `used`，其中包含待付款占用。固定减免 `discount` 和减免百分比 `percent` 二选一。前者至少 `"0.000001"` USDT，后者为 `"0.01"` 至 `"99.99"`，例如 `"10"` 减 10%，减免额向下取至 6 位小数。
- `minimum` 按阶梯价后小计判断，生效区间含 `startsAt`、不含 `endsAt`。省略 `productId` 适用全店，指定后只适用该款单品。购物车可用全店券或会员码。优惠后应付至少 1 USDT。
- `VIP-` 加 20 位大写十六进制字符的格式保留给会员码，不能新建同格式的普通券。已有同格式的普通券仍按原券处理。面板 `coupons` 只列普通券，会员码不占普通券的 500 个名额。

### 会员折扣

- `GET /loyalty` 返回 `{active,version,levels,issued,repeatOrders}`。初始关闭，版本为 0，等级为空。`issued` 为已发会员码数，`repeatOrders` 为用会员码并已交付的订单数。演示店不开放此接口。
- `POST /loyalty` 提交 `{active,version,levels:[{name,minimum,percent}]}` 整组替换，关闭时也要传入 1–5 档。每档名称单行 1–32 字，不得重复。首档累计消费门槛 `minimum` 固定为 `"1"`，最高 `"10000000"` USDT。减免百分比 `percent` 用 `"0.01"` 至 `"99.99"` 的字符串，最多两位小数，`"5"` 表示减 5%。门槛与减免比例均须逐档严格递增。成功返回 `{ok:true,version}`，版本加一，旧版本返回 `409 conflict`。
- 首次领码用该笔已交付订单的优惠后应付作为初始累计额，普通券订单也可领取。此后只有使用该码的订单在核收并交付后才逐单累加一次，累计上限 10000000 USDT。试算按当前满足的最高等级减免，减免额向下取至 6 位小数。关闭后停止领码和新单使用。已创建订单保留原折扣，交付后照常累计。

### 订单、工单和人工交付

- `GET /orders?filter=all|tickets|review|pending|manual&cursor=...&q=...` 返回 `{orders,next}`，每页最多 60 笔，`q` 精确匹配订单号。`manual` 筛出已核收待人工交付，`pending` 还包括创建中、部分付款、确认中、已核收和采购中的订单。翻页时将 `next` 原样作为 `cursor`，保留筛选条件。
- 摘要含 `{id,name,quantity,amount,received,state,createdAt,ticketStatus,source,settlement,fulfillment?,variant?,deliveryExpired?}`，购物车 `quantity` 为总件数。`settlement` 取 `unpaid`、`unswept`、`partial`、`swept`，与履约状态分开判断。
- `GET /orders/:id` 返回 `{order}`，除摘要还含 `{price,discount,treasury,tx,net,reason,expiresAt,address,ticket,remoteId,cost,currency,canDeliver,paymentMode,accepted,swept,block,blockHash,supplierId,dealerId}` 等。购物车另有 `items`，人工订单核收后可读买家 `answer` 或 `answers`。不返回买家凭证、卡密或交付正文。
- `POST /orders/:id/ticket` 输入 `{body}` 回复，或 `{close:true}` 关闭，`ticketExpired:true` 时只能关闭。`POST /orders/:id/refresh` 补查付款、归集或已知采购单，不重复采购。
- `POST /orders/:id/deliver` 仅限 `canDeliver:true`，需店主会话及管理钥匙二次确认。本店人工订单已核收且处于 `paid` 时提交 `{content,key}`，正文 1–2000 字。上游采购单已核收但处于 `review` 时，须先查清上游扣款和履约情况，再提交 `{code,key}` 补发单条 1–500 字的卡密。交付一次即生效，冲突时重读原单。下单满 7 天后无法再发，见 `deliveryExpired` 或 `delivery_expired`。

### 销售报表和导出

- `GET /costs` 只返回自有商品，含人工交付。响应为 `{items:[{id,name,category,group,variant,price,unitCost,version,productVersion}]}`。常规零售价和单位成本为 USDT 字符串。未录入的成本为 `null`，成本版本初始为 0。
- `POST /costs` 提交 `{items:[{id,version,productVersion,unitCost}]}`，每批 1–50 款，不重复。单位成本从 `"0"` 到 `"1000000"`，最多 6 位小数，清空用 `null`。只更新成本版本。任一商品或成本版本冲突均返回 `409 conflict`，全批不改。成功返回 `{ok:true,updated}`。变动只影响之后创建的订单，不回填旧订单。

`GET /reports` 和 `GET /reports/orders.csv` 支持 `from`、`to`、`product`、`status`、`cursor`。日期用 `YYYY-MM-DD`，按订单创建时间和 UTC+8 自然日筛选，含首尾两天，默认最近 30 天，最多 366 天。`status` 可取订单状态、`all`、`verified` 或 `manual`。按券筛选用请求头 `X-Report-Coupon`，不要把券码放进 URL。只统计零售订单，按商品 ID 筛选命中购物车时保留整单。

- 两个接口筛选会员折扣单都只用请求头 `X-Report-Coupon: @VIP`。不接受会员码、内部标识或 `coupon` 查询参数，普通券 `VIP` 仍单独统计。JSON 的 `coupons[].code` 和 `orders[].coupon` 统一用 `@VIP` 表示会员折扣，按该组筛选时 `couponFilter` 也为 `@VIP`。CSV 对应列写“会员折扣”，不展示会员码。
- JSON 返回 `{filters,couponFilter,totals,trend,products,coupons,cartOrders,channels,profit,orders,offset,previous,next}`。`orders` 每页 30 笔，汇总覆盖全部匹配订单。匹配超过 5000 笔返回 `422 report_limit`，可缩小范围或分批导出。
- `channels` 每项 `{mode,orders,issued,verified,delivered,sales}`，按建单时的收款模式计下单、分配地址、核收、交付笔数及核收成交额。分母受所有筛选条件影响。
- `profit` 含 `{delivered,covered,missing,foreign,sales,cost,gross,commission,afterCommission,products}`。已交付单中整单成本均为已知 USDT 的笔数是 `covered`，缺成本或外币供应商报价分别进 `missing` 和 `foreign`。以下金额只计覆盖订单。毛利为折后销售额减去单件成本快照乘以件数。佣金按当时的费率逐单向下取整至 6 位，扣后金额仍未扣链费。分款 `products` 各项为 `{productId,name,variant,quantity,sales,cost,gross}`。支持负毛利，金额用最多 18 位小数的字符串表达。
- `totals.orders` 含未核收单，`verified` 为已核收笔数，`quantity` 为已核收件数。`sales` 按已核收的优惠后应付累计，含待人工交付单。`received` 累计观察到的实收，含尚未核收的款项。`discount` 和 `swept` 只累计已核收单。`net` 只加总可单独证明的净额，无记录为 null，覆盖笔数看 `netOrders`。`quotedCosts` 按原币汇总成本快照，不能直接当利润。
- 购物车明细顶层 `productId` 和 `price` 为 null。`lines` 各行有 `{productId,name,variant,quantity,price,tierDiscount,subtotal,couponDiscount,amount}`。`subtotal` 为阶梯价后小计。优惠券或会员减免按各行小计占比分摊，向下取至 6 位小数，余数按行序每行补 `"0.000001"`。前述示例两行的 `amount` 分别为 `"11.7"` 和 `"3.06"`。核对单品销售额看该行或 `products`，不要把各商品订单数相加当总订单数。
- CSV 为带 BOM 的 UTF-8，每行一单，购物车明细放入 JSON 列。每次最多 500 单。`X-Report-Rows` 为本页行数，若响应带 `X-Report-Next`，作为下一次的 `cursor`，并保留原筛选和请求头。

### 推广渠道和佣金估算

- `GET /referrals` 返回 `{sources}`，每项为 `{id,name,active,percent,version,createdAt,orders,delivered,amount,estimate}`。用 `id` 生成店面推广链接。店面目录和买家订单不返回渠道信息。
- `POST /referrals` 新建传 `{name,active,percent}`，修改时另传 `{id,version}`。名称单行 1–48 字，去除首尾空白后唯一，英文字母不区分大小写。`percent` 为 `"0"` 至 `"99.99"` 的字符串，最多两位小数，`"0"` 表示只跟踪订单。成功返回 `{ok:true,id,version}`，版本从 1 起，每次加一。旧版本返回 `409 conflict`。含停用渠道最多 100 个，超出返回 `409 shop_limit`。
- `orders` 包含该渠道的全部零售订单，含待付款和已过期单，购物车按一单计，预存单不计。`delivered`、`amount`、`estimate` 只统计已核收且已交付的笔数、优惠后应付合计和预计佣金。佣金逐单按优惠后应付乘下单时比例，向下取至 6 位小数再汇总。停用或改比例只影响新单。估算不会自动分账或转账。
- `GET /referrals/:id/orders.csv` 按记录倒序导出，每页最多 500 单，只支持正整数 `cursor`。响应为带 BOM 的 UTF-8，`X-Report-Rows` 为本页行数。若有 `X-Report-Next`，将其值原样作为下一页的 `cursor`。列为订单号、下单时间（UTC+8）、状态、应付、下单佣金比例和预计佣金。未核收或未交付时预计佣金为零。

### 店标、商品图片和文章

- `GET /media` 返回 `{items}`，每项 `{target,version,alt,enabled,width,height,bytes}`。`target` 取 `logo` 或商品 ID。`POST /media` 传 `{target,version,alt,png}` 上传，首次 `version:null`，替换传当前版本。`alt` 为 1–120 字单行替代文字。仅改文字传 `{target,version,alt}`，仅启停传 `{target,version,enabled}`。成功返回 `{ok:true,version}`，每次都要保存新版本，冲突时重读。
- `png` 传不含 data URI 前缀的标准 Base64，解码后最多 64 KiB，JSON 请求体最多 90112 字节。仅接受 8 位 RGB 或 RGBA 非隔行 PNG，只含 `IHDR`、`IDAT`、`IEND`。店标为边长 64–256 像素的正方形，商品图宽 128–640 像素，宽高比为 4 比 3。
- 店主预览用完整路径 `GET /api/admin/media/:target/:version.png`。公开图片用完整路径 `GET /media/:target/:version.png` 或 `HEAD`，不加 `/api/admin`，不带查询参数。公开仅提供当前启用的店标和在售商品图，支持 ETag 校验。
- `GET /articles` 返回 `{articles}` 摘要列表，`GET /articles/:slug` 返回 `{article}`，包含正文。`POST /articles` 提交 `{slug?,kind,title,summary?,body,productId?,published?,version?}`，返回 `{ok:true,slug,version}`。全店最多 200 篇。`kind` 取 `notice`、`guide` 或 `faq`。标题 1–80 字，摘要最多 180 字，正文 1–6000 字。仅用公开纯文本，不含 HTML、外链、订单或私密资料。
- 新建不传 `version`，`slug` 留空自动生成，或用小写字母和数字组成短语，以单个连字符分隔，总长 1–64。更新传原 `slug`、当前 `version` 和完整内容，过期版本返回 409。`published` 默认 false，设回 false 撤下。公开文章须店铺营业、有上架商品、关联商品仍在售，演示店不公开。符合条件的文章可通过 `/help/`、`/sitemap.xml` 和 `/llms.txt` 找到。
- `GET /article-english/:slug` 返回 `{article,translation,available}`。`article` 是原文，`translation` 是 null 或 `{slug,version,articleVersion,enabled,stale,title,summary,body}`。`available` 仅判断原文已发布、店铺营业和商品条件。未关联商品时至少一件英文商品公开，已关联时必须是该规格。英文版实际公开还要求 `enabled` 为 true、`stale` 为 false。
- `POST /article-english` 提交上述译文七项，去掉只读的 `stale`。新建传 `version:0`，编辑传当前译文版本，`articleVersion` 始终传当前原文版本。长度及纯文本限制与原文一致，标题与正文都要包含英文字母，空摘要传空串。保存返回 `{ok:true,version}` 并解除待复核状态。原文草稿只能保存未启用译文。任一版本过期或尝试启用未发布原文的译文，返回 `409 conflict`。原文撤回或更改类型、标题、摘要、正文、关联商品时，旧译文转为待复核并立即隐藏。

### 团队

- `GET /changes` 仅限非演示店的店主。最近 1,000 条[店铺变更](retail.md#店铺变更记录)按递增编号倒序，每页 30 条。可传 `area=shop|catalog|partners|promotion` 和正整数 `cursor`，各最多一次。返回 `{entries:[{id,at,area,event,target}],next}`，`at` 为毫秒时间戳，`target` 为内部对象 ID 或空值，`next` 为下一页游标字符串，末页为空值。
- 店铺事件包括 `login`、`open`、`settings`、`resume`、`pause`、`treasury`、`payment`、`bot_link`、`bot_unlink`、`theme`。商品事件包括 `product`、`publish`、`unpublish`、`price`、`wholesale`、`cost`、`stock_display`。供货与分销包括 `supplier`、`dealer`、`dealer_enable`、`dealer_disable`。营销包括 `coupon`、`coupon_enable`、`coupon_disable`、`sale`、`loyalty`、`referral`。

- `GET /team` 返回 `{members,limit}`，每位在用成员为 `{id,name,role,createdAt}`，上限 12 位。`POST /team` 输入 `{action:'create',name,role,key}`，姓名单行 1–32 字，角色为 `support` 或 `inventory`。请求的 `key` 是店主管理钥匙，返回 `{ok:true,member,key}` 中的 `key` 是仅显示一次的成员钥匙。`{action:'revoke',id,key}` 撤销后成员钥匙和会话立即失效。
- `GET /team/log?cursor=...` 返回 `{entries,next}`，每页最多 40 条。记录 `{id,action,memberId,name,role,orderId,createdAt}`，`action` 包括 `create`、`revoke`、`login`、`logout`、`reply`、`close`，不记录消息正文。

### 店主机器人

- [店主 Telegram 机器人](telegram.md)可在首次开店前或之后配置。`GET /telegram` 只读本店状态，返回 `{ok:true,telegram:{configured,stage,botUsername?,ownerId?,candidateId?,expiresAt?,alerts?}}`。状态为 `missing`、`idle`、`pending`、`confirm`、`bound` 或 `mismatch`。Telegram 数字 ID 用字符串，`expiresAt` 为 Unix **秒**。过期的 pending 必须重连。
- `POST /telegram/connect` 提交 `{}`，使用本店 Worker 的 `TELEGRAM_BOT_TOKEN` Secret 核验身份和回调。仅此响应额外含 `telegram.pairUrl`，有效期 10 分钟，不缓存。配对后刷新状态读取候选 ID。`POST /telegram/confirm` 输入 `{candidateId,code}`，均为字符串，配对码为 6 位数字。响应 `telegram.menuReady` 表示是否已将原私聊消息更新为开店菜单，失败仍可用 `/openstore`。
- `POST /telegram/disconnect` 输入 `{key}` 重新验证管理钥匙，撤销本地配对。响应中的 `telegram.webhookRemoved` 为 false 时，需店主核对外部回调。不接受从客户端提交 Bot Token、Webhook 地址或后台登录凭证替代配对码。
- 已绑定的店主可用 `GET /telegram/alerts` 读取提醒配置。`POST /telegram/alerts` 提交完整 `{revision,stock,threshold,paid,delivered,tickets}`，四项开关为布尔值，`threshold` 为 0–999 的整数。两个接口都返回 `{ok:true,alerts}`，`alerts` 含以上字段及 `lastSentAt`、`retryAt`，时间为 Unix 秒或 null。版本变化返回 `409 conflict`，请重读后再改。

### 供货、分销和归集

- `POST /supplier` 输入 `{name,kind:'dujiao'|'peer',origin,key,secret}`。连接通过后保存新记录，不覆盖已有凭据，返回 `{ok:true,id}`。面板 `suppliers` 摘要为 `{id,name,kind,origin,currency,balance}`。
- `GET /suppliers/:id/catalogue?page=1` 返回 `{currency,balance,items,page,hasMore}`。`items` 各项为 `{productId,skuId,name,price,currency,stock}`，`stock:null` 表示上游声明不限量。
- `POST /suppliers/:id/import` 逐个导入或重新定价，传 `{productId,skuId,price,category?,description?,active?,expectedCost,currency,existingId?,expectedUpdated?}`。`price` 为店主确认的 USDT 零售价，`expectedCost` 为上游原币报价，不自动换汇。返回 `{ok:true,id}`。首次传 `existingId:null`，重导时传 `existingId` 和上次读到的 `updatedAt` 作为 `expectedUpdated`，防止覆盖其他窗口的修改。
- `POST /products/:id/sync` 刷新上游规格的库存和余额，返回 `{ok:true,id,stock,stockCheckedAt,stockIssue}`。调价、余额不足或暂时查不到上游时暂停新购。确认新价格须重新导入。详见 [Dujiao-Next 进货](supply.md)和[店间供货](peer.md)。
- `POST /suppliers/:id/topup` 输入 `{amount,reference}` 向 `peer` 供货方申请预存单。`reference` 为本地生成的 32 位小写十六进制串，重试复用。`GET /suppliers/:id/topup/:reference` 复查原单。两者均返回 `{ok:true,id,address,amount,state,expiresAt,received,net}`。预存需商家主动转账，供货方按期内核收面额记账并承担归集费用。`net` 仅在单笔净额可独立证明时提供。
- `POST /dealer` 输入 `{name,kind?}` 为下游生成对接凭证，`kind` 默认 `peer`。对独角下游指定 `dujiao`。返回 `{ok:true,id,key,secret,kind?}`，仅显示一次。独角授权的 `id` 是内部编号，与 `key` 不同。`POST /dealers/:id/status` 输入 `{active}` 暂停或恢复。面板 `dealers` 为 `{id,name,active,balance,kind?}` 数组。只开放设置了 `wholesale` 的自有自动发货商品，采购逐单原子扣减余额，无需每笔签名。
- `POST /dealers/:id/deposit` 仅供店主为独角下游生成 USDT 预存单。传 `{action,reference,amount}`，`action` 为 `topup` 开单或 `status` 查原单。每次新预存生成 32 位小写十六进制 `reference`，重试保留原编号和金额。返回 `{ok:true,id,reference,amount,currency,state,address,expiresAt,received,net}` 等。暂停后只允许查单。仅足额核收后增加余额，建单不会自动扣款。
- `GET /dealers/:id/ledger?cursor=...&q=...` 查询指定分销商的 USDT 预存与批发扣款明细。可按单号查询。返回 `{balance,rows,next}`，每页最多 20 条。
- `GET /sweep?cursor=...` 返回 `{rows,next}`，每页最多 40 笔，含 `{id,name,treasury,channel,path,address,received,swept,balance,createdAt,paymentMode,block,blockHash}`。未归集额包含已核收的预存和零售款。手动归集需钱包签名，`POST /orders/:id/refresh` 或定时任务可复查待归集订单。归集延迟、失败或后续追加款不触发二次发货。

## 作为独角的上游

独角服务端经授权访问 `/api/v1/upstream` 下的连通性、分类、商品列表、商品详情、采购、查单和取消接口。该组使用独角协议签名与 `{ok,error_code,error_message}` 错误响应，不能使用店主 Cookie 或店间凭证。仅本地自动交付、可按两位小数表示批发价的商品，按原下游单号幂等，单 SKU 每次 1–10 件。需下游轮询查单收取原码，已交付单不接受取消。七个接口与可售条件见[给独角供货](upstream.md#兼容接口速查)。

## 成员工作台

`/team` 使用独立的 `/api/team` 接口，演示店不开放。成员会话不能调用店主接口，接口也不提供订单凭证、卡密或人工交付答案。

- `POST /api/team/login` 输入 `{key}`，成员钥匙由 `staff_` 加 64 位小写十六进制字符组成。成功返回 `{ok:true,member,expiresAt}`，设置 `__Host-shop-team` 会话 Cookie，有效期 2 小时。再次登录会替换该成员旧会话。`GET /api/team/session` 返回 `{member,expiresAt}`，`POST /api/team/logout` 退出。
- 库存员 `inventory` 只读 `GET /api/team/stock`。返回 `{products}`，每项 `{name,group,variant,stock,held,sold}`。包括下架商品，上游库存异常时 `stock` 按 0 显示。
- 客服 `support` 用 `GET /api/team/tickets?filter=all|open|replied|closed&cursor=...`，返回 `{tickets,next}`，每页最多 40 条。摘要为 `{id,name,state,createdAt,ticketStatus,variant,quantity,accessUntil,expired}`。用订单号 `GET /api/team/tickets/:id` 取 `{ticket}`，另含购物车 `items`、买家和商家 `messages` 及 `version`。
- 客服 `POST /api/team/tickets/:id` 传 `{version,body}` 回复 1–800 字，或 `{version,close:true}` 关闭尚未关闭的工单。版本冲突返回 409，请重读后处理。超过买家取回期限后只能关闭。

## Telegram 服务端回调

`POST /api/telegram` 只供 Telegram 服务器访问，拒绝带有 Origin、Sec-Fetch-Site、Cookie、Authorization 头或查询参数的请求。必须验证 `X-Telegram-Bot-Api-Secret-Token`、店铺密钥指纹、当前域名和本次连接。仅处理普通私聊消息与内联按钮回调，群聊和转发无权限。单次配对后比较已绑定店主 ID。内联按钮只响应固定命令并按原回调 ID 确认。正常返回 `{ok:true}` 或 Telegram 的 `answerCallbackQuery` 回执。

只读摘要不改变订单、资金、库存、货源或工单。重复更新按本次连接的更新编号抑制，闲置满一周允许 Telegram 重新分配编号。发送失败时允许 Telegram 重试。新连接会使旧链接和旧回调密钥失效。聊天参数不得当作商家会话或买家取码凭证。
