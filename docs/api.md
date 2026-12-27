# CloudShop · 浏览器与 Worker 接口

同源 HTTPS。路径精确匹配。JSON 顶层直接按下列字段返回，失败为非 2xx 及 `{error: 'snake_case'}`。不要直出技术错误。浏览器 POST 都用 `Content-Type: application/json`、同源 Origin，不带查询参数，空参传 `{}`。ID 为不透明小写字母数字和下划线，时间为 UTC 毫秒数。金额是普通用户阅读的十进制字符串（如 `"5"` 或 `"4.99"`），BSC USDT 下单金额最多 6 位小数，实收可以有 18 位小数。不从浏览器接受结算结果、收款地址或供货成本来决定履约。私有页面和响应禁止浏览器及 CDN 缓存。

## 店面与买家

HTML 页面由 Worker 返回。根节点 `<div id="app">`，首次载入可含 SEO 内容，前端替换。店面路径 `/`、商品 `/p/:id`、本机订单 `/orders` 和单笔付款取货 `/order/:id`。引用 `/store/app.js` 为 ES module，样式 `/store/style.css`。二维码生成器从 `/assets/qr.mjs` 按需 import default，qrcode-generator 2.0.4，只编码该笔 address。CSP 仅同源脚本和样式，图片支持 data URI，不依赖第三方。

- `GET /api/shop` 返回 `{shop, products}`，未开店 `shop:null`。shop 为 `{name,headline,notice,support,open}`，support 为纯文本售后方式。products 为有效商品数组，单项 `{id,name,description,category,price,stock,maxQuantity}`，stock 为整数或 null 表示不限，0 售罄。数量从 1 到 maxQuantity，自有库存最多 10，供货商品 1。若店铺暂停，不能新购，保留历史订单。店铺不需要商家机器人。
- `GET /api/shop?summary=1` 只返回公开店铺信息与空的 `products`，供支付详情页加载。公开首页与单品页优先读取同一 HTML 中转义过的公开数据，创建订单时仍重新验证标价和库存。
- `POST /api/orders` 输入 `{productId,price,quantity,coupon?}`，price 传页面看到的单价，quantity 为整数。先在浏览器本地安全随机生成 `wc_` 加 64 个小写十六进制字符的凭证，持久化后方可请求，在 `Authorization: Bearer <凭证>` 中发送。后续所有买家单笔接口使用同一凭证，不传订单号也不把凭证放进 URL 或埋点。返回 `{order}`。相同凭证重试复用同一单。下单响应丢失后用 `GET /api/order` 恢复。明确新购才换凭证。
- `GET /api/order` 返回 `{order}`，订单 `{id,productId,name,price,quantity,amount,discount,state,createdAt,expiresAt,address,received,tx,codes,ticket,accessUntil,support}`。amount 是最终应付，received 是已核实总额，支持 18 位小数。address 可能为 null。codes 仅 delivered 可见，字符串数组，否则 []。accessUntil 为取回截止，下单后 7 天。state 为 creating、pending、partial、confirming、paid、procuring、delivered、expired、review。仅 pending 状态展示付款二维码与地址，局部收款后禁止重复全额付款。最终链上区块在期限内确认订单累计精确足额即可扣券并交付或采购，无需等待归集。tx 可空，指归集链上交易，仅作核对。付款截止后停止展示转账指引。
- `POST /api/order/refresh` 主动核验，返回 `{order}`。服务端有节流。优先每隔 12–20 秒仅可见标签页刷新非终态单，后台有兜底，不依赖浏览器履约。失败采用退避。
- `POST /api/order/ticket` 输入 `{body}`（纯文本 1–800），创建、追问或重开，返回 `{order}`。ticket 为 null 或 `{status:'open'|'replied'|'closed',messages:[{role:'buyer'|'merchant'|'system',body,createdAt}]}`。凭证丢失通过商家公开售后方式另行核实。
- 常见错误 `not_found`、`out_of_stock`、`price_changed`、`shop_paused`、`invalid_coupon`、`supplier_unavailable`、`rate_limited`、`payment_unavailable`、`bad_request`、`conflict`。收到不确定错误时请保留原凭证，先恢复原单。

## 商家

`/admin` 页面用 `<div id="app">`，快捷版额外设置 `data-quick="1"`，只读版还有 `data-demo="1"`。页面引用 `/admin/app.js` ES module 和 `/admin/style.css`。后台 UI 自行切换栏目，可用 hash。以下路径均以 `/api/admin` 开头。登录不依赖 Telegram。用浏览器 HttpOnly Cookie，401 回登录。除登录外写操作成功返回 `{ok:true}` 及注明的数据，请刷新面板。

- `GET /activation` 仅返回 `{stage}`。新店待认领为 `claim`，已认领为 `active`，手动版为 `manual`。不提供认领码、密钥或 Bot 信息。
- `POST /activate` 输入 `{code}`，使用 Cloudflare 账号在 [ShopStore 的 Data Studio](quick.md) 取得的 `claim_` 认领码。按原值原子消费，成功仅返回一次 `{ok:true,key}`，需另行登录。错误或已使用返回 403 `invalid_activation`。演示模式只允许认领、登录、退出三个写接口。
- `POST /login` 输入 `{key}`，为 `admin_` 加 64 个小写十六进制字符。快捷版认领获取，手动版用原 `SHOP_KEY` 在本地派生，仅供管理登录和敏感操作确认。使用店铺密钥或钱包私钥都无法登录。缺少服务端配置返回 503 `setup_required`，登录成功 `{ok:true}`。退出 `POST /logout`。
- [店主 Telegram 机器人](telegram.md)可在首次开店前或之后配置。`GET /telegram` 只读本店状态，返回 `{ok:true,telegram:{configured,stage,botUsername?,ownerId?,candidateId?,expiresAt?}}`。状态为 `missing`、`idle`、`pending`、`confirm`、`bound` 或 `mismatch`。Telegram 数字 ID 用字符串，`expiresAt` 为 Unix **秒**。过期的 pending 必须重连。
- `POST /telegram/connect` 提交 `{}`，使用本店 Worker 的 `TELEGRAM_BOT_TOKEN` Secret 核验身份和回调。仅此响应额外含 `telegram.pairUrl`，有效期 10 分钟，不缓存。配对后刷新状态读取候选 ID。`POST /telegram/confirm` 输入 `{candidateId,code}`，均为字符串，配对码为 6 位数字。响应 `telegram.menuReady` 表示是否已将原私聊消息更新为开店菜单，失败仍可用 `/openstore`。
- `POST /telegram/disconnect` 输入 `{key}` 重新验证管理钥匙，撤销本地配对。响应中的 `telegram.webhookRemoved` 为 false 时，需店主核对外部回调。不接受从客户端提交 Bot Token、Webhook 地址或后台登录凭证替代配对码。
- `POST /checks` 提交 `{}`，检查已保存的方案。返回 `{ok:true,mode,treasury,checkedAt,lastRunAt,schedule,chain,service}`。`ok` 表示自检请求已处理，各项独立判定。`chain` 为 `{ok:true,block,time}` 或 `{ok:false}`。官方方案下 `service` 为 `ok` 或 `failed`，其他方案为 `unused`。`lastRunAt` 为定时任务最近一次完成记录或 `null`，`schedule` 为 `recent`（10 分钟内）、`stale` 或 `missing`。不建单、不触发归集、不接收指定 RPC 地址。
- `GET /dashboard` 未认证 401，成功返回 `{shop,products,suppliers,coupons,dealers,stats,orders}`。未创建时 `shop:null`。shop 除公开字段有 `treasury` 和 `paymentMode`。dashboard 另有 `rpcConfigured` 布尔值。stats 为 `{sales,delivered,pending,review,openTickets,unswept}`，sales 是已核收订单的标价减优惠总额，未扣成本或链上费用。orders 为最近 60 笔摘要。products 含下架商品，增加 `{active,source:'local'|'dujiao'|'peer',supplierId,cost,currency,wholesale,held,sold}`。wholesale 为本店开放下级的 USDT 单价，可为空。`updatedAt` 用于辨别同步前商品是否已被修改。表格导入的本地商品另有 `migrationSku`。供货商品附 `upstreamId`、`skuId`、`stockCheckedAt` 与 `stockIssue`。供应商、分销商和券见下文。
- `POST /shop` 创建或更改 `{name,treasury,headline,notice,support,open,firstProduct?,paymentMode?}`。首次需填店名和非零 EVM 地址，首次可同时传入一款自有库存商品 firstProduct，格式同下。已创建店铺的地址不会因普通编辑改变，换址使用 `POST /treasury` 单独输入 `{treasury,key}`，不影响已创建订单。可选 hosted、direct、delegated，默认 hosted，delegated 需店主为 Worker 配置只读网关 SHOP_RPC_URL。渠道与国库写入订单快照，后续改设置只影响新单。字段上限 48/80/400/160 字符（name/headline/notice/support）。
- `POST /product` 新建或更改 `{id?,name,description,category,price,active,wholesale?,codes?}`，名称 1–80，说明 0–800，分类 0–32。USDT 售价 1 至 1000000。codes 为至多 25 条非空字符串的数组，单条不超过 500，建议分批导入并显示进度。wholesale 留空关闭，限自有库存。返回 `{ok:true,id,added}`。已有商品加货 `POST /stock` 仅 `{id,codes}`，相同库存重复导入会忽略，返回 `{ok:true,added}`。
- `POST /migration` 按[表格迁店流程](migration.md)分批传入 `{sku,name,category,description,price,codes}`。SKU 大小写敏感，每次 1–25 条。返回 `{ok:true,id,added,created}`。新建为下架，续传核对商品字段且不改现有上架状态。相同 SKU 资料冲突时返回 409。
- `POST /coupon` 设置 `{code,discount,limit,active}`，code 为大写字母数字或 - _ 共 3–24 位，单笔固定优惠 USDT 最多 6 位小数，限总次数 1–999999，支付额不能低于 1。coupons 增加整数字段 used（含占用）。
- `GET /orders?filter=all|tickets|review|pending&cursor=...&q=...` 返回 `{orders,next}`，可选精确订单号 q，下一页用 next。摘要 `{id,name,quantity,amount,received,state,createdAt,ticketStatus,source,settlement}`，`settlement` 取值为 `unpaid`、`unswept`、`partial`、`swept`。`GET /orders/:id` 返回 `{order}` 含摘要及 `{treasury,tx,net,reason,expiresAt,address,ticket,remoteId,cost,currency,canDeliver,paymentMode,swept,block,blockHash}`。无凭证或卡密。`POST /orders/:id/ticket` 输入 `{body}` 回复，或 `{close:true}`。`POST /orders/:id/refresh` 补查支付或已知采购单，绝不重复采购。`POST /orders/:id/deliver` 仅 canDeliver 为真时人工补发一条 `{code,key}`，须核实已收款和上游状态。
- `POST /supplier` 输入 `{name,kind:'dujiao'|'peer',origin,key,secret}`，连接通过后保存新记录，不覆盖已有凭据。suppliers 摘要 `{id,name,kind,origin,currency,balance}`。`GET /suppliers/:id/catalogue?page=1` 检查余额及分页目录 `{currency,balance,items,page,hasMore}`，items 为 `{productId,skuId,name,price,currency,stock}` 数组，stock 为 null 表示无限。`POST /suppliers/:id/import` 逐个导入或重新同步 `{productId,skuId,price,category?,description?,active,expectedCost,currency,existingId?,expectedUpdated?}`，price 为自己明确确认的 USDT 标价，不进行自动换汇。返回 `{ok:true,id}`。后台首次传 `existingId:null`，重导时传 `existingId` 和 `expectedUpdated` 以防覆盖另一窗口的修改。支持逐个检查价格或补充余额后手动更新。
- `POST /products/:id/sync` 刷新上游规格的库存和余额，以 `{ok:true,id,stock,stockCheckedAt,stockIssue}` 返回。调价、余额不足、暂时查不到上游时暂停新购。确认新价格须重新导入。
- `POST /suppliers/:id/topup` 输入 `{amount,reference}` 为 peer 供货方申请预存单，reference 为本地生成且重试复用的 32 位十六进制串，响应见下。
- `POST /dealer` 输入 `{name}` 为下游生成对接凭证，返回 `{id,key,secret}` 仅显示一次。仅分享给受信分销商。`POST /dealers/:id/status` 输入 `{active}`，可暂停或恢复。dealers 为 `{id,name,active,balance}` 数组。只开放设置了 wholesale 的自有商品。预存为真实 USDT 付款，资金归供货方，商家须主动授权和转账，按有效期内链上确认的面额计入采购余额。供货商承担归集费用，net 仅在单笔净额可独立证明时提供。topup 响应为 `{id,address,amount,state,expiresAt,received,net}`，用 `GET /suppliers/:id/topup/:reference` 复查。预存页可见时每 15 秒只对原编号执行一次 GET，供货方仍负责核款。本地预存记录在上游返回相同数据时不重复写入。每张单的收款地址唯一。余额无需每笔签名，采购逐单原子扣减。
- `GET /dealers/:id/ledger?cursor=...&q=...` 查询指定分销商的 USDT 预存与批发扣款明细。可选按单号查询。返回 `{balance,rows,next}`，每页最多 20 条。
- `GET /sweep?cursor=...` 返回 `{rows,next}`，每笔有 `{id,name,treasury,channel,path,address,received,swept,balance,createdAt,paymentMode,block,blockHash}`。未归集额包含已核收的预存和零售款。用后台钱包签名，单笔 `POST /orders/:id/refresh` 或定时检查已核收订单的累计归集。归集延迟、失败或后续追加款不触发二次发货。

## Telegram 服务端回调

`POST /api/telegram` 只供 Telegram 服务器访问，拒绝带有 Origin、Sec-Fetch-Site、Cookie、Authorization 头或查询参数的请求。必须验证 `X-Telegram-Bot-Api-Secret-Token`、店铺密钥指纹、当前域名和本次连接。仅处理普通私聊消息与内联按钮回调，群聊和转发无权限。单次配对后比较已绑定店主 ID。内联按钮只响应固定命令并按原回调 ID 确认。正常返回 `{ok:true}` 或 Telegram 的 `answerCallbackQuery` 回执。

只读摘要不改变订单、资金、库存、货源或工单。重复更新按本次连接的更新编号抑制，闲置满一周允许 Telegram 重新分配编号。发送失败时允许 Telegram 重试。新连接会使旧链接和旧回调密钥失效。聊天参数不得当作商家会话或买家取码凭证。
