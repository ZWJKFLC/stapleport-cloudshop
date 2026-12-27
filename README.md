# CloudShop · 用自己的 Cloudflare 账号开数字商店

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop)

**自有域名或免费子域名 · 店主自己的 Telegram Bot · BSC USDT 收款 · 自动发卡**

A self-hosted digital goods store on Cloudflare Workers. [Quick start in English](docs/quick.md#english-quick-start)

销售有权分发的授权码、兑换码等数字商品。可从表格迁店、接入上游、管理订单、工单和分销。商品与付款页用独立浏览器打开，机器人提供店主私聊菜单。每个部署是一家店。

## 两项配置开店

1. 在 [@BotFather](https://t.me/BotFather) 新建本店专用 Bot。点击上面的部署按钮，登录 Cloudflare、连接 GitHub，建议勾选私有仓库，给新 Worker 取名。只在自己的 Cloudflare 部署页填写下表两项 Worker Secret。
2. 部署完成后打开本店 `/admin`。打开 [Durable Objects](https://dash.cloudflare.com/?to=/:account/workers/durable-objects) → 本店的 **ShopStore → Data Studio**。输入 `store`，选「使用此名称」→「探索」。从 `shop_activation` 复制 `activation_code`，返回后台认领一次，备份 `admin_` 管理钥匙。登录后可配对自己的 Bot，也可以先选货源。

| 部署字段 | 填写内容 |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | BotFather 给出的完整 Bot Token，仅供本店 Worker 使用 |
| `SHOP_TREASURY` | 自己控制的 BNB Smart Chain 收款公开地址，`0x` 开头，后接 40 个十六进制字符 |

无需输入钱包私钥、助记词、Cloudflare API Token 或预先生成的店铺密钥。只想看界面时，可以把两项都填成 `demo`，部署一间永久只读的演示店。正式开店需另建部署。

[详细步骤和故障排查](docs/quick.md) · [无机器人、无 Git 的手动 D1 安装](docs/dashboard.md)

## 跑通第一笔订单

1. **核对店铺**。快捷版首次访问会自动建好空店。登录后到「店铺设置」填写店名和售后方式，检查 BSC 收款地址。新店默认官方托管，也可以换成下方另外两种模式。
2. **检查运行状态**。在「开店自检」检查链上读取和后台任务。新店等约一分钟后复查。核对无误后再对外分享商品。
3. **确认货源**。自有商品可以导入每行一条的 TXT 或[从表格迁店](docs/migration.md)。也可以对接[供货店](docs/peer.md)或 [Dujiao-Next](docs/supply.md)。公开商品页为 `/p/商品ID`。售后信息、标题、说明和库存状态会公开，切勿把卡密写进商品资料。
4. **买家付款**。仅接受 BSC 56 的 USDT，按订单给出的专属地址、金额和截止时间转账。每单至少 1 USDT。商品页展示的标价和优惠会在下单时再次核验。等待链上最终确认，保持页面可见可加快查单。关闭页面后还有定时任务继续处理。
5. **核对交付和归集**。买家在原浏览器的「本机订单」内取码，凭证自下单起有效 7 天。及时保存交付内容，清除站点数据或更换浏览器会失去本机访问凭证。可在订单内联系商家。商家在「订单」核对到账和售后，在「资金归集」处理余款。单凭截图、交易哈希或订单号都不能取码。

## 用自己的 Telegram 机器人快捷开店

按[自建机器人步骤](docs/telegram.md)用 BotFather 为本店创建一个 Bot。将 `TELEGRAM_BOT_TOKEN` 仅存入店主自己的 Worker Secret。用管理钥匙登录本店 `/admin#telegram`，点「连接我的机器人」。10 分钟内在自己的 Bot 点 Start，回原后台核对账号 ID、输入 6 位配对码。绑定后私聊会显示开店菜单，也可手动发送 `/openstore`。

机器人与网页共用店主自己的 Worker 和数据库。私聊可选货源，用 `/stock`、`/orders`、`/tickets` 看经营摘要。管理和买家支付仍在独立网页完成。不接机器人也能完整使用网页店。

## 三种收款方案

| 后台选择 | 建单与验款 | 归集选择 |
| --- | --- | --- |
| 钱包直连 | 店铺通过内置 BSC 只读节点计算订单地址、保存并核验链上收款 | 钱包批量签名，或另配自动执行器 |
| 自托管或第三方委托 | 店铺记单，使用自己配置的 `SHOP_RPC_URL` 查询 | 钱包、自有执行器或单独委托。查询网关没有签名能力 |
| 官方托管，默认 | 在 Stapleport 订单服务登记、查单，店铺独立核对链上证据 | 符合预算和执行条件时由官方执行器代归集，也可手动处理 |

每笔使用独立地址。下单后换地址或切换模式只影响之后的新单。有效期内最终恰好足额才自动交付，少付、超付、迟付、证据不一致进入复核。过期后才查单时会回查截止区块。归集前的款在订单地址上，不能计为已经转入收款钱包的净收入。一次手动归集最多选 10 条同一收款钱包的路径，签名人需有 BNB 支付网络费用。官方执行可能扣除垫付费用。详见[验款规则](docs/payment.md)和[核对归集](docs/sweep.md)。

## 选择供货方式

| 来源 | 店主要准备什么 | 收到款后 |
| --- | --- | --- |
| 自有库存 | 未售、未占用、有权分发的专属卡密 | 按订单占用库存，足额后交付，每单 1–10 份 |
| 另一家 CloudShop | 上游授权和 USDT 预存余额 | 按上游批发价原子扣减预存、取码、交付。只开放自有库存作批发 |
| Dujiao-Next | 上游 API 授权和足额的原币种采购余额 | 对可自动交付的规格逐笔采购、查单、取码。无需把上游卡库复制过来 |

导入目录时可以逐个填写售价、设置统一售价，或选择本页多款商品「按成本批量加价」。按加价率和固定加价填入各规格的 USDT 售价，逐项核对再提交。非 USDT 货源需手填[换算比例](docs/supply.md#批量定价)。

供货商品每单一份。采购前核价并复核余额，调价或缺货会影响在售状态。跨站点库存不能保证提前锁定。上游已扣款但结果不明时暂停并核对，避免重复采购。收款地址只用于收钱，不能从该钱包自动充值上游。店主需自行准备采购余额。

## 安装方式与更新

| | 快捷版 | 手动版 |
| --- | --- | --- |
| 存储与定时任务 | SQLite Durable Objects 与 Alarm | D1 与 Cron |
| 密钥 | 独立的 ShopVault 随机生成，收款地址和 Bot Token 均不能解密库存 | 用 [shop-keys.html](shop-keys.html) 离线生成，另行备份 `SHOP_KEY` |
| 入口 | [Cloudflare 部署按钮](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop)，源码部署为 `npm run deploy` | [控制台粘贴](docs/dashboard.md)，源码部署为 `npm run deploy:d1` |

更新请使用原 Worker 和原存储。两种方案之间不会自动迁移数据。已有 D1 店请继续用 `wrangler.d1.jsonc`，不要把默认配置部署到已有店铺。部署按钮会在自己的 Git 账号中创建独立副本，之后从上游同步更新前需检查改动。

## 免费额度与运行边界

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/)、[SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) 和 [D1](https://developers.cloudflare.com/d1/platform/pricing/) 均有账号额度。源码部署将静态文件交给 Workers Assets，粘贴版由 Worker 同时提供脚本和样式。访问量、查单次数和数据库增长都会影响可用量。手动版可参考 [D1 本地测量、估算与告警](docs/capacity.md)。
- 每分钟的任务优先处理一笔到期工作，验款、采购、归集追踪和库存轮查共用调度。它是小店的兜底，流量集中时要检查积压。免费计划不覆盖链上费用、第三方资源、商品成本或自购域名。
- 列表最多 200 款商品、50 个上游、200 个分销商和 500 个优惠码。目前支持单店主管理和可选的私聊摘要。没有会员体系、自动退款、跨币种自动换汇或 Telegram 内数字商品交易。
- 公开页提供服务端 HTML、JSON-LD、站点地图、robots 和 `/llms.txt`。快捷版空店和演示店不提交商品列表，首次上架后商品链接才会出现。订单、取码、工单、商家后台禁缓存、禁索引。收录、引用和排名取决于外部平台。
- 快捷版请保留 ShopStore、ShopVault 和原 Worker，手动版请保留 D1 备份、原 `SHOP_KEY`。两者都要备份订单资料及原程序。密钥与数据库绑定，丢失后可能无法恢复库存。切勿将真实卡密、签名密钥或买家凭证放入示例、日志或截图。

## 源码与本地验证

使用 Node.js 22.13 或更高版本，建议 Node 24。先运行 `npm ci`。快捷版本地演示可在 `.dev.vars` 中把上述两项均设为 `demo`，运行 `npm run dev`。手动版使用测试专用的 `SHOP_KEY`，执行 `npm run dev:d1`。开发服务会实际访问配置的支付和供货接口，离线验收优先使用下列隔离测试。

| 命令 | 用途 |
| --- | --- |
| `npm test` | 订单、验款、库存、分销、工单、前端模型和异常路径 |
| `npm run check` | Wrangler dry-run，核对两种入口和资源绑定 |
| `npm run test:quick` | 快捷版实际构建、首次认领、Bot 配对、库存、更新及演示隔离。设置 `CLOUD_SHOP_TEST_ALARM=1` 可等待真实的本地 Alarm |
| `npm run test:sqlite` | 在本地 SQLite Durable Object 中验证触发器、并发库存、回滚与交付 |
| `npm run test:worker` | 部署构建结果在本地 workerd 和临时 D1 的完整 HTTP 验证 |
| `npm run test:telegram` | 店主机器人在本地 workerd 和临时 D1 的配对、菜单、解绑，Telegram 使用模拟服务 |
| `npm run test:capacity` | 测量 D1 读写、查询计划和历史数据增长 |
| `npm run test:local` | 在隔离网络内启用 Wrangler 本地开发服务，检查资源与路由 |
| `npm run test:standalone` | 验收单文件 Worker |
| `npm run installer -- 新目录` | 生成离线安装页、单文件程序和 SHA-256 校验清单，不覆盖现有文件 |

[控制台安装](docs/dashboard.md) · [自建店主机器人](docs/telegram.md) · [接口契约](docs/api.md) · [表格迁店](docs/migration.md) · [USDT 供货店](docs/peer.md) · [独角上游](docs/supply.md) · [收款](docs/payment.md) · [归集](docs/sweep.md) · [第三方组件许可](THIRD_PARTY_NOTICES.md)
