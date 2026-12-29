# CloudShop 原店升级与表格迁店

[English upgrade guide](#upgrading-an-existing-store) · [快捷版安装](quick.md) · [D1 安装](dashboard.md)

**[CloudShop 0.6.0](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0)、0.5.0、0.4.0 和 0.3.0** 新店使用 v3，**0.2.0** 新店使用 v2。更新程序前，请先核对原店的数据库版本。下表中的 v1–v4 是店铺数据库的 `app_meta.version`，与程序版本、Wrangler 的 Durable Objects 迁移标签和收款设置修订号分别管理。

| 操作 | 完成后的数据库 | 零售底价 | 新零售订单 |
| --- | --- | --- | --- |
| 0.2.0 新店，或升级时首次校验原公开版 v1 库 | v2 | 1 USDT | BSC USDT |
| 0.6.0、0.5.0、0.4.0、0.3.0 新店，或 v2 店主确认[小额零售升级](#小额零售升级) | v3 | 0.1 USDT | BSC USDT |
| v3 店主首次保存[其他收款选项](#多链收款升级) | v4 | 0.1 USDT | 保留 BSC USDT，可另选网络与币种 |

原店按[原店升级](#原店升级)操作。从其他店迁入未售卡密，先[划定批次](#先确定批次)，再选[通用六列表格](#通用六列表格)或 [Dujiao-Next 八列 CSV](#dujiao-next-八列-csv)。保留旧商品网址另用[五列跳转表](#批量迁移旧路径)。三种表格均不能恢复整店。

## 原店升级

**0.6.0 数字交付**。升级前在隔离副本验证。首次完成库身份校验的访问或定时任务会建立交付相关表、索引和触发器，保留兼容的 v2、v3、v4 收款库版本、底价、旧库存和旧订单。原 v1 库仍按下述规则先升级至 v2。备份需覆盖完整数据库、当前程序及原密钥或快捷版绑定。切回不认识新交付类型的旧程序会影响新订单，先停止接单并核对履约和取货期限。文件原件另存。API 交付还应备份接收方去重记录，换配置遵循[接收端规则](digital-api.md#配置商店)。

快捷版与 D1 版之间不会自动迁移。旧的试验库即使版本号相同，也可能缺少英文商品页或人工表单等结构。自行改过表结构或用过试验版时，先在隔离副本核对兼容性。升级与失败回滚测试使用本地 SQLite Durable Objects 和 D1 的合成数据。真实店铺容量、线上建单、支付和归集成本仍需单独验证。

**升级保留原店收款方案。** 只有首次开店才须选择钱包直连、自托管或第三方委托、官方托管。已开账单仍按原收款方案、收款地址、网络、代币、通道和 Hub 处理。直连和委托可选[商家自动归集](merchant-sweep.md)，只升级店铺不会开启自动执行。

**委托收款请先核对节点。** 如果原店使用 Stapleport 域名的 RPC，升级前请为相应网络换用[独立的 HTTPS 只读节点](payment.md#选择收款方式)，并复查旧单。仅修改店名或暂停营业可保留原方案。重新选择委托或创建委托新单时会检查独立节点。

1. **核对原库。** 在 ShopStore 的 `store` 或所绑定的 D1 执行只读查询 `SELECT version FROM app_meta WHERE id=1`。原公开版 `7dbc0dd` 应返回 `1`，未升级的 0.2.0 店应返回 `2`。在「店铺设置」关闭「开放营业」，核对待付款、待交付、待复核和待归集的订单。暂停营业后旧订单仍可能到账或变更状态。若已启用商家自动归集，请另行暂停每条规则。暂停不会撤回已登记的交易，核清原链回执和国库入账后再升级。
2. **在部署前完成备份。** 保存原程序、配置、完整数据库备份及配套密钥的恢复资料，记下备份时间并核实能否恢复。快捷版保留原 ShopStore、ShopVault、已有的 SweepExecutor 及其绑定，店铺加密密钥在 ShopVault。手动版保留原 `DB` 指向的 D1、原 `SHOP_KEY` 和 Cron，源码部署继续用 `wrangler.d1.jsonc`。单靠 `admin_` 管理钥匙或订单 CSV 无法还原加密库存。
3. **更新原 Worker。** 保留原店网址。不要点新店部署按钮、改绑空库、重建对象或重新生成密钥。快捷版按下方说明核对 `wrangler.jsonc` 后用 `npm run deploy`。D1 源码版核对原库 ID 后用 `npm run deploy:d1`。程序与页面资源同时更新。D1 粘贴版从[同版安装包](dashboard.md)复制完整程序。首次校验 v1 库时会自动升级至 v2，定时任务也可能先触发。更新到 0.6.0 时，兼容的 v2、v3、v4 库保持原版本。重新登录原 `/admin` 后复查版本，勿手改版本号。
4. **核对后再营业。** 检查收款地址、验款方式、开店自检、原订单和商品的可售、占用、已售数量。从 v1 升级后，在「卡密批次」中，每款商品的旧卡密各归入一个「升级前库存」批次，无法还原原来的导入日期或批次。核对工单、优惠、机器人及供货关系后再开放营业。

若看到空店、`key_mismatch` 或升级异常，请暂停新购和导入，保留旧订单访问途径，核对原数据库、密钥、配置及版本。回滚程序前先暂停全部归集规则、核清在途交易并停用自动归集执行器。**仅切回旧程序无法撤销数据库升级。** 恢复旧备份前，从备份时间起逐笔核对付款、发货、采购扣款、库存变化和在途归集，避免遗漏订单、重复采购或重复发卡。

### 0.6.0 的执行器与迁移

- **快捷版保留原 Worker 名、绑定和迁移历史。** 保留 `v1` 的 `SHOP_VAULT` → `ShopVault` 和 `SHOP_STORE` → `ShopStore`。对照 0.6.0 的 `wrangler.jsonc` 补齐 `SWEEP_ENGINE` → `SweepExecutor` 及追加迁移 `v2`（`new_sqlite_classes: ["SweepExecutor"]`）。共三个 SQLite Durable Object 类，继续用 Alarm，无需 Cron。此处的 `v2` 不会改变 `app_meta.version`。
- **已有独立执行器**。在[同版源码和原配置](merchant-sweep.md#用同版源码独立部署)上更新原私有 Worker，别再新建。独立执行器保留自身的 `v1`、`SWEEP_ENGINE` → `MerchantSigner`、`SHOP_QUEUE` → 本店 `MerchantQueue`、每分钟 Cron 和原有两项配置 `SWEEP_PRIVATE_KEY`、`SWEEP_TREASURY`。店铺 Worker 不添加该私钥。D1 店继续用独立部署，勿给 D1 店铺配置快捷版的绑定或迁移。
- **首次使用内置方式**。升级店铺后按[内置自动归集执行器](merchant-sweep.md#内置自动归集执行器)设置。若从独立部署切换，先将全部观察和自动规则改为手动，核清所有在途交易，停原执行器的 Cron，距最后一次连接超过 10 分钟后再配置内置密钥。反向切换先移除原店铺的归集密钥，完整顺序见[切换执行器](merchant-sweep.md#切换执行器)。
- **恢复前核对**。保留店内规则、任务与交易哈希，勿用旧备份重新发送。在店铺和独立执行器的源码中保留[商家自管 Hub](merchant-hub.md)的历次地址。核对收款地址、独立 Gas 钱包和未结旧单，包含切换方案或停用币种前已交付的直连与委托订单。按链和代币先保存「仅观察」，再逐项确认自动执行。官方托管单不加入该队列。

## 小额零售升级

新店空库直接建立 v3。已有 v2 店保留原价下限，普通访问、调度和重新登录都不会启用小额零售。v3、v4 的商品价、活动价、每档起购总额和优惠后实付最低 0.1 USDT。分销预存仍走 BSC USDT，最低 1 USDT。

1. 按[原店升级](#原店升级)的备份流程保留程序、数据和密钥恢复资料。升级前核对优惠券及会员折扣。原商品价格不会被改写，不过旧优惠可能开始适用于实付不足 1 USDT 的订单。
2. 选择低流量时段，在「店铺设置 → 零售底价」展开「启用 0.1 USDT 零售底价」。填写管理钥匙后确认升级。继续使用原底价时无需操作。
3. 升级在一个批次中核对原结构，依次重建商品、订单、阶梯价、活动价、购物车行这五张表，保留原行号与内容，并恢复索引及触发器。所需时间和临时空间随历史数据量增加。自定义关联、未知结构、容量或执行时限可能阻止升级。
4. 重新查看 `app_meta.version` 和管理台的 `retailMinimum`。成功时应为 `3` 与 `"0.1"`。核对库存、旧单、待付款订单和卡密关联。失败时保持 v2 原规则，勿手改版本。提交结果不明时先复核当前版本。成功后没有直接降级入口。

## 多链收款升级

1. 在 v3 正式店核对备份、已保存的收款方案与地址。在「店铺设置 → 收款网络与币种（可选）」保留 BSC USDT，首次至少增选一项。逐链确认能控制同一收款地址并接收[所选代币](markets.md)。使用委托收款时先按[收款方案](payment.md#选择收款方式)配置每条链的 RPC。演示店无法开通。
2. 勾选钱包确认项，输入管理钥匙，点「保存收款网络与币种」，再核对网络、币种和钱包后确认。首次保存会在一个批次中给 `orders` 添加 `market`，给 `shop` 添加 `payment_markets` 和 `market_revision`，建立回执索引与订单保护触发器，记录变更并更新库版本。升级前的订单仍按原 BSC USDT 路径处理。
3. 重读 `app_meta.version`，成功应为 `4`。后台 `paymentMarkets.version` 从 `1` 起计，后续修改会递增。若提示 `market_changed`、报错或结果不明，先刷新收款设置并重查版本、钱包和已选项。首次升级批次回滚时仍为 v3。不要直接重放旧请求。
4. 在「开店自检」逐项检查，并刷新中英文店面和购物车，复核旧单与新选项。自定义客户端创建 v4 零售订单时要提交 `marketId` 和 `expectedAmount`。停用可选项只影响新订单，**仅保留 BSC USDT 仍是 v4**。换钱包前先这样保存，再更换地址并重新确认选项。旧单的查款、归集和回执仍需原网络及相应 RPC。不要回退到 0.2.0 程序。

## Upgrading an existing store

- **Back up first.** Pause new sales. If using merchant-run sweeps, pause each rule separately and reconcile in-flight transactions before updating. Record open orders and save the original code, full database, settings and key recovery material. Keep the Worker URL. Quick stores need the original ShopStore, ShopVault and any existing SweepExecutor bindings. D1 stores need the original `DB`, `SHOP_KEY` and Cron. Never use a new-store button to update a store. For source installs, deploy code and assets together using [`npm run deploy` for quick stores](quick.md#quick-deployment-from-source) or [`npm run deploy:d1` for D1](dashboard.md#english-d1-guide). For a pasted D1 install, replace the full bundle. Pause all sweep rules, reconcile pending transactions and stop the executor before rolling back code. Reverting code alone cannot undo a database upgrade. Reconcile all payments, deliveries, purchases, inventory changes and sweeps since the backup before any restore.
- **Digital delivery in 0.6.0.** Test on an isolated copy first. The first successful database check, including a scheduled check, adds delivery tables, indexes and triggers. The normal v1 to v2 migration still applies. Keep the original files and the [receiver’s order deduplication records](digital-api.md#english). Before reverting to older code, stop new orders and review pending fulfillment and buyer retrieval deadlines.
- **Upgrading preserves your payment mode.** Only new stores must choose Direct, Delegated or Hosted during initial setup. Each invoice keeps its original mode, treasury, network, token, channel and Hub. Upgrading alone never enables [merchant-run sweeps](merchant-sweep.md#english) for Direct and Delegated.
- **Check Delegated RPCs.** If a shop uses an RPC on a Stapleport domain, switch each affected network to an [independent HTTPS read RPC](payment.md#modes-rpcs-and-checks) before upgrading and recheck old orders. Renaming or pausing a store can preserve the old mode. Selecting Delegated again or creating new Delegated orders requires independent RPCs.
- **Quick stores upgrading to [CloudShop v0.6.0](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0).** Before deployment, retain the Worker name, migration history and `v1` bindings `SHOP_VAULT` → `ShopVault` and `SHOP_STORE` → `ShopStore`. Match the new `wrangler.jsonc` by adding `SWEEP_ENGINE` → `SweepExecutor` and appending migration `v2` with `new_sqlite_classes: ["SweepExecutor"]`. All three SQLite-backed Durable Object classes run in one app using Alarms without Cron. This migration tag leaves `app_meta.version` unchanged.
- **Existing standalone sweep executor.** Upgrade the original private Worker in place using [matching source and configuration](merchant-sweep.md#deploy-from-matching-source). Retain its own `v1` migration, `SWEEP_ENGINE` → `MerchantSigner`, `SHOP_QUEUE` → the shop’s `MerchantQueue`, one-minute Cron and `SWEEP_PRIVATE_KEY` and `SWEEP_TREASURY` settings. Keep the gas key out of the shop Worker. D1 shops support only standalone deployment. Skip the quick store bindings and migrations on D1.
- **First embedded setup.** After upgrading the quick store, follow the [embedded executor guide](merchant-sweep.md#embedded-automatic-sweep-executor). To switch from standalone, set all observe and automatic rules to manual, reconcile all outstanding transactions, stop the old executor’s Cron and wait more than ten minutes after its last connection before adding the embedded key. In the opposite direction, remove the old shop’s sweep key at the corresponding step. See [switching steps](merchant-sweep.md#switch-executors).
- **Before resuming automation**, retain rules, jobs and transaction hashes and avoid resending from a backup. Retain earlier [merchant-managed Hub](merchant-hub.md#english) addresses in the shop and standalone executor builds. Verify both wallets and review eligible delivered Direct and Delegated orders, including orders placed before a mode change or token was disabled. Save each rule in observe mode before enabling automation. Hosted orders stay outside this queue.
- **Check the database.** Run `SELECT version FROM app_meta WHERE id=1` in ShopStore (`store`) or D1 before and after deployment. CloudShop 0.2.0 starts at v2, with a 1 USDT retail minimum. CloudShop 0.6.0 upgrades v1 to v2 on first validation, including a scheduled run, and preserves compatible v2, v3 and v4 databases. Versions 0.3.0, 0.4.0, 0.5.0 and 0.6.0 start new stores at v3. On v2, review discounts, allow extra space for rebuilding five tables, then use 「店铺设置 → 零售底价 → 启用 0.1 USDT 零售底价」 and confirm with the admin key if you want v3. Distributor deposits stay on BSC USDT with a 1 USDT minimum.
- **Enable [additional payment options](markets.md) on v3.** Under 「店铺设置 → 收款网络与币种（可选）」 keep BSC USDT and add at least one option. Verify control of the same wallet for every chain and token. Configure each [delegated RPC](payment.md#modes-rpcs-and-checks) first. Tick the acknowledgement, enter the admin key and confirm. Check for v4 and test each option under 「开店自检」. The settings revision starts at 1 and is separate from the schema version. If a save conflicts or times out, refresh settings and recheck the schema before retrying. Local tests used synthetic data only.
- **Keep v4-compatible software.** Even after saving BSC USDT alone, new retail orders require `marketId` and `expectedAmount`. Save BSC USDT alone before changing wallets. Keep the old routes and RPCs available for open orders, sweeps and receipts. Changing code alone cannot undo a database upgrade.

## 从表格迁入未售库存

适合迁入多款自有自动发卡商品。原店的订单、账户、工单和上游授权保留在原系统。店主需核实卡密状态和转售权限。

### 先确定批次

在旧站划出专属批次并停止销售，检查已售、待付款、已占用、退款争议和失效状态。无法确认的条目留在旧系统处理。保留原记录及备份。

两种表格都在本机浏览器解析，原文件不会上传。每份最多 2 MiB、2,000 条数据、200 个待迁入 SKU，店内总商品上限为 200 款。确认后才会把商品资料和选定的未售卡密分批发给本店 Worker，卡密加密存入本店数据库。

### 通用六列表格

在商家后台「商品库存 → 从表格迁店」下载 CSV 模板或复制 TSV 表头。将未售卡密整理为 UTF-8 CSV 或 TSV，首行放完整的六个小写列名，其他列移除。用表格软件打开时将 SKU 和卡密设为文本，以保留前导零和长数字。自行换算并核对 USDT 售价，价格列仅填十进制数字。

#### 格式示例

下列内容不可兑换。每个卡密一行，每种商品固定一个区分大小写的 SKU。同一种商品的名称、分类、说明和售价应一致。

```csv
sku,name,category,description,price,code
BOOK-01,排版手册,出版,含示例文档,2.5,EXAMPLE-ONLY-001
BOOK-01,排版手册,出版,含示例文档,2.5,EXAMPLE-ONLY-002
ICON-01,图标包,素材,"含 SVG, PNG",5,EXAMPLE-ONLY-003
```

| 列 | 校验 |
| --- | --- |
| `sku` | 英文字母、数字、点、下划线、短横线，1–48 位 |
| `name` | 商品名，1–80 |
| `category` | 分类，最多 32，可空 |
| `description` | 公开描述，最多 800，可空 |
| `price` | USDT 单价上限 1000000，最多六位小数。v2 最低 1，v3 和 v4 最低 0.1 |
| `code` | 单行卡密，1–500，无首尾空格。表内不可重复或跨商品重用 |

CSV 用逗号分列，TSV 用制表符。支持 UTF-8 BOM。含逗号的 CSV 字段用英文双引号包住，字段内的双引号写成两个双引号。拒绝其他列和空数据行。选择文件后进入[迁店预览](#核对并上架)。

### Dujiao-Next 八列 CSV

1. 停止原店销售和分配这批库存，在「卡密管理」使用普通 CSV 导出，保留原始 UTF-8 文件。**不要选择「出库」，以免把卡密标记为已用或删除卡密。** 本店导入页不会连接原店或更改原店库存。
2. 首行必须且只能包含示例中的八个小写列名，顺序不限。旧版文件缺少状态或订单列时，先回原店逐条核实，再将确认未售的卡密整理成[通用六列表格](#通用六列表格)。不要自行补写可用状态。
3. 在本店「商品库存 → 从表格迁店」点「导入 Dujiao-Next CSV」，入口为 `/admin#products/migration/dujiao`。选择文件，在「筛选结果」核对可用与跳过数量。**只取 `status` 为 `available` 且 `order_id` 为空的卡密。** 已占用、已使用、状态未知及带订单号的记录都会跳过，订单号填 `0` 也不算空。
4. 在「补全商品资料」按 `product_id` 和 `sku_id` 的组合核对分组。每组自动生成可修改的本店 SKU，例如商品 42 的规格 7 对应 `dj-42-7`。每组使用不同的 SKU，手填公开商品名和 USDT 零售价，可选填分类和说明。保留对应关系，方便下次补货或重试。
5. 如提示本店已有同 SKU 商品，先核实确属同一规格。点「沿用本店资料」会覆盖本组表单中的名称、单价、分类和说明。再次核价后点「预览迁店」，此时尚未入库。

下面的示例只有第一条可迁入。第三条虽为 `available`，但已关联订单。

```csv
id,secret,status,product_id,sku_id,order_id,batch_id,created_at
101,EXAMPLE-ONLY-101,available,42,7,,9,2026-01-10 09:00:00
102,EXAMPLE-ONLY-102,used,42,7,12,9,2026-01-10 09:00:00
103,EXAMPLE-ONLY-103,available,42,7,13,9,2026-01-10 09:00:00
```

文件内的卡密编号 `id` 必须是唯一的正整数。待迁入记录的商品编号须为正整数，规格编号可为 `0` 或正整数。卡密为空、编号重复或任何两行卡密相同都会阻止整份导入，**即使重复项分属不同状态**。请回原店核对这些行的销售记录。原批次号、创建时间和订单号不会作为本店库存记录迁入。

### 核对并上架

两种入口都在「迁店预览」核对分组、行号、售价及新建或补货状态。若某条卡密被原样复制成 SKU、名称、分类或说明中的一整行，预览会阻止导入。仍需逐项确认公开资料没有混入隐私内容。确认未售、仅供本店使用且已按 USDT 重新定价后，勾选确认并点「确认迁入」。

- 每次只提交一个 SKU，最多 25 条。一个请求内同时写入商品及加密库存。中断后已完成的批次会保留，可点「重试未完成批次」。若页面已关闭，重新选择原表，保持本店 SKU 和商品资料一致。
- 重传时按迁店 SKU 核对名称、分类、说明和价格，只补充新卡密。重复码保留原批次和状态。商品资料已更改时，先核对差异或到原商品用「补货」，不要临时换 SKU 掩盖冲突。
- **新建商品默认下架。已有上架商品在补入库存后可立即售出。** 如需复核，先下架已有商品。在「卡密批次」对照实增数和状态，再到「商品库存」核对售价、余量、兑换说明和售后方式。每个 SKU 对应一款商品。规格组、规格名称、限购和阶梯价在导入后[分别设置](retail.md#商品与规格)。
- 本次有新建商品时，点「迁店完成 → 复核待上架商品」，也可在「商品库存 → 批量管理」筛选「迁店商品」和「已下架」。结果包含历次迁入后仍下架的商品，先按 SKU 核对，避免误上架。勾选 1–50 款有货商品，选择「上架」并点「预览变更」，逐项确认后提交。还可[批量改分类和零售价](retail.md#批量管理)，改动后重传原表时请先核对资料差异。
- 需要从供货商实时购买时，改用[店间预存](peer.md)或[独角上游](supply.md)。不要将供货目录中的库存数量当作自己已持有的卡密。

迁入的卡密不会自动生成译文。先定好分类和规格，再到「搜索展示 → 英文商品页」为自有自动发卡和上游供货商品按规格[手写英文资料](retail.md#英文商品页)。原商品名称、分类、说明、规格组或规格名称变更后，英文页暂停公开，需复核后重新发布。原店的人工服务另建[人工交付商品](retail.md#人工交付与售后)，在「买家需求 → 自定义表单」设置 1–5 个字段。人工交付仅用原文页，勿将旧订单的回答写进公开问题或选项。

## 旧商品链接

在「搜索展示 → 旧商品链接」打开 `/admin#discovery/redirects`。少量链接点「新增链接」，选择本店对应商品和规格。多条链接可[批量迁移](#批量迁移旧路径)。**只处理自己有权管理的域名。先保留原订单、付款与售后访问途径，再调整旧域名路由。** 订单号、账号、查单凭证和工单不会随跳转迁移。

旧路径区分大小写，保留开头的 `/`，去掉域名、查询参数、片段和末尾斜线。支持以下两种格式，其他路径需在原域名另作安排。

- [原版独角数卡](https://github.com/assimon/dujiaoka/blob/master/routes/common/web.php)的 `/buy/18`，编号为 1–20 位数字，首位不能是 0。
- [Dujiao-Next](https://github.com/dujiao-next/dujiao-next/blob/main/frontend/user/src/router/index.ts) 的 `/products/illustration-pack`，末段为 1–96 个字符，以字母或数字开头，可用中文、组合标记、点、下划线和短横线。可粘贴编码路径。

### 批量迁移旧路径

1. 点「批量迁移」。首次添加点「下载模板」，本店商品和规格已预填。修改现有规则点「导出规则」，保留最新版本。使用 UTF-8 编码的 `.csv`，英文逗号分隔，最大 1 MiB。每批最多 400 条非空路径，**全店最多 400 条，停用也占名额。保存后的旧路径不能删除或改名，只能改目标或启停。**
2. 保留以下五列表头，每条旧路径一行。一个旧地址只能指向一个商品和规格。若一款商品有多个旧地址，可复制该行，为每行填不同的 `path`。

   | 列名 | 填法 |
   | --- | --- |
   | `path` | 填旧商品路径，如 `/buy/18`。留空整行跳过，已保存的规则保持不变 |
   | `product_id` | 沿用本店模板中对应规格的 `p_` 开头的完整 ID。旧店编号、迁店 SKU 和网址都不能替代 |
   | `enabled` | `1` 启用，`0` 停用。目标尚未上架时先填 `0`，上架后再启用 |
   | `version` | 新增填 `0`，修改原规则保留导出时的版本 |
   | `product_name` | 仅供核对，修改此列不会改变跳转目标或商品名 |

   例如，下表将两个旧地址指向同一款商品，先停用以便复核。示例 ID 请换成本店模板里的实际值。

   ```csv
   path,product_id,enabled,version,product_name
   /buy/18,p_0123456789abcdef0123456789abcdef,0,0,插画包
   /products/illustration-pack,p_0123456789abcdef0123456789abcdef,0,0,插画包
   ```

3. 点「选择文件」，在本机预览「新增、修改、不变、冲突」。按行号检查旧路径、目标规格和启停状态。重复路径、无效目标或过期修改会阻止整批写入。修正后重新选文件，逐行核对并勾选 301 确认框，点「确认导入」。仅提交新增和修改的规则。
4. 若提交时提示冲突或未能确认结果，先「刷新规则」核实已保存的映射。需要修改时重新导出，用最新版本再预览。不要反复提交旧文件。

### 核验跳转与双语页面

1. 访问已启用的旧地址，应收到 301，下一跳直接到同一域名的 `/p/商品ID`，不带旧查询参数。请求必须先到达本店。跨域迁站还需在旧域名配置到新域名的跳转，避免把所有旧地址都导向首页。
2. 未配置、停用或目标下架时，旧路径返回 404。若下架前规则已启用，重新上架即恢复跳转。永久跳转可能已被缓存，修改后用新的浏览器会话复核。
3. 核对最终商品页的名称、规格、价格、库存与售后入口。已发布译文的商品应能切换到 `/en/p/商品ID`。在「搜索展示」核对两页各自的规范网址，检查 `/sitemap.xml` 与 `/llms.txt` 列出公开新页且无旧路径。按 [Google 迁站指引](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes) 跟踪抓取和 404。迁站不能保证保留排名或获得 AI 引用。

[快捷开店](quick.md) · [手动 D1 安装](dashboard.md) · [卡密批次](retail.md#卡密批次) · [接口契约](api.md)
