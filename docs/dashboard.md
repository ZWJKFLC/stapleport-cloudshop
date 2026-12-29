# 用浏览器开一家 CloudShop

这是纯网页手动安装版。只填一次 EVM 公开收款地址即可[一键开店](quick.md)，机器人可以稍后添加。两种方式的数据库不同，请先选定安装方式。

**0.6.0 数字交付**。使用[文件、付费内容和 API 交付](digital.md)时，请下载或[从源码生成](#从源码生成单文件)同版 `CloudShop.html` 或 `cloud-shop.mjs`，并核对同包的 `SHA256SUMS`。文件与正文使用本店 D1，API 商品另需[独立的接收服务](digital-api.md)。

安装公开版时，请在 [CloudShop v0.6.0 发布页](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0)核对版本和发布者，下载同版的 `CloudShop.html` 与 `SHA256SUMS`，也可以[从源码生成安装包](#从源码生成单文件)。核对文件摘要后，在本机浏览器打开 HTML。程序已内置，无需再下载 `cloud-shop.mjs`，也无需将自己的 Cloudflare 账号连接到 Git 或安装命令行工具。

安装页内的一键部署按钮使用 `web` 和 `main` 公开分支的当前版本，创建的是快捷版店铺。源码里的 `shop-keys.html` 可生成密钥并打开开店向导，不含完整 Worker 程序。[0.2.0 历史安装包](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.2.0)的新店为 v2，仅收 BSC USDT，零售底价为 1 USDT。[English D1 guide](#english-d1-guide)

**新店须在首次开店时选择收款方案。** 直连和委托默认手动归集。D1 单文件和源码版均提供 `MerchantQueue`，自动或延后归集仅支持独立部署自动归集执行器。请勿将 `SWEEP_PRIVATE_KEY` 添加到 D1 店铺 Worker。

**以下创建空库和生成密钥的步骤仅适用于新店。** 更新已有店铺请先看[原店升级](migration.md#原店升级)。保留原 Worker、原 `DB` 绑定、`SHOP_KEY` 和 Cron。首次校验原公开版 v1 库时会自动升级至 v2，定时任务也可能先触发，请提前备份。v2 店不会自动启用小额零售或多链。

## 先备份两把钥匙

在本机打开离线安装页或 [shop-keys.html](../shop-keys.html)，为新店生成一对凭证，分别备份到私人密码管理器。走控制台流程可以跳过向导里的 Git 部署。验证下载时先核对发布者与包的 SHA-256 清单。内置的代码校验只能检查包内一致性。

| 凭证 | 填写位置 |
| --- | --- |
| `shop_` 开头的店铺密钥 | 仅填到自己 Worker 的 `SHOP_KEY` 加密密钥中。保留完整前缀。 |
| `admin_` 开头的管理钥匙 | 仅用于自己店铺的 `/admin` 登录与敏感操作确认。 |

两把钥匙都不能写入代码、网址、聊天记录或截图。不要输入钱包私钥或助记词。遗失管理钥匙时，用原 `SHOP_KEY` 在本机找回。

## 在 Cloudflare 控制台部署

1. **创建 Worker**。登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，在 Workers & Pages 选择 Create application → Start with Hello World!，为本店新建一个模块 Worker 并点 Deploy。记下自己的 HTTPS 访问地址。
2. **创建独立数据库**。在 D1 SQL database 选择 Create Database，新建一个空库。回到刚才的 Worker，进入 Bindings → Add binding → D1 database，Variable name 精确填写 `DB`，选择这个新库并保存。库名可以自定，每家店单独一个库。参见 [Cloudflare D1 创建与绑定指南](https://developers.cloudflare.com/d1/get-started/)。
3. **配置密钥**。在同一 Worker 的 Settings → Variables and Secrets → Add 选择 **Secret**，名称填 `SHOP_KEY`，值粘贴完整的 `shop_` 店铺密钥，点 Deploy。不要使用明文变量。参见 [Cloudflare Worker 密钥](https://developers.cloudflare.com/workers/configuration/secrets/)。
4. **粘贴店铺程序**。在离线安装页复制完整 Worker 代码，或用纯文本编辑器打开 `cloud-shop.mjs` 全选复制。进入 Worker 的 Edit code，替换入口文件里的全部示例代码，保存并部署。脚本已包含前后台、样式和二维码模块，无需再添加静态资源绑定。只部署已核对来源的程序，Worker 代码可以读取本店的密钥和数据。
5. **启用自动查单**。到 Settings → Triggers → Cron Triggers 添加 `* * * * *` 并保存，每分钟检查待处理订单和归集进度。变更最多需要约 15 分钟生效。可在触发器事件记录里检查运行情况。参见 [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)。
6. **首次开店**。在离线向导第 3 步填入自己部署好的店铺域名。对照 Cloudflare 控制台核对目标，按下方说明选择货源。也可手动访问本店 `/admin`。新窗口打开后再核对地址栏，确认无误才输入 `admin_` 管理钥匙。首次验证通过会自动建表。在首次开店表单中选择[收款方案](#新店首次收款设置)，再填写店名、自己的 BSC 收款公开地址和售后方式。保存后检查售价、库存与售后方式，在店铺设置逐字核对收款地址。
7. **开店自检**。保存成功后点「开店自检」，或从「店铺设置」找到它，再点「检查运行状态」。核对 D1 和密钥、所保存方案的 BSC 最终区块、USDT 合约和收款通道。官方托管还检查订单服务是否启用 BSC。新店若尚无运行记录，核对触发器并等待调度生效后重查。正常完成的定时任务约每 5 分钟更新一次记录，超过 10 分钟未更新时请检查 Cloudflare 的定时事件和额度。该检查没有创建订单或转账，无法证明钱包归属，也不能替代获授权的实单验收。

### 新店首次收款设置

新店没有预选方案。选「钱包直连」用内置的公共节点验款，选「自托管或第三方委托」先配置独立只读 RPC，选「官方托管」使用 Stapleport 订单服务。选择方案不会开启商家自动归集。已有店铺升级保留原方案和原单。

空库首次登录后建立 v3，零售底价 0.1 USDT，默认收 BSC USDT。仅需这一个收款选项时可直接用 v3。要增加[网络与币种](markets.md)，先核对同一收款地址能否在各链收取对应代币。在「店铺设置 → 收款网络与币种（可选）」保留 BSC USDT，至少增选一项，勾选确认并输入管理钥匙。首次确认保存后为 v4。到「开店自检」按网络与币种逐项检查，再核对中英文店面与购物车。已有 v2 店先按[小额零售升级](migration.md#小额零售升级)操作。

仅委托收款需要为各启用网络配置独立的可信 HTTPS RPC。用本店 Worker 的 Secret 保存，BSC 用 `SHOP_RPC_URL`，设置生效后刷新即可选择委托。Ethereum、Base、Arbitrum One 分别用 `SHOP_RPC_URL_1`、`SHOP_RPC_URL_8453`、`SHOP_RPC_URL_42161`。停用选项后保留旧单核验、归集与回执所需的 RPC。各网络共用本店的 D1 与 Cron。

**可选的[商家自动归集](merchant-sweep.md)。** 直连和委托由本店建单、验款，默认手动归集。全程无需 Stapleport 后端，仍需 RPC 和链上 Collect Hub。店铺可继续使用带 `MerchantQueue` 的 D1 单文件。

开店后到「资金归集 → 商家自动归集」点[独立部署自动归集执行器](merchant-sweep.md#独立部署自动归集执行器)。按钮需要 Git，跟随公开 `sweep` 分支，先确认与店铺版本匹配。选择同一 Cloudflare 账号，勾选私有仓库，照抄后台显示的 `店铺Worker名-sweep`。只在该私有 Worker 的 Cloudflare Secrets 中填 `SWEEP_TREASURY`（去掉 `eoa:` 的公开收款地址）和 `SWEEP_PRIVATE_KEY`（专用低余额 Gas 钱包私钥）。**严禁使用收款钱包私钥，切勿在店铺页面输入私钥。** 独立执行器另用一个 Cron 和 `MerchantSigner` Durable Object，无需新建 D1。连接后核对两个钱包，逐链逐币设置规则，先选「仅观察」再按需启用。已有独立执行器、长名称、自管 Hub 或固定源码版本请用[本地配置](merchant-sweep.md#用同版源码独立部署)。

## 在离线向导选货源

`CloudShop.html` 和 `shop-keys.html` 都可使用此步骤。只填已部署的公网域名或 HTTPS 根地址，不带端口、路径或参数。向导在本机检查格式，无法核实域名归属、解析结果和部署状态。域名与自己控制台不符时不要登录。切勿把钥匙、钱包地址、库存或上游凭据填入向导的域名栏或发到聊天中。

| 入口 | 首次登录后 |
| --- | --- |
| 自有库存 | 默认开启「同时导入卡密并上架」。填写首款商品和单价，导入自己的库存，核对后开店并上架。 |
| 对接供应商 | 默认关闭首款商品录入。确认开店后进入「供应商」，在自己的后台连接授权货源。 |

点击货源入口才会打开本店后台。链接只带固定的页面片段 `#setup?source=stock` 或 `#setup?source=supplier`，首次开店时仍能切换。手动访问 `/admin` 保留自有库存默认选项。已有店铺通过这两个入口均进入概览，原设置和商品不变。网页开店和经营无需 Telegram 账号或机器人。

要先卖人工交付商品，关闭「同时导入卡密并上架」，开店后转到「商品库存 → 添加商品」，选择「人工交付」。首款自动发卡商品也可在开店后编辑规格、售价和限购。详见[从上架到交付](retail.md)。

## 用自己的 Telegram 机器人开店（可选）

机器人与店铺共用商家自己的 Cloudflare Worker。无需另建服务，开店前后都能连接。

1. 在 Telegram 私聊 `@BotFather`，发送 `/newbot`，为这家店新建专用机器人。不要复用正在服务其他应用的机器人。
2. 打开本店 Worker 的 Settings → Variables and Secrets → Add，选择 **Secret**，名称填 `TELEGRAM_BOT_TOKEN`，值填 BotFather 给出的完整令牌，点 Deploy。令牌只填在自己的 Worker，切勿粘贴到向导、店铺后台、代码、网址或聊天中，也不要发给 SP。
3. 在离线向导第 3 步核对店铺域名，展开「用自己的 Telegram 机器人开店（可选）」，点「打开本店后台连接机器人」。也可以直接打开本店 `/admin#telegram`。登录后点「连接我的机器人」，由本店 Worker 注册 Webhook。首次开店页和「店铺设置」也有入口。
4. **10 分钟内**点「去私聊配对」，在自己的 Telegram 机器人私聊中点 **Start**。回到原后台，若还未显示 ID，点「刷新状态」。核对自己的 Telegram 用户 ID，输入 **6 位配对码**，点「确认绑定」。若 ID 不符，请勿确认或转发配对码。

配对后在私聊菜单选择自有库存或供应商，再到本店后台完成开店。若未看到菜单，发送 `/openstore`。用 `/stock`、`/orders` 和 `/tickets` 分别查看库存、订单和工单摘要。也可在后台订阅[店主私聊提醒](retail.md#员工与店主提醒)。机器人不能代替后台登录。聊天中不收付款，不发送卡密、密钥或买家资料。详见[配对、解绑与排错](telegram.md)。

## 运营与更新

- **手动更新程序**。控制台粘贴版更新时，完成备份并核对原库、密钥和 Cron。在原 Worker 仅替换完整程序，重新登录后核对库版本、订单、库存与定时任务。v3 和 v4 需要兼容当前结构的程序，不要粘贴 0.2.0 旧包。更换或遗失店铺密钥可能导致旧库存无法解密。仅恢复旧程序不能撤销数据库升级。
- **留意用量**。单文件版的脚本和样式也由 Worker 响应。检查 [Workers](https://developers.cloudflare.com/workers/platform/limits/) 和 [D1](https://developers.cloudflare.com/d1/platform/pricing/) 的用量、失败请求、积压订单和数据库容量。详见[用量检查](capacity.md)和[收款说明](payment.md)。

## 从源码生成单文件

使用与目标版本匹配的源码和 Node.js 22.13 或更高版本，建议 Node 24。选一个未使用的输出目录。

```sh
npm ci
npm run test:standalone
npm run installer -- dist/install-d1
```

`test:standalone` 在本地 workerd 和临时 D1 上测试单独构建的样本。`installer` 在指定目录生成 `CloudShop.html`、`cloud-shop.mjs` 和 `SHA256SUMS`。新店用该 HTML 走上文的控制台安装流程。只需 Worker 文件时，可改用 `npm run standalone -- dist/my-cloud-shop.mjs`。构建脚本拒绝覆盖已有输出文件，构建和本地验证无需登录 Cloudflare。

## 用 Wrangler 部署 D1 源码版

也可以保留源码与独立静态资源。新店先按[控制台步骤](#在-cloudflare-控制台部署)准备独立 Worker、D1 和 `SHOP_KEY`。在 `wrangler.d1.jsonc` 将 `name` 设为该 Worker 名称，在 `d1_databases` 的 `DB` 项填入对应的 `database_name` 和 `database_id`。保持 `ASSETS` 和每分钟 Cron。已有店请保留原配置与密钥，先完成[原店备份](migration.md#原店升级)。

在源码目录运行 `npm ci`、`npm run check`，用 `npx wrangler login` 核对账号，再运行 **`npm run deploy:d1`**。默认 `npm run deploy` 部署的是快捷版。D1 源码版会一起部署网页资源。核对控制台的 `DB`、`SHOP_KEY` 和 Cron 后登录 `/admin`，无需快捷版认领码。

## English D1 guide

**Digital delivery in 0.6.0.** Download or build `CloudShop.html` or `cloud-shop.mjs` and verify it against the checksums from the same release. [Private files and paid text](digital.md#english) use the store’s D1 database. [API fulfillment](digital-api.md#english) needs a separate receiver.

1. **Pick the build.** For the public release, check the publisher and version on the [CloudShop v0.6.0 release page](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0). Verify `CloudShop.html` against the matching `SHA256SUMS`. The one-click buttons follow the public `web` and `main` branches and create a Durable Objects store. To build the installer from the matching source with Node 22.13 or later (24 recommended), run `npm ci`, `npm run test:standalone` and `npm run installer -- dist/install-d1`. The last command writes the HTML, `cloud-shop.mjs` and checksums to a fresh directory. The source `shop-keys.html` has no bundled Worker. The [older 0.2.0 installer](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.2.0) starts at v2 with BSC USDT only and a 1 USDT retail minimum.
2. **New D1 stores only.** Open the offline installer and back up the generated pair privately. Create a dedicated Worker and an empty D1 database bound as `DB`. Set `SHOP_KEY` to the full `shop_` value as a Worker secret. Paste the complete bundled program into Edit code, deploy it and add the Cron trigger `* * * * *`. The bundle includes the web assets. Sign in at your own HTTPS `/admin` with the `admin_` key. Choose [Direct, Delegated or Hosted](payment.md#modes-rpcs-and-checks) on the first setup form. No mode is preselected. For Delegated, set `SHOP_RPC_URL` to an independent BSC HTTPS read RPC and refresh first. Save your BSC payout address and run 「开店自检」. Allow up to 15 minutes for Cron changes.
3. **For a source deployment**, set the Worker name and the `DB` binding’s database name and ID in `wrangler.d1.jsonc`. Keep `ASSETS` and Cron. After `npm ci` and `npm run check`, verify the account with `npx wrangler login` and run `npm run deploy:d1`. This deploys both code and assets. The default deploy command targets Durable Objects.
4. **Checkout.** New stores start at v3 with a 0.1 USDT retail minimum and BSC USDT. To enable [more options](markets.md), verify the same wallet on every selected network and configure delegated RPC secrets first if applicable. BSC uses `SHOP_RPC_URL`. Ethereum, Base and Arbitrum One use `SHOP_RPC_URL_1`, `SHOP_RPC_URL_8453` and `SHOP_RPC_URL_42161`. Keep BSC USDT, add at least one option in 「店铺设置 → 收款网络与币种（可选）」, acknowledge wallet control and confirm with the admin key to upgrade to v4. Run the read-only check for each option. It cannot verify wallet ownership or actual payments.
5. **[Existing stores](migration.md#upgrading-an-existing-store)** need a backup before deploying. Keep the original Worker, `DB`, `SHOP_KEY`, Cron and any RPCs needed for outstanding orders. With a pasted bundle, replace just the full program in the original Worker. Existing stores retain their payment mode and order terms. A scheduled run can upgrade v1 to v2 before login. Upgrades to v3 and v4 require separate approvals. Keep compatible software after either upgrade.

**Optional [merchant-run sweeps](merchant-sweep.md#english).** Direct and Delegated use your own Cloudflare account, RPCs and the on-chain Collect Hub without a Stapleport backend. Sweeps start in manual mode. Both the D1 bundle and source deployment expose `MerchantQueue` and support only a standalone sweep executor. Keep `SWEEP_PRIVATE_KEY` out of the D1 shop Worker.

To [deploy a standalone sweep executor](merchant-sweep.md#standalone-sweep-executor), open `/admin#sweep?merchant=1` and select 「独立部署自动归集执行器」. This button requires Git and follows the public `sweep` branch. Verify that its version matches your shop. Choose the same Cloudflare account and a private repository. Paste the exact `<shop-worker-name>-sweep` project name. In that private Worker’s Cloudflare Secrets, enter the public payout address without `eoa:` for `SWEEP_TREASURY` and a dedicated low-balance gas wallet key for `SWEEP_PRIVATE_KEY`. **Never use the payout wallet key or enter private keys on a shop page.** The executor uses its own Cron Trigger and `MerchantSigner` Durable Object without another D1 database. Verify both wallets, set limits and delays per network and token, then observe simulations before enabling automation. For existing executors, long names, merchant-managed Hubs or pinned releases use [matching source](merchant-sweep.md#deploy-from-matching-source).
