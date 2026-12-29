# 用自己店铺的 Telegram 机器人开店

在 CloudShop 中，店铺和机器人共用店主自己账号里的一个 Cloudflare Worker。订单、库存与配对状态保存在本店数据库。Telegram 负责账号和消息。店主私聊自己的机器人，在本店网页管理收款设置、库存和订单。

**Owner bot.** Pair your own bot from your shop’s admin page. Private commands and opt-in alerts show counts and links to the admin site. Manage payment networks, tokens and orders in the authenticated web admin. Buyers must open the standalone store in a separate browser to place an order or pay.

[快捷版](quick.md)和[手动版](dashboard.md)都能先开网页店，稍后再添加机器人。快捷版如果在首次部署时已经填写了真实的本店 Bot Token，请先认领、备份管理钥匙。在网页后台确认收款方案后，从第 4 步开始。如果之前填过 `skip`，第 3 步编辑同名 Worker Secret 即可。首位 Bot 私聊者没有自动开店或接管权限。

## 首次连接

1. **准备自己的店铺。** 部署后核对 Worker 的正式 HTTPS 地址，确认可以打开本店 `/admin`。未填写店名也能连接。使用可从公网访问的独立域名或 Workers 提供的域名。只选一个固定入口，避免来回切换域名。
2. **创建专用机器人。** 在 Telegram 找到 [@BotFather](https://t.me/BotFather)，发送 `/newbot`。按提示取名、设置用户名并保存令牌。为每家店单独创建。不要复用已有服务、轮询程序或正在使用的机器人。[Telegram 建立机器人说明](https://core.telegram.org/bots/tutorial#obtain-your-bot-token)
3. **把令牌放在自己的 Cloudflare。** 打开 Workers & Pages，选中该店的 Worker，进入 Settings → Variables and Secrets → Add。类型选 Secret，名称填 `TELEGRAM_BOT_TOKEN`，值填完整的 Bot Token，保存并部署。不要把它写到普通变量、源码、工单、URL、聊天、离线向导或商家网页，不交给 Stapleport。[Cloudflare Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
4. **让自己的 Worker 接收消息。** 在普通浏览器打开本店 `/admin#telegram`，用 `admin_` 管理钥匙登录。也能从首次开店页或「店铺设置」进入。点「连接我的机器人」，Worker 会核对身份和已有回调，再用 [setWebhook](https://core.telegram.org/bots/api#setwebhook) 注册本店 `/api/telegram`。看到的机器人用户名必须与 BotFather 一致。
5. **用店主账号完成配对。** 在 10 分钟内点「去私聊配对」，在自己的机器人里点 Start。回到原后台，若未显示待绑定账号，点「刷新状态」。核对 Telegram 数字 ID 与私聊中一致，填入 6 位配对码，点「确认绑定」。若 ID 有误或不是本人操作，撤销配对，重新生成链接。不要转发链接或验证码。
6. **回到私聊选货源。** 绑定后会尝试把原来的配对消息换成店铺菜单。也可随时发送 `/openstore`。新店可选「自有库存」或「对接供应商」。已开店时显示经营摘要与待办，原有配置不会被重置。链接在独立浏览器打开本店后台，未登录时仍需管理钥匙。

快捷版核对部署时已填的 EVM 公开收款地址，确认可收 BSC USDT，无需再填。D1 版在首次开店表单中填写自己控制的地址。只在本店后台填写资料。自有库存可在开店时一次导入并上架。走供货方式时，完成基础设置后连接[供货店](peer.md)或 [Dujiao-Next](supply.md) 并核对采购成本、币种、汇率和余额。

## 店主可以做什么

| 私聊操作 | 机器人显示 | 进入本店网页 |
| --- | --- | --- |
| `/start`、`/openstore` | 选货源，或显示营业状态、在售统计及下一项待办 | 开店、上架、供货、营业设置、开店自检 |
| `/stock` | 有货、售罄、库存剩 1 至 5 件和上游异常的商品数量 | 补货、调整商品或检查供应商 |
| `/orders` | 处理中、待复核、累计已交付的订单数。前两项可含分销预存，已交付只计零售单 | 按状态查看订单 |
| `/tickets` | 待回复工单数 | 查看工单、回复或关闭 |
| `/help` | 可用命令 | 通过菜单选择操作 |

配对后只接受已绑定店主的私聊命令与按钮。群聊、其他人和转发的配对消息没有店铺权限。未绑定的人发送普通 `/start` 不会成为管理员。机器人不提供消费者结账、发卡、改地址、切换收款币种、签名、归集或后台免密登录。店面在识别到 Telegram 内置浏览器时仅供查看。买家需在独立浏览器打开店铺才能下单和付款。Telegram 应用内通过 Bot 或 Mini App 销售数字商品应遵守 [Telegram Stars 规则](https://core.telegram.org/bots/payments-stars)。

## 在网页后台设置收款

- **收款方案。** 新店在网页后台选择「钱包直连」「自托管或第三方委托」或「官方托管」，没有预选项。已有店铺升级后保留原方案。直连用内置公共节点。委托需先在店铺 Worker 为每条启用的网络配置独立只读 RPC，BSC 用 `SHOP_RPC_URL`，Ethereum、Base、Arbitrum One 分别用 `SHOP_RPC_URL_1`、`SHOP_RPC_URL_8453`、`SHOP_RPC_URL_42161`。官方托管通过 Stapleport 服务建单、查单。
- **收款网络和币种。** 默认仅收 BSC USDT。启用 0.1 USDT 零售底价后，店主可在「店铺设置 → 收款网络与币种（可选）」确认自己在每条链都能控制同一收款地址，再用管理钥匙保存。保留 BSC USDT。到 `/admin#settings/checks` 逐项检查。变更只影响新零售订单，分销预存仍限 BSC USDT。详见[多链收款](markets.md)。
- **核收与交付。** 三种方案都按原单核实网络、代币和截止前的准确到账金额，等链上最终确认后再发卡、等待人工交付或采购。归集可另行处理。见[收款](payment.md)和[归集](sweep.md)。
- **商家自动归集。** 直连和委托可在自己的 Cloudflare 账号建单、验款和归集，无需 Stapleport 后端。默认手动归集。开店后可选配[自动归集执行器](merchant-sweep.md)。快捷版 0.6.0 支持内置，D1 版或需隔离密钥时独立部署。使用专用低余额 Gas 钱包，经 RPC 调用链上 Collect Hub。在网页后台按链和代币设置规则及延后条件。切勿向机器人发送管理钥匙、私钥或助记词。

**Payment settings.** For a new store, choose Direct, Delegated or Hosted in the web admin. No mode is preselected. In quick stores, do this after claiming the store and backing up the admin key, before connecting Telegram. In D1 stores, choose on the setup form. Upgrades preserve the existing payment mode. New stores accept BSC USDT. Check control of the same wallet on each network before adding assets. Dealer deposits stay on BSC USDT. Exact payment by the deadline and on-chain finality allow fulfillment before sweeping.

**Sweeps.** Direct uses built-in public nodes. Delegated requires an independent read RPC per network. Both modes can operate without a Stapleport backend. Manual sweeps are the default. Add an [automatic sweep executor](merchant-sweep.md#english) later if needed. Quick stores on 0.6.0 support embedded execution. For D1 or key isolation, use standalone deployment. Both use a dedicated low-balance gas wallet, RPCs and the on-chain Collect Hub. Set rules and delays per network and token in the web admin. Never send an admin key, private key or seed phrase to the bot.

## 店主私聊提醒

配对后打开 `/admin#telegram`，在「店主私聊提醒」勾选需要的项目，点「保存提醒设置」。默认全部关闭。取消全部勾选并保存即可退订。解绑后旧订阅失效，重新配对需重新选择。

| 订阅项 | 统计内容 |
| --- | --- |
| 已付款待处理 | 已核收且仍待交付、采购或复核的零售单，其中单列待人工交付数。开启时也会检查已有待办，预存和未核收的复核单不计入。 |
| 已交付 | 从开启时起新增的交付单数。购物车按整单计一次。 |
| 新工单和追问 | 开启后有买家新消息、检查时仍待回复的工单。 |
| 低库存和售罄 | 上架商品进入低库存范围或售罄时提醒。不限量和供货异常商品跳过。阈值默认 5，可填 0–999，填 0 只报售罄。`/stock` 命令仍按剩余 1 至 5 件统计低库存。 |

付款与交付提醒按订单计数，购物车合单只计一笔。消息不列出链、币种、付款金额或收款地址。核对某笔收款请在后台打开原订单，分网络和币种对账请看[经营报表](retail.md#经营报表)。

**Order alerts.** A cart counts as one order. The `/orders` command can include deposits in the processing and review counts. Paid and delivered alerts cover retail orders only. Check individual payments and totals by network and token in the web admin.

现有定时任务优先处理订单、归集核对和库存同步，空闲时才合并发送提醒，每 5 分钟最多一条。发送失败会延后重试，后台可查看最近发送时间和下一次重试时间。请以后台订单和工单状态为准，紧急待办应主动检查。

## 数据流和故障处理

- Telegram 会处理用户主动发送的私聊消息、配对参数、机器人的回复和已订阅的提醒。请勿在会话中发送卡密、客户资料、收款资料、登录密钥或供货凭据。私聊摘要只携带经营计数及本店后台链接。后台链接只指定页面或筛选条件。
- 连接和解绑时按需在店主数据库创建单行 `telegram_bot` 表，保存当前机器人、域名、配对状态、店主 ID 和最近一次处理的更新编号。保存提醒时另用 `telegram_alerts` 记录当前绑定的选项、统计进度和重试时间。令牌只从 Worker Secret 读取。数据库不保存明文令牌、配对链接、验证码或聊天正文。不要启用会记录 Bot API 请求路径、请求头或消息正文的调试日志。
- 配对链接单次有效。刷新浏览器后若链接已不可见，已按 Start 的店主可先刷新状态。尚未按 Start 的店主可重新连接，旧链接和验证码失效。输错 5 次需重新连接。链接被他人打开也需通过已登录的管理后台确认。
- 收不到配对消息时，检查令牌是否已部署、是否点了本次临时链接的 Start、域名和 TLS 是否正常、回调路由是否被验证码或访问策略拦截。已存在其他回调时不会覆盖。Telegram 单独的长轮询进程无法由回调地址判断，请使用新的专用机器人。
- **断开或换号。** 在「店铺设置 → Telegram 机器人 → 断开连接」重输管理钥匙。未完成时用「撤销配对」。先撤销本地授权，再尝试解除仍指向该店的 Webhook，不清空待处理的 Telegram 更新。令牌仍在自家 Worker 中，需要时由店主自行管理。若更换令牌或域名导致状态不一致，先断开旧配置，再连接。若远程断开失败，请店主检查旧机器人的回调，必要时用官方 [deleteWebhook](https://core.telegram.org/bots/api#deletewebhook) 清理，勿把令牌发给他人。
- Webhook 与后台操作按实际请求使用现有 Workers 和对应数据库额度，提醒复用现有定时任务。Telegram 服务异常时可继续通过网页经营。正常的链上费用、上游采购及第三方服务费用仍按各自规则结算。

## 本地验收

在隔离网络运行 `npm test` 与 `npm run test:telegram`。后者使用本地 workerd、临时 D1 与模拟 Telegram API，覆盖上线前的配对、菜单、首次开店、重试及解绑。也可给 `node test/telegram-worker.mjs` 传生成的 `cloud-shop.mjs` 路径。上述检查不连接真实 Bot，也不能证明公网回调可达。
