# CloudShop · 独立归集执行器 / Standalone sweep executor

先[部署店铺](https://github.com/ZWJKFLC/stapleport-cloudshop)，再到店铺后台的「商家自动归集」核对项目名和收款地址。
本分支仅部署独立归集执行器。请勿用来更新店铺。已有独立执行器请保留原项目。切勿与内置执行器同时运行，切换前先暂停归集并核对待确认交易。

独立归集配置问题请优先[发邮件至 agent@stapleport.com](mailto:agent@stapleport.com)。请勿发送私钥或助记词。

For help setting up the sweep executor, [email agent@stapleport.com](mailto:agent@stapleport.com) first. Never send private keys or recovery phrases.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/sweep)

1. 选择同一个 Cloudflare 账号，勾选私有仓库，项目名填写店铺 Worker 名加 `-sweep`，例如 `my-shop-sweep`。
2. 只在独立归集执行器的 Cloudflare Secret 输入框填写公开收款地址 `SWEEP_TREASURY`（去掉 `eoa:`）和独立低余额 Gas 钱包的 `SWEEP_PRIVATE_KEY`。先备份，切勿使用收款钱包私钥或助记词。
3. 保持默认构建和部署命令，回到店铺核对连接和付费钱包。默认手动。先仅观察，自动归集会花费链上 Gas。

This branch deploys only the standalone sweep executor. Keep your existing executor if you have one. Never run both executors at once. Before switching, pause sweeps and check pending transactions.

On the same Cloudflare account, create a private copy named after the existing store Worker plus `-sweep`. Enter the public payout address without `eoa:` and a dedicated, backed-up low-balance gas key only in the executor’s Cloudflare Secrets. Never use the payout wallet key or a seed phrase. Keep the default commands. Check the connection in the store and observe first. Automatic execution costs gas.

请先阅读[自动归集执行器说明 / Automatic sweep executor guide](docs/merchant-sweep.md)。店铺名超过 57 个字符或自管合约时用店铺源码手动配置。Use the store source for long names or custom contracts.

---

# CloudShop · 用自己的 Cloudflare 账号开数字商店

**网页店只需填写一次 EVM 公开收款地址 `SHOP_TREASURY`。** 部署一个应用，认领店铺并备份管理钥匙，再选[收款方案](#三种收款方案)。直连与委托默认手动归集，开店后可按需启用[内置自动归集执行器](docs/merchant-sweep.md#内置自动归集执行器)或独立部署。

**A web store needs just one public EVM payout address in `SHOP_TREASURY`.** Deploy one app, claim it, back up the admin key and choose a payment mode. Direct and Delegated start with manual sweeps. You can add [automatic sweeps](docs/merchant-sweep.md#english) later, either in the shop or in a separate deployment.

开店或测试收款遇到问题，请优先[发邮件至 agent@stapleport.com](mailto:agent@stapleport.com)，注明 CloudShop 版本和部署方式。请勿发送管理钥匙或顾客信息。

For setup or test payment help, [email agent@stapleport.com](mailto:agent@stapleport.com) first. Include your CloudShop version and deployment method. Keep admin keys and customer data private.

> **一份商品可以重复交付。** CloudShop 0.6.0 支持[付费下载、付费正文和 API 交付](docs/digital.md)，也保留原有的逐单发码。文件和正文使用店铺自己的数据库。API 商品需要商家提供接收服务。旧店请先[备份并验证升级](docs/migration.md#原店升级)。
>
> **Deliver the same product to multiple buyers.** CloudShop 0.6.0 adds [private downloads, paid text and API fulfillment](docs/digital.md#english) alongside individual codes. Files and text use your shop database. API products require your own receiver. [Back up and test existing stores](docs/migration.md#upgrading-an-existing-store) before upgrading.

> **[CloudShop v0.6.0 源码与 D1 安装包](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0)**。网页店使用 `web` 分支，Telegram 或演示店使用 `main` 分支。仅在开店后选择[独立部署自动归集执行器](docs/merchant-sweep.md#独立部署自动归集执行器)时使用 `sweep` 分支。部署按钮跟随各分支的最新版本。
>
> **[CloudShop v0.6.0 source and D1 installer](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0)**. The deploy buttons follow the latest branch versions. Use `web` for a web store or `main` for Telegram or a demo. Use `sweep` only to add a [standalone sweep executor](docs/merchant-sweep.md#standalone-sweep-executor) to an existing store.

| 新店入口 · Deploy | 必填项 · Required fields |
| --- | --- |
| **网页店（推荐）· Web store (recommended)**<br>[![Deploy web store to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/web) | 填可收 BSC USDT 的 EVM 公开地址，机器人可稍后添加。<br>Use an EVM address that accepts BSC USDT. Add Telegram later. |
| **Telegram 或演示店 · Telegram or demo**<br>[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop) | 填收款地址，机器人栏填本店专用 Token 或小写 `skip`。<br>Enter the address and a dedicated bot token (or `skip`). |

**部署前先选认领方式。** 填 `0x…`，从 Cloudflare Data Studio 取认领码。仅当你要授权自己的个人钱包签名取得整店管理权，才在首次部署时填 `eoa:0x…`。开店后再加前缀无效。

**Choose before deploying.** Enter `0x…` for a Data Studio claim code. Use `eoa:0x…` only to grant the signer of your personal wallet one-time admin access to this new store. You cannot enable wallet claims later.

两个入口使用同一套店铺代码。`web` 只填收款地址。`main` 可同时配置 Telegram，或两栏都填小写 `demo` 建只读演示店。单栏不能填 `demo`。

Both forms use the same shop code. Use `web` for the address alone or `main` to add Telegram. For a read-only demo, enter `demo` in both fields on `main`.

**自有域名或子域名 · USDT 与 USDC 收款 · 文件、内容、API、卡密与人工交付 · 店主自有 Telegram 机器人**

A self-hosted digital goods store on Cloudflare Workers. [Quick start in English](docs/quick.md#english-quick-start) · [English overview](#english-overview)

每个部署是一家独立商店。可以销售有权分发的授权码、兑换码等数字商品，接入上游供货，或按买家需求人工交付。买家用独立浏览器选购、付款和查单，无需注册。店主在网页后台管理商品、订单、工单、员工和报表。

[新店部署](docs/quick.md) · [原店升级](docs/migration.md#原店升级) · [从上架到交付](docs/retail.md) · [限时活动价](docs/retail.md#限时活动价) · [会员折扣](docs/retail.md#会员折扣) · [经营报表](docs/retail.md#经营报表) · [推广渠道](docs/retail.md#推广渠道与预计佣金) · [分类选购页](docs/retail.md#分类选购页)

[开店指南与演示入口](https://shop.stapleport.com/guide/cloudflare/#quick-start) · [迁入独角库存](docs/migration.md#dujiao-next-八列-csv) · [向独角进货](docs/supply.md) · [给独角供货](docs/upstream.md)

也可以先在指南中体验网页演示，无需部署、创建订单或转账。

**已有店铺先按[原店升级](docs/migration.md#原店升级)备份原程序、数据库、配置和密钥。** 新版首次校验原公开版 v1 库时自动升级至 v2，定时任务也可能先触发。保留原部署与存储绑定，切回旧程序无法还原数据库。

## 部署新店

1. 选上方入口，登录自己的 Cloudflare，连接 Git 并选择接收模板副本的 Git 账户。
2. 勾选默认未选中的「创建专用 Git 存储库」，填写未使用过的新项目名。保留默认构建和部署设置。
3. 按所选表单填写下列字段，点击部署。Cloudflare 会创建存储，无需手建 D1、Cron 或生成管理密钥。

| 部署字段 | 填写内容 |
| --- | --- |
| `SHOP_TREASURY` | 两个入口都必填。填自己控制、可收 BSC USDT 的 EVM 公开地址，`0x` 后接 40 个十六进制字符。仅在新店首次授权本人钱包认领时，加前缀写成 `eoa:0x…` |
| `TELEGRAM_BOT_TOKEN` | 仅第二个入口必填。填 [@BotFather](https://t.me/BotFather) 为本店专用机器人签发的完整 Token，或填小写 `skip` 稍后添加 |

部署成功后打开本店网址。若新网址短暂显示 404，先核对正式域名，等几十秒再刷新，无需重复建店。点「前往后台开店」或直接访问 `/admin`。根据首次部署时的地址认领。

- **用收款钱包认领**。仅限首次建店时填了 `eoa:0x…` 的自持个人钱包（EOA）。在手机钱包内置浏览器或装有钱包扩展的桌面浏览器连接该地址，切到 BSC 主网（56），核对本店域名和用途后签署 SIWE 认领消息。签名可取得管理权，不发起交易或授权转账。
- **用 Data Studio 认领**。在 [Durable Objects](https://dash.cloudflare.com/?to=/:account/workers/durable-objects) → 本店的 **ShopStore → Data Studio** 输入 `store`，选「使用此名称」→「探索」。从 `shop_activation` 复制 `activation_code`，返回后台粘贴。普通地址、旧店、演示店和重发认领码都用此方式。

认领成功后，立即把 `admin_` 管理钥匙备份到密码管理器。以后用它登录。钱包认领仅限一次。正式新店确认备份后，在 `/admin` 选择[收款方案](#三种收款方案)，点「确认方案并开店」。如需更改，可在「店铺设置」中切换，新方案仅用于之后的订单。

部署新店无需输入钱包私钥、助记词、Cloudflare API Token 或预先生成的店铺密钥。自建演示店永久只读，正式开店需另建部署。

[详细步骤和故障排查](docs/quick.md) · [无机器人、无 Git 的手动 D1 安装](docs/dashboard.md) · [离线安装包与历史版本 / Releases](https://github.com/ZWJKFLC/stapleport-cloudshop/releases)

## 跑通第一笔订单

1. **核对店铺**。快捷版首次访问会创建空店。确认收款方案后，到「店铺设置」填写店名和售后方式，检查 BSC 收款地址。已有店铺更新后保留原方案。
2. **检查运行状态**。在「开店自检」检查链上读取和后台任务。新店等约一分钟后复查。核对无误后再对外分享商品。
3. **添加商品**。在「商品库存」选择[文件下载、付费内容、API 交付](docs/digital.md)、自动发卡或人工交付，也可从「供应商」导入货源。设置[规格、限购和库存展示](docs/retail.md#商品与规格)。[批量管理](docs/retail.md#批量管理)每次可为 1–50 款商品上下架、改分类或切换库存展示，批量调零售价仅限自有商品。公开商品页为 `/p/商品ID`，切勿把卡密写进商品资料。
4. **买家付款**。多款自有卡密可加入[购物车](docs/retail.md#购物车与付款)合并付款。先按每款数量算阶梯价，再用一个优惠码或会员码，新店应付至少 0.10 USDT。默认收 BSC USDT。启用[更多付款选项](docs/markets.md)后，先选网络与币种，再确认金额。按原订单的网络、代币合约、专属地址、金额和截止时间转账。等待链上最终确认，关闭页面后仍有定时任务继续处理。
5. **核对交付和归集**。店主在「订单工单」核对收款、交付和售后，在「资金归集」核对转入钱包的金额。买家在「本机订单」查看交付内容。查单和人工交付期限均从下单起算 **7 天**。换设备前可[导出加密凭证](docs/retail.md#换设备查单与隐私)。单凭截图、交易哈希或订单号都不能取码。

开卖后可在[经营报表](docs/retail.md#本店成本与毛利)设置本店单件成本，按收款方式查看付款及交付情况。毛利使用下单时的成本，缺成本和非 USDT 进价单独列出。预计佣金与链上费用分开核对。可在搜索展示里为同类商品写[选购说明](docs/retail.md#分类选购页)，按需发布[英文商品页](docs/retail.md#英文商品页)和[英文帮助文章](docs/retail.md#英文帮助文章)。

## 用自己的 Telegram 机器人快捷开店

按[自建机器人步骤](docs/telegram.md)用 BotFather 为本店创建一个 Bot。将 `TELEGRAM_BOT_TOKEN` 仅存入店主自己的 Worker Secret。用管理钥匙登录本店 `/admin#telegram`，点「连接我的机器人」。10 分钟内点「去私聊配对」，在专用链接打开的 Bot 对话里点 Start。回原后台核对账号 ID、输入 6 位配对码。绑定后私聊会显示开店菜单，也可手动发送 `/openstore`。

机器人与网页共用店主自己的 Worker 和数据库。私聊可选货源，用 `/stock`、`/orders`、`/tickets` 看经营摘要。还可订阅[订单、工单和库存提醒](docs/retail.md#员工与店主提醒)。管理和买家支付仍在独立网页完成。手动 D1 版可不配置机器人。

## 三种收款方案

快捷版在认领并备份管理钥匙后选择收款方案，D1 版在首次开店表单中选择。没有预选项，确认前新店不接单。默认只收 BSC USDT，零售底价为 0.1 USDT。可从 [4 条网络的 7 种付款选项](docs/markets.md)中逐项开通。升级保留原收款方案和历史订单，v2 老店保留 1 USDT 底价。

| 后台选择 | 建单与验款 | 归集选择 |
| --- | --- | --- |
| 钱包直连 | 本店 Worker 建单，用内置公共 RPC 验款 | 默认手动归集，开店后可选自动归集 |
| 自托管或第三方委托 | 本店 Worker 建单，用[按网络配置的独立只读 RPC](docs/payment.md#选择收款方式)验款。先设置 `SHOP_RPC_URL` 才可选 | 同上。只读节点不负责签名 |
| 官方托管 | 在 Stapleport 订单服务登记、查单，店铺独立核对链上证据 | 符合预算和执行条件时由官方执行器代归集，也可手动处理 |

钱包直连和委托模式下，店铺无需 Stapleport 后端即可建单、验款和归集。两种模式仍需通过区块链节点调用链上合约，默认使用各链已部署的公用 Collect Hub。

生产版 Collect Hub 的实现源码不公开，CloudShop 不提供该合约的源码或部署脚本。如果你已自行管理一个正常运行的[兼容 Hub](docs/merchant-hub.md)，可在构建店铺前按链固定其地址。此选项仅适用于直连和委托。旧单仍按原合约核验，不同 Hub 的订单分批归集。

**开店后选配[商家自动归集](docs/merchant-sweep.md)。** 直连和委托的订单可以先交付，再按金额、时间和费用条件归集。托管单不进商家队列，演示店禁用。仅选择收款方案、更新程序或新增密钥都不会启用新规则。

- **快捷版内置**。在 Cloudflare 的店铺 Worker → Settings → Variables and Secrets 中只新增一个 Secret `SWEEP_PRIVATE_KEY`，使用本店专用的低余额 Gas 钱包私钥。沿用 `SHOP_TREASURY`，去掉可选的 `eoa:` 后须与后台收款地址一致。无需另填地址、再部署应用或设置 Cron。**能更新店铺 Worker 代码的人也能通过新代码读取这个 Secret。**
- **[独立部署自动归集执行器](docs/merchant-sweep.md#独立部署自动归集执行器)**。D1 版或需要严格隔离密钥时，使用同一账号中的私有 Worker，单独设置 `SWEEP_TREASURY` 和 `SWEEP_PRIVATE_KEY`。请单独限制该 Worker 的编辑和发布权限，店铺 Worker 不保存归集私钥。

**严禁使用收款钱包私钥，勿在店铺页面输入任何私钥。** 内置配置保存后等约一分钟，到「资金归集 → 商家自动归集」检查连接和两个钱包。按网络和代币先选「仅观察」，核对模拟和旧单后再逐项开启自动执行。内置和独立部署共用 `SweepKit`、店铺任务队列和交易检查。两种部署只能选一种，[切换前先暂停规则、核账，再停用旧执行器](docs/merchant-sweep.md#切换执行器)。暂停营业不会暂停归集。

每笔使用独立地址。下单后换地址或切换模式只影响之后的新单。有效期内恰好足额到账并获链上最终确认后，店铺按商品类型发卡、启动采购或等待店主交付。少付、超付、迟付或证据不一致时请核对原订单。过期后才查单时会回查截止区块。归集前的款在订单地址上，不能计为已经转入收款钱包的净收入。一次手动归集最多选 10 条网络、代币、Hub 和收款钱包都相同的路径，签名人需在该网络持有 BNB 或 ETH 支付网络费用。官方执行可能扣除垫付费用。开启官方托管后，可在「店铺设置 → 试算自动归集门槛」核对当前门槛。试算不会改变收费或授予扣款权限。详见[验款规则](docs/payment.md)和[核对归集](docs/sweep.md)。

小额托管单可能需要手动归集。[官方托管限额授权](docs/markets.md#官方托管的限额授权)及配套执行器仅在隔离环境和本地分叉验证，**生产限额代扣尚未启用**。托管单已全额归集但[回执迟到](docs/sweep.md#已归集但净额缺失)时，v4 可对符合条件的订单自动补查，店主也可在订单详情中补查。补查不会重复归集或发货。无法核实的净额留空，请按原链和币种核对钱包。

## 选择供货方式

| 来源 | 店主要准备什么 | 收到款后 |
| --- | --- | --- |
| [文件下载](docs/digital.md#先上架一份文件) | 上传并选用一个文件，单文件最多 64 MiB | 原订单签发短期下载链接，同一原件可重复售卖 |
| [付费内容](docs/digital.md#教程和音视频) | 私有正文，可附一个文件 | 订单解锁对应版本的正文和附件，支持的音视频可在浏览器播放 |
| [API 交付](docs/digital-api.md) | 受信任的接收服务、独立签名密钥、商品 SKU | 调用商家服务开通权益，按订单号去重，向买家显示返回结果 |
| 自有库存 | 用 TXT 补货，或用[通用六列表格](docs/migration.md#通用六列表格)、[Dujiao-Next 八列 CSV](docs/migration.md#dujiao-next-八列-csv) 迁店，核对[卡密批次](docs/retail.md#卡密批次) | 下单时占用库存，核收后自动发放，每单合计最多 10 件 |
| 人工交付 | 设剩余可接单量，可用单个问题或 1–5 个自定义字段收集需求 | 核收后，店主在[待人工交付](docs/retail.md#人工交付与售后)中查看回答并提交结果，每单 1 份 |
| 另一家 CloudShop | 上游授权和 USDT 预存余额 | 按上游批发价原子扣减预存、取码、交付。只开放自有库存作批发 |
| [从 Dujiao-Next 进货](docs/supply.md) | 上游 API 授权和足额的原币种采购余额 | 对可自动交付的规格逐笔采购、查单、取码。无需把上游卡库复制过来 |

**[给 Dujiao-Next 供货](docs/upstream.md)**。为自有自动发卡商品设置最多两位小数的 USDT 分销供货价，在「分销授权」为每家下游单独开通「独角卡 · Dujiao-Next」。下游预存 USDT 后，每笔可采购同一规格 1–10 件。上架前先确认下游能轮询查单取码，本店不发送交付回调。

从 Dujiao-Next 迁入自有库存时，先在原店停售对应批次并普通导出，避免使用会改动卡密状态的出库操作。在「商品库存 → 从表格迁店 → 导入 Dujiao-Next CSV」核对可用且未关联订单的卡密，逐个规格填写商品名和 USDT 售价。原文件只在本机解析。旧商品链接可[逐条设置](docs/migration.md#旧商品链接)，或另用[五列 CSV 批量设置 301 跳转](docs/migration.md#批量迁移旧路径)。

接入上游代售时，可以逐个填写售价、设置统一售价，或选择供货目录本页多款商品「按成本批量加价」。按加价率和固定加价填入各规格的 USDT 售价，逐项核对再提交。非 USDT 货源需手填[换算比例](docs/supply.md#批量定价)。

文件、付费内容、API、人工交付和上游商品均需单独购买，每单一份。采购前核价并复核余额，调价或缺货会影响在售状态。跨站点库存不能保证提前锁定。上游已扣款但结果不明时暂停并核对，避免重复采购。收款地址只用于收钱，不能从该钱包自动充值上游。店主需自行准备采购余额。

## 安装方式与更新

| | 快捷版 | 手动版 |
| --- | --- | --- |
| 存储与定时任务 | SQLite Durable Objects 与 Alarm，0.6.0 的 ShopVault、ShopStore、SweepExecutor 共三个类，无需 Cron | D1 与 Cron |
| 密钥 | 独立的 ShopVault 随机生成，收款地址和 Bot Token 均不能解密库存 | 用 [shop-keys.html](shop-keys.html) 离线生成，另行备份 `SHOP_KEY` |
| 入口 | [网页店](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/web) · [Telegram 或演示店](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop) · [用本版源码部署新店](docs/quick.md#源码快捷部署) | [控制台粘贴](docs/dashboard.md)，源码部署为 `npm run deploy:d1` |

更新请按[原店升级步骤](docs/migration.md#原店升级)操作。两种方案之间不会自动迁移数据。已有 D1 店请继续用 `wrangler.d1.jsonc`，不要把默认配置部署到已有店铺。部署按钮会在自己的 Git 账号中创建独立副本，之后从上游同步更新前需检查改动。

## 免费额度与运行边界

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/)、[SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) 和 [D1](https://developers.cloudflare.com/d1/platform/pricing/) 均有账号额度。源码部署将静态文件交给 Workers Assets，粘贴版由 Worker 同时提供脚本和样式。访问量、查单次数和数据库增长都会影响可用量。两版可参考 [SQLite Durable Objects 和 D1 本地测量、估算与告警](docs/capacity.md)。
- 店铺每分钟的任务优先处理一笔到期工作，验款、采购、归集追踪和库存轮查共用调度。它是小店的兜底，流量集中时要检查积压。独立部署自动归集执行器时还要计入一个 Cron 和一个 SQLite Durable Object 类的用量。免费计划不覆盖链上费用、第三方资源、商品成本或自购域名。
- 每店最多 200 款商品、50 个上游、200 个分销商和 500 个普通优惠码。店主可给[客服和库存员](docs/retail.md#员工与店主提醒)分配独立账号。买家凭会员码享受复购折扣。店铺不提供储值钱包、自动退款、跨币种自动换汇或 Telegram 内数字商品交易。
- 「分销授权 → 推广渠道」最多可建 100 个渠道。买家在同一标签页打开推广链接后，来源最长保留 24 小时。店主可[导出渠道订单明细](docs/retail.md#推广渠道与预计佣金)。只有已核收并交付的零售单才按下单时的比例估算佣金，系统不会自动结算或转账。
- 自有自动发卡和上游商品可按规格手写[英文商品页](docs/retail.md#英文商品页)及搜索标题、摘要。原文变更后，英文页暂停公开，复核后再发布。人工交付商品仅用原文页。
- 可选三种店面配色，管理[帮助文章、店标与商品封面](docs/retail.md#帮助文章与图片)。在[搜索展示](docs/retail.md#店面外观与搜索展示)核对中英文规范网址、结构化数据、站点地图和 `/llms.txt`。订单、取码、工单、员工入口和商家后台禁缓存、禁索引。收录、引用和排名取决于外部平台。
- 快捷版请保留原 Worker、ShopStore、ShopVault、SweepExecutor 及其绑定，手动版请保留 D1 备份、原 `SHOP_KEY`。两者都要备份订单资料及原程序。密钥与数据库绑定，丢失后可能无法恢复库存。切勿将真实卡密、签名密钥或买家凭证放入示例、日志或截图。

## English overview

**CloudShop 0.6.0** starts new stores on database v3 with BSC USDT and a 0.1 USDT retail minimum. Existing v2 stores keep their 1 USDT floor until the owner opts in. After a backup, the owner can [enable additional networks and try the fee calculator](docs/markets.md#english). The first additional option upgrades the store to v4. Across four networks there are seven options, including Base USDC. Buyers pay the same numeric amount in the selected token. Funds stay on that network.

**Before taking orders**, choose Direct, Delegated or Hosted. Quick stores prompt after the claim and key backup. [D1 stores](docs/dashboard.md#english-d1-guide) prompt in the setup form. Existing stores keep their settings, and earlier orders retain their original mode, network, token, Hub and treasury.

Direct uses built-in public nodes. Delegated requires your own [independent read RPCs](docs/payment.md#modes-rpcs-and-checks), starting with `SHOP_RPC_URL` for BSC. In both modes, your shop creates and verifies orders and sweeps funds in your Cloudflare account without a Stapleport backend. Both still use RPCs to call an on-chain contract. By default, they use the shared Collect Hub already deployed on each network.

The source code for the production Collect Hub is private. CloudShop includes neither the contract source nor its deployment scripts. If you already manage a [live, compatible Hub](docs/merchant-hub.md#english), you can pin its address for each network before building the shop. This option is available only in Direct and Delegated modes. Verify earlier orders against their original Hub and sweep different Hubs separately.

**Optional [automatic sweeps](docs/merchant-sweep.md#english)** for Direct and Delegated can run after fulfillment. Hosted uses the official order service and stays outside this queue. Demos disable automation. Choosing a mode, upgrading or adding a key alone never enables a new rule.

- **Embedded in quick stores**. Add just one Secret, `SWEEP_PRIVATE_KEY`, under the shop Worker’s Settings → Variables and Secrets in Cloudflare. Use a dedicated low-balance gas wallet. The executor reuses `SHOP_TREASURY`, which must match the shop’s saved payout address after removing any `eoa:` prefix. The app uses three SQLite-backed Durable Object classes and Alarms without another deployment or Cron. **Anyone who can update the shop Worker can deploy code that reads this Secret.**
- **[Standalone sweep executor](docs/merchant-sweep.md#standalone-sweep-executor)**. For D1 or strict key isolation, use a private Worker in the same account with its own `SWEEP_TREASURY` and `SWEEP_PRIVATE_KEY`. Restrict who can edit and deploy this Worker separately. Keep the gas wallet key out of the shop Worker.

**Never use the payout wallet key or enter private keys on a shop page.** Allow about a minute after saving the embedded Secret, then open `/admin#sweep?merchant=1` to check the connection and both wallets. Observe simulations first, review earlier orders and explicitly enable each network and token. Both deployments share `SweepKit`, the shop queue and transaction checks. Use only one executor and [reconcile before switching](docs/merchant-sweep.md#switch-executors). Pausing sales leaves sweeps active.

Payment finality, delivery and collection are tracked separately. [Checking a late receipt](docs/sweep.md#english) does not repeat delivery. Small payments may require a manual sweep. Fee previews grant no authority to debit funds. Testing of [capped hosted fee authorization](docs/markets.md#optional-hosted-fee-authorization) and execution has been limited to isolated environments and local forks. **Capped debits remain disabled in production.**

[Try the interactive demo](https://shop.stapleport.com/guide/cloudflare/en/#quick-start) or deploy CloudShop to your own Cloudflare account. For a web store, use the [one-field form](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/web). Sign in to Cloudflare, connect Git and select your Git account. Check the option to create a private Git repository (off by default) and enter a new project name.

Set `SHOP_TREASURY` to your public EVM address that can receive BSC USDT. To [claim a new store](docs/quick.md#english-quick-start) once with your own personal wallet (EOA), prefix the address with `eoa:`. Otherwise, use Data Studio. Back up the `admin_` key in a password manager. You can add a Telegram bot later.

- [Digital delivery](docs/digital.md#english) uses the existing storage for private files, paid text and media. An optional [signed API](docs/digital-api.md#english) connects your fulfillment service. Buyers have seven days from checkout to retrieve their purchase.
- Write [English product pages](docs/retail.md#英文商品页) and search snippets for each variant of a code, a file, paid content, an API product without buyer questions or a supplier item. You can also publish [English announcements, buying guides and FAQs](docs/retail.md#英文帮助文章). Changes to the original copy hide the translation until you review and republish it.
- Publish [category guides](docs/retail.md#分类选购页) for either storefront. Choose how much stock detail to show without affecting checkout.
- Track [payment conversion and gross margin](docs/retail.md#本店成本与毛利) using unit costs saved at checkout. Missing costs and non-USDT supply orders are counted separately.
- [Manual delivery](docs/retail.md#人工交付与售后) uses the original product page. Collect requirements with 1–5 custom fields and review answers after payment confirmation.
- [Import a separate CSV](docs/migration.md#批量迁移旧路径) to redirect old public product paths to the matching items with HTTP 301.

[Back up the store](docs/migration.md#upgrading-an-existing-store) before updating the original Worker. Preserve the storage bindings, settings and secrets. Existing v2–v4 stores retain their database version. A scheduled run can upgrade a v1 database to v2 before your first visit. Rolling back the code cannot undo the database upgrade.

## 源码与本地验证

使用 Node.js 22.13 或更高版本，建议 Node 24。先运行 `npm ci`。快捷版本地演示可在 `.dev.vars` 中把上述两项均设为 `demo`，运行 `npm run dev`。手动版使用测试专用的 `SHOP_KEY`，执行 `npm run dev:d1`。开发服务会实际访问配置的支付和供货接口，离线验收优先使用下列隔离测试。

| 命令 | 用途 |
| --- | --- |
| `npm test` | 订单、验款、库存、分销、工单、前端模型和异常路径 |
| `npm run test:digital` | 文件、付费正文及交付接口，含本地 D1 与 SQLite DO 的模拟订单验收 |
| `node test/capacity.mjs --digital` | 逐块上传、核款、取货的 D1 用量样本 |
| `npm run check` | Wrangler dry-run，核对两种入口和资源绑定 |
| `npm run test:quick` | 快捷版实际构建、首次认领、Bot 配对、库存、更新及演示隔离。设置 `CLOUD_SHOP_TEST_ALARM=1` 可等待真实的本地 Alarm |
| `npm run test:sqlite` | 在本地 SQLite Durable Object 中验证触发器、并发库存、回滚与交付 |
| `npm run test:legacy` | 旧店升级与库存、订单兼容 |
| `npm run test:markets` | SQLite DO 与 D1 验证小额店开启多网络、老单兼容和并发下单 |
| `npm run test:merchant` | 本地 workerd 验证快捷版内置与独立部署、D1 版独立部署、仅观察、定时归集、回执重查和每日上限。使用模拟链和临时钱包，无需真实密钥或余额 |
| `npm run test:worker` | 部署构建结果在本地 workerd 和临时 D1 的完整 HTTP 验证 |
| `npm run test:telegram` | 店主机器人在本地 workerd 和临时 D1 的配对、菜单、解绑，Telegram 使用模拟服务 |
| `npm run test:capacity:do` | 测量 SQLite Durable Object 的单品、合单、报表和库存批次行数 |
| `npm run test:capacity` | 测量 D1 读写、查询计划和历史数据增长 |
| `npm run test:local` | 在隔离网络内启用 Wrangler 本地开发服务，检查资源与路由 |
| `npm run test:standalone` | 验收单文件 Worker |
| `npm run installer -- 新目录` | 生成离线安装页、单文件程序和 SHA-256 校验清单，不覆盖现有文件 |

[控制台安装](docs/dashboard.md) · [店铺经营](docs/retail.md) · [自建店主机器人](docs/telegram.md) · [接口契约](docs/api.md) · [表格迁店与升级](docs/migration.md) · [USDT 供货店](docs/peer.md) · [从独角进货](docs/supply.md) · [给独角供货](docs/upstream.md) · [收款](docs/payment.md) · [多链与归集试算](docs/markets.md) · [手动归集与核账](docs/sweep.md) · [商家自动归集](docs/merchant-sweep.md) · [第三方组件许可](THIRD_PARTY_NOTICES.md)
