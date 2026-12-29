# 用 Cloudflare 部署自己的数字商店

**网页店只填一次 EVM 公开收款地址 `SHOP_TREASURY`。** 一个应用即可开店，默认只收 BSC USDT，零售底价 0.1 USDT。下方按钮跟随 `web` 和 `main` 公开分支。要固定使用 [CloudShop v0.6.0](https://github.com/ZWJKFLC/stapleport-cloudshop/tree/v0.6.0)，请按[源码快捷部署](#源码快捷部署)操作，已有店铺先读[原店升级](migration.md#原店升级)。

**0.6.0 数字交付**。使用上方版本的[源码快捷部署](#源码快捷部署)或下方新店按钮即可上架[文件、付费内容和 API 商品](digital.md)。文件与正文使用本店已有的 SQLite Durable Object，API 交付需要[独立接收服务](digital-api.md)。

**新店须自行选择收款方案。** 认领并备份管理钥匙后，在后台选钱包直连、自托管或第三方委托、官方托管。直连和委托默认手动归集，开店后可选[内置或独立部署自动归集执行器](merchant-sweep.md)。已有店铺保留原方案。

**Deploy one app with just one public EVM payout address in `SHOP_TREASURY`.** New stores start with BSC USDT and a 0.1 USDT retail minimum. The buttons follow the public `web` and `main` branches. To pin [CloudShop v0.6.0](https://github.com/ZWJKFLC/stapleport-cloudshop/tree/v0.6.0), follow the [source instructions](#quick-deployment-from-source). For an existing store, follow the [upgrade guide](migration.md#upgrading-an-existing-store).

**Choose a payment mode after claiming your store and backing up the admin key.** Select Direct, Delegated or Hosted. Direct and Delegated start with manual sweeps and support an optional [embedded or standalone sweep executor](merchant-sweep.md#english) after opening. Existing stores keep their payment mode.

| 新店入口 · Deploy | 必填项 · Required fields |
| --- | --- |
| **网页店（推荐）· Web store (recommended)**<br>[![Deploy web store to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/web) | 填可收 BSC USDT 的 EVM 公开地址，机器人可稍后添加。<br>Use an EVM address that accepts BSC USDT. Add Telegram later. |
| **Telegram 或演示店 · Telegram or demo**<br>[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop) | 填收款地址，机器人栏填本店专用 Token 或小写 `skip`。<br>Enter the address and a dedicated bot token (or `skip`). |

**部署前先选认领方式。** 填 `0x…`，从 Cloudflare Data Studio 取认领码。仅当你要授权自己的个人钱包签名取得整店管理权，才在首次部署时填 `eoa:0x…`。开店后再加前缀无效。

**Choose before deploying.** Enter `0x…` for a Data Studio claim code. Use `eoa:0x…` only to grant the signer of your personal wallet one-time admin access to this new store. You cannot enable wallet claims later.

两个入口使用同一套店铺代码。`web` 只填收款地址。`main` 可同时配置 Telegram，或两栏都填小写 `demo` 建只读演示店。单栏不能填 `demo`。

Both forms use the same shop code. Use `web` for the address alone or `main` to add Telegram. For a read-only demo, enter `demo` in both fields on `main`.

[English quick start](#english-quick-start) · [手动 D1 安装](dashboard.md) · [从上架到交付](retail.md) · [首页](../README.md)

[开店指南与演示入口](https://shop.stapleport.com/guide/cloudflare/#quick-start) · [从源码部署](#源码快捷部署)

开正式店前，先决定用本人收款钱包签名认领，还是用 Cloudflare Data Studio 认领。

已有店铺先按[原店升级](migration.md#原店升级)备份原程序、完整数据库、配置和密钥，保留原 Worker 和存储绑定。首次校验原公开版 v1 库时会自动升级至 v2，后台任务也可能先触发。单独切回旧程序无法还原数据库。

## 准备收款地址

1. 从你控制的钱包复制一个可接收 **BNB Smart Chain 56 上 USDT** 的 EVM 公开地址，核对完整的 `0x` 地址和链。不能填交易所的共用充值地址、其他链的收款地址、私钥或助记词。
2. 如需 Telegram，可在 [@BotFather](https://t.me/BotFather) 用 `/newbot` 新建本店专用机器人，私下保存 Token。同一个 Bot 只能指向一个回调地址。请勿复用已有业务的机器人。

自建只读演示店可以认领后台，不能新增商品、连接机器人、下单或收款。该选择保存在数据库中，正式营业请另建部署。

## 部署和认领

1. 点上方对应的部署按钮，登录自己的 Cloudflare，连接 Git，选择接收模板副本的 Git 账户。
2. **勾选「创建专用 Git 存储库」**，默认未勾选。输入新的项目名，不要覆盖已有 Worker。首次使用可能需要选一个 `workers.dev` 子域名。
3. 保留默认构建和部署方式，按表单填写下列字段后部署。Bot Token 只存入本店 Worker Secret，切勿提交到 GitHub、发到聊天或拼在链接中。

| 名称 | 内容 |
| --- | --- |
| `SHOP_TREASURY` | 两个入口都必填。填完整的 EVM 公开收款地址 `0x…`，用 Data Studio 认领。若希望新店首次可用本人钱包认领，给完整地址加上小写前缀 `eoa:`，即 `eoa:0x…` |
| `TELEGRAM_BOT_TOKEN` | 仅第二个入口必填。填 BotFather 给本店专用机器人的完整 Token，或填小写 `skip`。从源码部署可以省略此项 |

**0.4.0 的 Workers Free 部署记录。** 2026-12-28，在已连接 GitHub 的免费账号用 0.4.0 网页入口新建私有副本，只填收款地址。用空钱包认领，备份管理钥匙后重登，选择直连，再从后台[独立部署自动归集执行器](merchant-sweep.md#独立部署自动归集执行器)。两次部署都保留默认构建和部署命令，未勾选预览构建。未用主网资金。该次验证仅覆盖 0.4.0。普通地址的认领码在本机验证，Telegram 入口的免费账号部署记录来自 0.2.0。

首次发布后，若 `workers.dev` 短暂显示 404 或后台一直显示加载提示，先确认构建已成功、访问的是新 Worker 的正式网址。等几十秒再点「重新打开后台」或刷新，无需重复建店。若一直打不开，请检查该 Worker 的「设置 → 域和路由」及构建日志。

部署成功后，在本店首页点「前往后台开店」，也可以直接打开本店的 `/admin`。首次访问会创建本店数据库、管理钥匙和一次性认领码。钱包签名与认领码共用一次认领机会。正式新店在确认收款方案前不接单。

### 用收款钱包认领

仅限首次建店时填写 `eoa:0x…` 的自持个人钱包（EOA）。**能用该地址签名的人可取得整店管理权。** 多签、合约钱包和交易所地址不适用。

1. 用手机钱包内置浏览器，或装有钱包扩展的桌面浏览器打开本店 `/admin`。切换至 BSC 主网（链 ID 56），点「用收款钱包认领」，连接部署时指定的收款地址。
2. 核对签名消息中的本店域名、`/admin` 网址、地址、链 ID 和认领管理权的用途。在 5 分钟内签署这条 SIWE（Sign-In with Ethereum）消息。认领不会发起交易或授权转账。若钱包要求转账或代币授权，请取消。
3. 过期可重新发起。钱包不可用时，展开「改用 Data Studio 认领码或管理钥匙」，按下方步骤操作。

### 用 Data Studio 认领

普通 `0x…` 地址、旧版快捷店、只读演示店和重发的认领码都走此流程。已认领的店铺直接用管理钥匙登录。

1. 用具备此 Worker 编辑权限的账号进入 [Cloudflare 的 Durable Objects](https://dash.cloudflare.com/?to=/:account/workers/durable-objects)，按 Worker 名称找到本店的 **ShopStore → Data Studio**。按名称搜索小写 `store`，选择「使用此名称」，保留默认管辖区域，点「探索」。
2. 打开 `shop_activation` 表，复制 `activation_code` 列中 `claim_` 开头的完整认领码。也可以在 Query 中执行下列只读查询。

   ```sql
   SELECT activation_code FROM shop_activation WHERE id=1;
   ```

3. 回到自己的 `/admin`，核对域名，粘贴认领码并点「认领店铺」。

### 备份钥匙，准备开卖

1. 把返回的 `admin_` 管理钥匙保存到密码管理器，勾选「我已备份管理钥匙」再继续。以后登录和确认更换收款地址都要用这把钥匙。限制 Worker 编辑权限，勿分享认领码、管理钥匙或签名。
2. 正式新店选择[钱包直连、自托管或第三方委托、官方托管](payment.md#选择收款方式)之一，点「确认方案并开店」。没有预选项。直连使用内置公共节点。委托需先在本店 Worker 的 Secret 中为 `SHOP_RPC_URL` 设置独立的 BSC HTTPS 只读节点，生效后刷新。官方托管通过 Stapleport 服务建单、查单。
3. 如需 Telegram 菜单，先把专用令牌保存为 Worker 的 `TELEGRAM_BOT_TOKEN`，再从「店铺设置 → Telegram 机器人」点「连接我的机器人」。10 分钟内点「去私聊配对」，在专用链接打开的对话里点 Start。回到原后台，核对账号后提交 6 位配对码。也可以跳过，稍后从 `/admin#telegram` 进入。详见[店主机器人](telegram.md)。
4. 按开店清单完成店铺设置，核对收款地址，运行「开店自检」。到「商品库存」添加自有卡密或人工交付商品，也可[从表格迁入库存](migration.md#从表格迁入未售库存)或[接入供货店](peer.md)。检查商品页、售价、库存和售后入口后再分享。

自有卡密可设规格、限购和阶梯价，多款可合单。有效期内恰好足额到账并获链上最终确认后，自有卡密自动发放，上游商品启动采购，人工商品由店主在「订单工单」中交付。买家查单和人工交付期限均从下单起算 7 天。详见[店铺经营与交付](retail.md)和[资金归集](sweep.md)。

### 按商品类型准备首单

- **人工交付**。在「商品库存 → 添加商品 → 人工交付」设接单量。在「买家需求」选「自定义表单」，添加 1–5 个问题，逐项设置必填或选填。例如用下拉单选收集目标语言，用多行文本收集补充要求。问题和选项公开，切勿索取密码、验证码或密钥。核收后到「订单工单 → 待人工交付」展开[查看买家需求](retail.md#人工交付与售后)。
- **自动发卡或上游供货**。在「搜索展示 → 英文商品页」按规格点「添加译文」，手写英文名称、说明，有规格时也要翻译规格名。英文搜索标题与摘要可选填。已上架商品点「保存并发布」后，打开[英文商品页](retail.md#英文商品页) `/en/p/商品ID`，与原页 `/p/商品ID` 核对价格和库存。购物车、订单和工单沿用原商品名。原文变更后英文页暂停公开，筛选「待复核」核对并重新发布。人工交付商品不提供英文页。
- 在「内容管理」点已保存文章的「英文版」，手写[购买指南、公告或常见问题](retail.md#英文帮助文章)。原文公开后启用译文。检查 `/en/help/` 和关联规格的英文商品页。原文有变时要复核译文。
- **旧店迁入**。保留旧订单与售后入口。新商品建好后，到「搜索展示 → 旧商品链接 → 批量迁移」下载[旧路径 CSV](migration.md#批量迁移旧路径)。用本店商品 ID 核对规格，上架后再启用 301。到「搜索展示」检查中英文规范网址、站点地图和 AI 阅读清单，旧路径不应出现在目录中。

### 与 Dujiao-Next 对接

- [从独角进货](supply.md)时，在「供应商」接入上游授权，备足上游原币种余额。买家付款核收后，本店再向上游采购，每单 1 份。
- [给独角供货](upstream.md)时，为自有自动发卡商品填写最多两位小数的 USDT 分销供货价。在「分销授权」为下游选择「独角卡 · Dujiao-Next」。下游预存 USDT，每笔可采购同一规格 1–10 件。开卖前确认下游会轮询查单取码，本店不发送交付回调。

## 源码快捷部署

使用与目标版本匹配的源码，可用 Wrangler 直接创建新店，无需公开仓库。内置自动归集从 [v0.5.0](https://github.com/ZWJKFLC/stapleport-cloudshop/tree/v0.5.0) 开始提供，[旧版 0.4.0](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.4.0) 仅支持独立部署自动归集执行器。已有店铺请走[原店升级](migration.md#原店升级)。进入有 `package.json` 和 `wrangler.jsonc` 的目录，使用 Node.js 22.13 或更高版本，建议 Node 24。

1. 在 `wrangler.jsonc` 把最上面的 `name` 改成账号里尚未使用的 Worker 名称。保留 `SHOP_STORE` → `ShopStore`、`SHOP_VAULT` → `ShopVault` 和原迁移 `v1`。0.6.0 还需保留 `SWEEP_ENGINE` → `SweepExecutor` 和新增迁移 `v2`。这三个 SQLite Durable Object 类同属一个应用。迁移标签与店铺数据库的 `app_meta.version` 各自独立。保存这份配置供日后升级使用。
2. 依次运行下面的命令。登录时在浏览器核对 Cloudflare 账号。若提示覆盖已有 Worker，请先停止并检查名称。

```sh
npm ci
npm run check
npx wrangler login
npm run deploy
```

3. 在自己的 [Cloudflare 控制台](https://dash.cloudflare.com/) 打开 Workers & Pages 中的新 Worker，在 Settings → Variables and Secrets 添加上文的收款地址及可选机器人令牌，类型选 [Secret](https://developers.cloudflare.com/workers/configuration/secrets/)，点 Deploy 保存。无需额外建 D1 或 Cron。
4. 配置生效后，打开部署输出的网址加 `/admin`，按[部署和认领](#部署和认领)中的步骤认领。此路线上不用再点 GitHub 部署按钮。

### 新店收款设置

新店在空库直接建立 v3，零售底价为 0.1 USDT，默认只收 BSC USDT。首次认领用的钱包签名仍在 BSC 56。已有 v2 店可保留原来的 1 USDT 底价。需要降低底价或增加收款选项时，先由店主[启用小额零售](migration.md#小额零售升级)。只在 BSC 收 USDT 时无需升级至 v4。

**自行决定何时归集。** 直连和委托由本店 Worker 建单、验款，默认手动归集。两者无需 Stapleport 后端，仍通过节点使用链上 Collect Hub。更新程序、选择收款方案都不会开启自动归集。

**开店后选配[内置自动归集执行器](merchant-sweep.md#内置自动归集执行器)**

1. 在 Cloudflare 选择店铺 Worker，进入 Settings → Variables and Secrets。确认 `SHOP_TREASURY` 去掉可选的 `eoa:` 后与后台收款地址一致。只新增一个 Secret `SWEEP_PRIVATE_KEY`，无需另填 `SWEEP_TREASURY` 或再部署一个应用。
2. 使用本店专用的低余额 Gas 钱包私钥。**严禁使用收款钱包私钥，切勿在店铺页面填写私钥。** 保存后等约一分钟，到「资金归集 → 商家自动归集」点「检查连接」，核对收款地址和 Gas 钱包。
3. 按网络和代币设置金额门槛、等待时间与费用上限。先选「仅观察」，核对模拟结果及符合条件的旧单后，再逐项启用自动执行。暂停营业不会暂停归集。

**需要隔离密钥时**，选择[独立部署自动归集执行器](merchant-sweep.md#独立部署自动归集执行器)。内置模式下，HTTP 和店铺业务代码不接收私钥，但同一部署的代码更新可以读取该 Secret。独立执行器使用私有 Worker 中的 `SWEEP_TREASURY` 和 `SWEEP_PRIVATE_KEY`。两种方式不能并用，[切换前先暂停、核账并停用原执行器](merchant-sweep.md#切换执行器)。

如需[其他网络与币种](markets.md)，在「店铺设置 → 收款网络与币种（可选）」保留 BSC USDT 并至少增选一项。逐链核对同一收款地址与代币，勾选确认项，输入管理钥匙并确认保存。委托收款需先为每条网络配置[相应的 RPC](payment.md#选择收款方式)。首次保存升至 v4，在「开店自检」逐项检查，再到店面核对结账选项。自检只读，无法证明钱包归属、实单支付或归集能力。商品以 USDT 标价，USDC 按相同面额支付，款项留在原链。零售底价与自动归集门槛分别计算。

## 遇到问题

- **首次连接 GitHub**。如果授权后回到选仓库页面，重新打开刚才选的[单栏表单](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/web)或[双栏表单](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop)，从已连接账户中选择自己的 GitHub。不要选择已有店铺或将令牌填入构建命令。
- **看不到配置或找不到表**。核对源仓库、分支、默认 `wrangler.jsonc` 和 `SHOP_TREASURY`。先访问本店 `/admin`，按提示修正配置后重试。确认选中对应的 ShopStore 和名称 `store`。可参考 [Cloudflare Data Studio](https://developers.cloudflare.com/durable-objects/observability/data-studio/)。
- **部署时地址或 Token 填错**。换钱包前先将全部归集规则改为手动，核清在途交易。新店首次初始化会检查格式，不能确认地址归属。连接机器人时才会调用 Telegram 验证令牌。已开店后重新部署不会覆盖已保存的钱包，在「店铺设置」用管理钥匙确认更换。v4 店先在收款选项中只保留 BSC USDT 并保存，再换地址、重新核对其他收款选项。停用选项后仍为 v4，历史订单保留原收款路径。内置执行器还需同步更新 `SHOP_TREASURY`，独立部署时更新 `SWEEP_TREASURY`。核对连接后重新保存规则。换 Token 后按[配对说明](telegram.md)重新连接。
- **看不到钱包认领按钮**。核对版本和首次配置。建店后给地址补加 `eoa:` 或重新部署都不会开启钱包认领。请用 Data Studio 认领码或已备份的管理钥匙。
- **认领中断、丢失认领码或管理钥匙**。先刷新后台核对状态。若未保存管理钥匙且原码已失效，仅限店主在原店的 Data Studio 中运行下方 SQL。重发会立即作废旧认领码并关闭钱包认领。复制查询返回的新码，回本店后台重新取得原管理钥匙。此操作无法使已泄露的管理钥匙失效。

```sql
UPDATE shop_activation SET activation_code='claim_'||lower(hex(randomblob(32))) WHERE id=1 RETURNING activation_code;
```

- **更新与备份**。ShopStore 存订单、加密库存和配置，ShopVault 存随机生成的店铺密钥。升级时保留原对象及 SweepExecutor 的绑定。只保留代码副本或导出订单无法恢复加密库存。不要删除或重建任一对象。已有 D1 店继续用 `wrangler.d1.jsonc`，两种安装方式不会自动互相迁移。
- **用量**。快捷版含内置执行器共三个 SQLite Durable Object 类，无需 D1 或 Cron。仅独立部署执行器时，另用一个 Cron 和一个 SQLite Durable Object 类。正式店使用 [Alarm](https://developers.cloudflare.com/durable-objects/api/alarms/) 约每分钟调度一次，首次检查请留出时间。空店也有后台用量。定时任务优先处理待查订单和归集，再处理库存同步。免费档受 [Workers 额度](https://developers.cloudflare.com/workers/platform/limits/) 和 [Durable Objects 额度](https://developers.cloudflare.com/durable-objects/platform/pricing/) 约束，另需考虑网络手续费和采购成本。

## English quick start

**Digital delivery in 0.6.0.** Use the deployment buttons or the [source instructions](#quick-deployment-from-source). [Files and paid text](digital.md#english) use the existing SQLite Durable Object. [API fulfillment](digital-api.md#english) needs a separate receiver.

[Try CloudShop](https://shop.stapleport.com/guide/cloudflare/en/#quick-start) without an account or a wallet. The demo creates no orders and accepts no payments.

The [web store form](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/web) needs only a public EVM address that accepts BSC USDT. The [Telegram or demo form](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop) also requires a dedicated [BotFather](https://t.me/BotFather) token or lowercase `skip`. To deploy a read-only demo, enter `demo` in both fields of the second form. The one-field form does not accept `demo`.

**Workers Free deployment record for 0.4.0.** On 2026-12-28, we created a private 0.4.0 web store with GitHub already connected. The only store secret was the payout address. We claimed it with an empty wallet, backed up the admin key, selected Direct, signed back in and deployed a [standalone sweep executor](merchant-sweep.md#standalone-sweep-executor) from the dashboard. Both projects used the default build and deploy commands with preview builds disabled. No mainnet funds were used. This check covered 0.4.0 only. We tested the plain-address claim code locally and the Telegram deployment on Workers Free with 0.2.0.

For an [existing store](migration.md#upgrading-an-existing-store), back up the code, full database, settings and keys before updating the original Worker. Preserve its storage bindings. The first database check, including a scheduled run, upgrades the original public v1 database to v2. Switching back to older code will not undo the database upgrade.

1. Copy the public address of a wallet you control on BNB Smart Chain (chain ID 56). The default payment option is BSC USDT. Never enter a private key or seed phrase.
2. Sign in to Cloudflare, connect Git and select your Git account. Check the option to create a private Git repository (off by default) and enter a new project name. Set `SHOP_TREASURY` to your full `0x…` address. Only for a new store, enter `eoa:0x…` to let the signer of that address claim admin access once. The second form also requires `TELEGRAM_BOT_TOKEN`. Keep real tokens in Worker secrets.
3. Check that the build succeeded. If the new `workers.dev` URL shows a 404 or the dashboard keeps loading, verify the production URL, wait a short while and refresh. You can also select 「重新打开后台」 to reopen the dashboard. If the problem persists, check Domains & Routes and the build log. Open the HTTPS `/admin` page and claim the shop once using either available method.
   - **Wallet** (`eoa:` only). Use a self-custodied personal account (EOA) in a mobile wallet browser or a desktop browser with a wallet extension. Select BSC mainnet (56), click 「用收款钱包认领」 and connect the exact payout account. Verify the domain, address, chain and purpose, then sign the SIWE message within five minutes. This grants admin access without moving funds or approving spending. Decline any transaction or approval request. Multisigs, contract wallets and exchange addresses are unsupported.
   - **Data Studio** works as a fallback and is required for plain addresses, older quick deployments, demos and reissued codes. With Worker editor access, go to **Durable Objects → your Worker’s ShopStore → Data Studio**. Search by name for `store`, select it, keep the default jurisdiction and click **Explore**. Copy `activation_code` from `shop_activation` and paste it at your store’s `/admin`.
4. Back up the `admin_` key in a password manager before continuing. Use it for future logins. Reissuing the claim code in Data Studio cancels the previous code and disables wallet claims. The admin key stays the same.
5. In a new non-demo store, choose [Direct, Delegated or Hosted](payment.md#modes-rpcs-and-checks), then click 「确认方案并开店」. No mode is preselected. For Delegated, configure an independent BSC HTTPS read RPC as the shop Worker secret `SHOP_RPC_URL` and refresh first. Check the payout address and store health before listing goods. If the first scheduled run is missing, wait about a minute after opening the store and check again. Checkout takes place on the web.
6. Keep the original Worker, ShopStore, ShopVault and SweepExecutor bindings. Redeployment preserves the saved payout address. Before changing wallets, switch all rules to manual and reconcile pending transactions. Update the address in the authenticated dashboard, then match `SHOP_TREASURY` for the embedded executor or `SWEEP_TREASURY` for a standalone executor. Check the connection and save the rules again. D1 stores should keep their D1 configuration.
7. Buyers can combine up to 10 items from your own code inventory. Manual and supplier orders are sold separately, one item at a time. Complete manual delivery before the buyer’s seven-day access window closes. It starts when the order is placed. Buyers can export an encrypted receipt and import it on another device at the original store address within that window.

**Add Telegram later.** Save your dedicated bot token as the Worker secret `TELEGRAM_BOT_TOKEN`. Go to `/admin#telegram`, click 「连接我的机器人」 then 「去私聊配对」. Within ten minutes, tap Start in that private chat. Return to the same dashboard, check the Telegram user ID and submit the six-digit code.

### Quick deployment from source

**New store without Git.** Use the matching source. Embedded execution is available starting with [v0.5.0](https://github.com/ZWJKFLC/stapleport-cloudshop/tree/v0.5.0). The [0.4.0 release](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.4.0) supports only standalone deployment. Choose an unused Worker name in `wrangler.jsonc` and keep the ShopStore and ShopVault classes, bindings and migration tag `v1`. For 0.6.0 keep `SWEEP_ENGINE` → `SweepExecutor` and the additional `v2` migration. All three SQLite-backed Durable Object classes run in one application with Alarms and no Cron. The app tracks its own schema in `app_meta`. From the project directory, run `npm ci`, `npm run check`, `npx wrangler login`, then `npm run deploy` using Node 22.13 or later (24 recommended). Confirm the Cloudflare account and stop if asked to overwrite another Worker. Open the new Worker’s Settings → Variables and Secrets. Add the payout address and, optionally, a bot token as [Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) and select Deploy. Skip the public template button. Keep the configuration for future updates.

**Checkout.** A new store starts on v3 with a 0.1 USDT retail minimum and BSC USDT as the default. Wallet claims still use chain 56. Existing v2 stores can keep the 1 USDT minimum. Before adding more payment options, the owner must [opt in to the lower minimum](migration.md#upgrading-an-existing-store). Staying on v3 requires no action.

**Choose when to sweep.** Direct and Delegated run in your Cloudflare account without the Stapleport backend. Both use RPCs and the on-chain Collect Hub. Manual sweeping is the default. Hosted uses the official order service.

**Optional [embedded automatic sweep executor](merchant-sweep.md#embedded-automatic-sweep-executor)**

1. In Cloudflare, open your shop Worker’s Settings → Variables and Secrets. Check that `SHOP_TREASURY` matches your saved payout address after removing any `eoa:` prefix. Add only `SWEEP_PRIVATE_KEY` as a Secret. You need no `SWEEP_TREASURY` or second app.
2. Use the private key of a dedicated low-balance gas wallet. **Never use the payout wallet key or enter any private key on a shop page.** Allow about one minute after saving. At `/admin#sweep?merchant=1`, select 「检查连接」 and verify the payout and gas wallet addresses.
3. Set thresholds, delays and fee limits per network and token. Start with 「仅观察」 to observe simulations. Review earlier eligible orders before explicitly enabling each rule. Pausing sales leaves sweeps active.

**For key isolation**, choose the [standalone sweep executor](merchant-sweep.md#standalone-sweep-executor). In embedded mode, HTTP and shop business logic receive no private key, but a code update to the same deployment can access the Secret. A standalone executor uses `SWEEP_TREASURY` and `SWEEP_PRIVATE_KEY` in a private Worker. Use only one executor. [Pause, reconcile and stop the old executor before switching](merchant-sweep.md#switch-executors).

For [additional payment options](markets.md), keep BSC USDT and add at least one option in 「店铺设置 → 收款网络与币种（可选）」. Verify the same payout address on each chain and check the token. Configure a [per-chain RPC](payment.md#modes-rpcs-and-checks) first for delegated payments. Tick the acknowledgement, enter the admin key and confirm the save to upgrade to v4. Run 「开店自检」 for each option and check the storefront. Read-only checks cannot establish wallet ownership or prove real payments or sweeps. USDC uses the same face amount as the USDT price. Funds stay on the selected chain. Automatic sweep thresholds are separate from the retail minimum. Save BSC USDT alone before changing wallets, then verify the options again. This keeps v4 and preserves existing order routes.

### Preparing a listing

- For [manual delivery](retail.md#人工交付与售后), choose 「买家需求 → 自定义表单」. Add 1–5 required or optional fields using short text, long text or a dropdown. Questions and options are public. Never request credentials. After payment confirmation, open 「待人工交付 → 查看买家需求」 to read the buyer’s answers.
- For your own automatically delivered codes or supplier items, open 「搜索展示 → 英文商品页」. [Write the English name, description and any variant name](retail.md#英文商品页) for each SKU. Search titles and snippets are optional. Check `/en/p/PRODUCT_ID` against `/p/PRODUCT_ID` after publishing. The cart, orders and support requests keep the original name. Source text changes hide the translation until you review and republish it under 「待复核」. Manual items use the original page only.
- For [English announcements, guides and FAQs](retail.md#英文帮助文章), choose 「英文版」 on a saved article under 「内容管理」. Publish the original, enable the translation and check `/en/help/`. A linked article only appears when the exact product variant is also available in English.
- To keep old product links, download the [five-column CSV](migration.md#批量迁移旧路径) under 「搜索展示 → 旧商品链接 → 批量迁移」. Match each path to the new product ID and variant. Enable 301 redirects only for listed items. Check both languages in the search preview, `/sitemap.xml` and `/llms.txt`.

To [buy from Dujiao-Next](supply.md), fund your supplier balance in its own currency. To [supply Dujiao-Next](upstream.md), set USDT wholesale prices for your own code stock and authorize each reseller separately. Resellers prepay in USDT and can purchase 1–10 units of one SKU per order. Verify that their store polls for codes before listing. CloudShop sends no delivery callbacks.
