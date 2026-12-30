# 商家自动归集 · Automatic sweeps

[English](#english) · [收款方式](payment.md#选择收款方式) · [手动归集和核账](sweep.md)

首次开店时选 **钱包直连** 或 **自托管或第三方委托**，可以先交付、等金额累积或网络费降低后再归集。两种方式都由本店建单、验款和安排归集，无需 Stapleport 后端。直连使用内置公共节点。委托需先在店铺 Worker 配好各链独立的只读 RPC。第三种方式 **官方托管** 的订单仍走官方服务，不进入下述队列。

**快捷版网页店只需一个公开收款地址，直连与委托默认手动归集。** [快捷版网页店](quick.md)只填一次可收 BSC USDT 的 EVM 地址 `SHOP_TREASURY`。普通 `0x…` 地址用 Data Studio 认领。只有明确授权本人自持钱包首次签名认领时才加 `eoa:`。认领、备份管理钥匙并选择收款方案后，随时可到 `/admin#sweep` [手动归集](sweep.md)。演示店禁用自动归集。

## 开店后选配自动归集执行器

本指南适用于 [CloudShop v0.6.0](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0)。先核对实际部署版本。已有店铺请先[备份并升级原店](migration.md#原店升级)。只想手动归集可以跳过下列配置。

| 适用场景 | 自动归集执行器 | Cloudflare 配置 |
| --- | --- | --- |
| 0.6.0 快捷版，继续使用同一个应用 | [内置](#内置自动归集执行器) | 店铺 Worker 只新增 `SWEEP_PRIVATE_KEY`，沿用 `SHOP_TREASURY` 和 Alarm |
| 需要隔离密钥，或使用 [D1 版](dashboard.md)、旧版 0.4.0 | [独立部署](#独立部署自动归集执行器) | 同一账号的私有 Worker 单独设置 `SWEEP_TREASURY` 和 `SWEEP_PRIVATE_KEY`，使用服务绑定和 Cron |

**两种方式只能选一种。** 已有执行器请先看[切换步骤](#切换执行器)。两者共用 `SweepKit`、店铺任务队列、`merchantTick` 和交易核对逻辑。执行器按规则通过 RPC 调用 `collectLean(treasury, token, paths, 0, 0, 0)`，在原链将代币转到订单原收款地址。商家另付原生币网络费。归集不会触发交付、退款或换币。

直连与委托默认使用各链已部署的公用 Collect Hub。若你已自行管理一个正常运行的[兼容 Hub](merchant-hub.md)，可在构建店铺前按链固定其地址。内置自动归集执行器共用店铺的地址配置。独立部署自动归集执行器时，请[使用与店铺相同版本的 CloudShop 源码](#用同版源码独立部署)和同一份合约地址配置。

更换 Hub 前先暂停并核清在途交易。自动归集只处理当前合约的订单，旧单请保留历史地址并用钱包分别处理。委托订单要保留各链的独立只读 RPC。

**严禁使用收款钱包私钥。** 每店准备一个专用的低余额 Gas 钱包，备份后只将该钱包私钥（`0x` 加 64 个十六进制字符）存入所选 Worker 的 Cloudflare Secret。不要在店铺页面、安装向导、明文变量、源码、命令参数或聊天中填写私钥。

### 内置自动归集执行器

1. 在 Cloudflare 打开正式店铺的 Worker → Settings → Variables and Secrets。核对 `SHOP_TREASURY`，执行器自动去掉可选的 `eoa:` 前缀，剩下的地址必须与店铺后台已保存的收款地址一致。若在后台更换过地址，先核对并更新 Cloudflare 中的 `SHOP_TREASURY`。只改 Secret 不会改写店铺收款地址。
2. 点 Add，类型选 **Secret**，名称为 `SWEEP_PRIVATE_KEY`，值填专用 Gas 钱包私钥，保存并部署。无需另填 `SWEEP_TREASURY`、创建新项目、服务绑定或 Cron。
3. 等约一分钟，在本店「资金归集 → 商家自动归集」[检查连接，先仅观察](#先观察再按链和代币开启)。新增密钥不会开启新规则。若连不上，检查版本、店铺 Alarm、Secret 所在部署及下列绑定。

快捷版在同一应用内使用三个 SQLite Durable Object 类。保留原迁移 `v1` 的 `ShopVault`、`ShopStore`，以及 `v2` 新增的 `SWEEP_ENGINE` → `SweepExecutor`。版本标签与店铺数据库版本分开管理。

**密钥权限覆盖整个店铺 Worker 部署。** 当前 HTTP 请求处理和店铺业务逻辑不接收私钥。能更新同一部署代码的人仍可通过新代码访问该 Secret。需要严格隔离时请选择独立部署，并单独控制执行器的编辑和发布权限。

<a id="从后台部署签名-worker"></a>

### 独立部署自动归集执行器

钱包直连或委托、使用公用 Hub 且首次添加独立执行器时，可在后台点按钮。店铺 Worker 名最长 57 个字符，只用小写字母、数字和短横线，首尾为字母或数字。名称过长、项目名已占用、固定版本、定制代码或自管 Hub 请用[同版源码](#用同版源码独立部署)。已有独立执行器只升级原项目。

1. 打开本店「资金归集 → 商家自动归集」或 `/admin#sweep?merchant=1`。快捷版先展开「备选方案 · 独立部署执行器」。核对「店铺 Worker 名」。使用自定义域名或预览网址时，填 Cloudflare 中正式店铺的 Worker 名，不带域名。复制后台给出的项目名。点[独立部署自动归集执行器](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/sweep)，核对来源为 `ZWJKFLC/stapleport-cloudshop` 的公开 `sweep` 分支。先确认分支与店铺版本匹配。
2. 选择**店铺所在的 Cloudflare 账号**，连接 Git，勾选「创建专用 Git 存储库」，取消「启用预览构建」。把默认项目名改成后台给出的 `店铺Worker名-sweep`。例如店铺为 `my-shop`，新项目就必须叫 `my-shop-sweep`。名称决定连接哪家店。
3. 保留默认构建和部署命令。在独立执行器的 **Cloudflare Secrets** 中填两项。公开收款地址 `SWEEP_TREASURY` 从店铺后台复制，保留 `0x`，去掉 `eoa:`。用专用低余额 Gas 钱包的私钥设置 `SWEEP_PRIVATE_KEY`。店铺 Worker 不设置该私钥。
4. 部署会自动绑定 `SHOP_QUEUE` 到本店的 `MerchantQueue`、`SWEEP_ENGINE` 到 `MerchantSigner`，并创建每分钟一次的 Cron，无需另建 D1。核对这些绑定和定时任务，确认没有公开域名、预览网址或路由，再回店铺[检查连接并仅观察](#先观察再按链和代币开启)。

<a id="用同版源码配置签名-worker"></a>

### 用同版源码独立部署

1. 使用与店铺相同的[源码](https://github.com/ZWJKFLC/stapleport-cloudshop/tree/v0.6.0)和合约表，安装 Node.js 22.13 或更高版本。在含 `package.json` 的目录运行 `npm ci`，通过 `npx wrangler login` 核对店铺所在的账号。已有独立执行器先暂停各条规则并核清在途交易，保留原配置及 Worker 名，跳过新建步骤。
2. 从本店后台复制**公开收款地址**。将下方两处尖括号连同内容替换掉。店铺名填 Cloudflare 中实际部署的 Worker 名称，地址以 `0x` 开头，不加 `eoa:`。命令不接收私钥、助记词、管理钥匙或 RPC 密钥。

```sh
npm run setup:sweep -- --shop <店铺Worker名> --treasury <公开收款地址>
```

3. 这一步只在本地生成 Git 忽略的 `wrangler.sweep.local.jsonc`，不联网、不部署、不覆盖。已有文件时先核对原配置。检查 `name` 是本店专用的新名称，通常为店铺名加 `-sweep`，长名称会缩短并附摘要。若已被其他 Worker 占用，只改新文件的 `name` 另取未用名。确认 `SHOP_QUEUE` 指向自己的店铺和 `MerchantQueue`，`SWEEP_TREASURY` 与本店保存的地址一致。独立执行器关闭公开地址、预览和可观测性，未设置路由，不绑定店铺数据库。
4. **先部署独立执行器，核对没有公网域名和路由，再设置 Secret。** 两条命令都必须保留 `--config`。只在第二条命令的交互提示中输入本店独立、低余额、仅付 Gas 的热钱包私钥，格式为 `0x` 加 64 位十六进制字符。

```sh
npx wrangler deploy --config wrangler.sweep.local.jsonc
npx wrangler secret put SWEEP_PRIVATE_KEY --config wrangler.sweep.local.jsonc
```

### 两种部署方式的密钥与节点设置

限制所选 Worker 的编辑和发布权限。[写入 Secret](https://developers.cloudflare.com/workers/configuration/secrets/) 会发布新版本。Gas 钱包不要与其他程序共用。BSC 使用 BNB，Ethereum、Base 和 Arbitrum One 使用 ETH。若链上 `collect_auth` 非零，核对此钱包已获授权。

自动归集执行器默认使用各链公共节点，不继承店铺的只读 RPC。可在运行执行器的 Worker 上添加 Secret `SWEEP_RPC_URL_<chainId>` 指定独立的可信 HTTPS 节点。节点须支持标准 JSON-RPC 批量请求、最终区块、历史状态、模拟、广播和回执。勿使用只读网关、Stapleport 域名、IP 地址、查询参数或重定向。以下命令仅供从源码独立部署时使用，其他链将 `56` 换成 `1`、`8453` 或 `42161`。

```sh
npx wrangler secret put SWEEP_RPC_URL_56 --config wrangler.sweep.local.jsonc
```

## 先观察，再按链和代币开启

**独立部署时**，Cron 每分钟唤起私有 Worker 内的 SQLite Durable Object `MerchantSigner`，通过[私有服务绑定](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/#named-entrypoints)联系店铺。任务记录保留在店铺。升级时保留独立执行器的 `SWEEP_ENGINE` 绑定和原 `v1` 迁移。若旧配置缺少它们，先在另一份同版源码副本中生成配置，与原配置比对后保留原 Worker 名再升级。

打开本店 `/admin#sweep?merchant=1`，点「检查连接」或刷新页面，确认显示「最近已连接」，核对「上次连接方式」、最近 10 分钟的连接时间、「本店收款地址」和「付费钱包」。内置方式检查店铺 Alarm 和 `SWEEP_ENGINE`。独立部署还需检查两个 Worker 的版本和名称、Secret 所属 Worker、`SHOP_QUEUE` 与 Cron。[Cron 变更](https://developers.cloudflare.com/workers/configuration/cron-triggers/) 最长可能需要 15 分钟生效。遇到地址不符或执行器冲突时，先按[切换步骤](#切换执行器)处理。

每个网络与代币合约单独设置。默认 `manual`，需要手动归集。先选 `observe` 仅观察，填好以下条件，核对钱包并用本店管理钥匙确认。只有候选订单满足条件时才会模拟，观察不会签名或广播。看到模拟通过后，检查旧单和预算，确认没有其他执行器或手动交易正在处理同一批订单，再决定是否切到 `auto` 自动执行。

| 后台字段 | 含义 |
| --- | --- |
| 起归金额 `minimum` | 单批合计须达到此门槛。可填 0.000001 至 10,000,000，最多 6 位小数。每种收款方式按核验时间取最早 10 单，候选总额不一定能合成一批。 |
| 验款后等待 `delayMinutes` | 每单自核验后至少等待的分钟数，0 至 43,200。 |
| 最短提交间隔 `intervalMinutes` | 同一规则两批之间的分钟数，0 至 43,200。填 0 也要等调度和在途交易。 |
| Gas 单价上限 `maxGasPriceWei` | 页面填 Gwei，大于 0 且不超过 1,000，最多 9 位小数。 |
| 每批网络费上限 `maxFeeWei` | 页面填 BNB 或 ETH，大于 0 且不超过 0.1，最多 18 位小数。两项费用在提交时转换成整数 wei。 |
| 每日批次上限 `dailyLimit` | 每个网络与代币组合每天 1 至 1,440 笔交易，UTC 零点重计。按登记的交易计数，失败和结果未知的交易也占用额度。 |

**开启时可能处理过去已交付的直连或委托订单**，包括切换新单方案前留下的订单。仅已核验足额、已交付、未归集且没有追加付款的订单可入选。每批最多 10 单，须同链、同代币、同收款方式，原收款地址和 Hub 均须与当前配置一致。执行时按通道全部余额归集，追加转账可能改变实收。余额、权限、区块或模拟检查失败、费用超限、付费钱包余额不足时不提交。Base 的预算含 L1 数据费估计和运营费。网络费上限用于签名前判断，实际费用以链上记录为准，交易失败也可能花费 Gas。

## 暂停和核账

- 要停用某个组合，在该规则中展开「暂停此规则」，用管理钥匙确认「暂停并改为手动归集」以恢复 `manual`。暂停营业或关闭新单支付选项不能代替暂停归集。已登记的交易仍可能广播，暂停不能撤销。更换任一钱包、升级或恢复备份前，先暂停并核清所有在途交易。
- 自动归集执行器在广播前先向店铺登记交易哈希。若广播结果未知，保留哈希，在「最近归集任务」核对原链回执、通道转出、收款钱包入账和实付费用。未找到回执时，按原交易哈希和付费钱包的交易序号（nonce）核查。`pending` 或 `review` 会阻止同链新的自动交易。系统不会因超时重新签名。切勿重复手动发送、清空记录或用旧备份绕过保护。
- `confirmed` 后复查店铺账本。遇到 `reverted`，先核实失败原因、Gas 支出和剩余余额，再决定是否重新开启。店铺的交付记录和链上归集结果分别核对，见[钱包核对](sweep.md)。

## 切换执行器

1. 在「资金归集 → 商家自动归集」把**所有**「仅观察」和「自动」规则暂停并改为手动。暂停营业不会停止自动归集。
2. 保持原执行器可用，核清全部在途交易。还有 `pending` 或 `review` 时，按原哈希、回执和 Gas 钱包 nonce 核对，暂不切换。
3. 停用原方式。内置执行器从店铺 Worker 移除 `SWEEP_PRIVATE_KEY`。独立部署时停用原执行器的 Cron，保留店铺自身的调度。确认没有新连接，等到距原执行器最后一次连接**超过 10 分钟**。
4. 只配置新方式。已有连接记录的店铺不再显示首次部署按钮。切换到独立部署时可用[同版源码](#用同版源码独立部署)。检查连接、两个钱包、合约、旧单和费用限制，按市场重新保存「仅观察」规则，核对模拟后再逐项开启自动执行。若显示冲突，检查旧 Secret 或 Cron 是否仍在生效，勿同时启用两种方式。

## 用量检查

快捷版共三个 SQLite Durable Object 类，内置执行器无需 Cron。独立部署另占 1 个 Cron 和 1 个 SQLite Durable Object 类。D1 版店铺自身另有一个 Cron。每天约 1,440 次调度机会，不能据此估算成交量。

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) 每账号最多 5 个 Cron、每日 100,000 次请求，每次 Cron 的 CPU 时间为 10 ms。签名可能超出这项限制，Cron 只负责触发。
- [SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/) 每账号免费档最多 100 个类，单次调用默认 CPU 上限 30 秒。[免费用量](https://developers.cloudflare.com/durable-objects/platform/pricing/)每日 100,000 次请求、13,000 GB-s。即使执行器不存数据，也会消耗请求和运行时长，账号的 SQLite 读写超限也可能阻止对象启动。

核对账号内所有应用的实际 CPU、请求、时长、[存储用量](capacity.md)和失败记录。免费额度会变动，无法保证足以运行，链上 Gas 和节点费用另计。

## English

Choose **Direct** or **Delegated** during initial setup to fulfill orders first and sweep later, for example after enough payments accumulate or fees fall. Both modes create and verify orders in your shop and can sweep without a Stapleport backend. Direct uses public nodes. Delegated requires [independent read RPCs](payment.md#english) on the shop Worker for each enabled chain. **Hosted** orders still use the official service and stay outside this queue.

**Quick web stores need one public payout address. Direct and Delegated start with manual sweeps.** A [quick web store](quick.md#english-quick-start) needs just one EVM address that accepts BSC USDT in `SHOP_TREASURY`. Use Data Studio to claim a plain `0x…` address. Add `eoa:` only to authorize your own personal wallet for a one-time claim. Claim your shop, back up the admin key, choose a payment mode and [sweep manually](sweep.md#english) at `/admin#sweep` whenever needed. Demo stores disable automation.

### Deploy the shop first

This guide covers [CloudShop v0.6.0](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.6.0). Check the deployed version. [Back up and upgrade existing stores](migration.md#upgrading-an-existing-store) first. Skip the remaining setup for manual sweeps.

| Use case | Automatic sweep executor | Cloudflare configuration |
| --- | --- | --- |
| 0.6.0 quick store, one application | [Embedded](#embedded-automatic-sweep-executor) | Add only `SWEEP_PRIVATE_KEY` to the shop Worker. Reuse `SHOP_TREASURY` and the Alarm. |
| Strict key isolation, [D1 store](dashboard.md#english-d1-guide) or the 0.4.0 release | [Standalone](#standalone-sweep-executor) | A private Worker in the same account uses `SWEEP_TREASURY`, `SWEEP_PRIVATE_KEY`, a service binding and Cron. |

**Choose only one.** For an existing executor, follow the [switching steps](#switch-executors) first. Both deployments share `SweepKit`, the shop queue, `merchantTick` and transaction checks. The executor calls `collectLean(treasury, token, paths, 0, 0, 0)` through an RPC to transfer tokens to the original payout address on the original chain. You pay network fees in native currency. Sweeps never trigger fulfillment, refunds or swaps.

Direct and Delegated default to the shared Collect Hub already deployed on each network. If you already manage a [live, compatible Hub](merchant-hub.md#english), you can pin its address for each network before building the shop. The embedded sweep executor shares the shop’s address configuration. To deploy a standalone sweep executor, [use the same CloudShop source version](#deploy-from-matching-source) and Hub address configuration as the shop.

Pause and reconcile before changing Hubs. Only orders on the current Hub qualify. Retain historical addresses and sweep earlier orders manually. Keep independent read RPCs available for Delegated orders.

**Never use the payout wallet’s private key.** Back up a dedicated low-balance gas wallet for each store. Set its key (`0x` plus 64 hexadecimal digits) only as a Cloudflare Secret on the selected Worker. Keep private keys out of shop pages, installers, plaintext variables, source files, command arguments and chat.

#### Embedded automatic sweep executor

1. In Cloudflare, open the production shop Worker’s Settings → Variables and Secrets. The executor removes any `eoa:` prefix from `SHOP_TREASURY`. The resulting address must match the shop’s saved payout address. After changing the address in the shop dashboard, verify it and update `SHOP_TREASURY` in Cloudflare. Changing the Secret alone leaves the shop’s saved address unchanged.
2. Select Add → **Secret** and set `SWEEP_PRIVATE_KEY` to the dedicated gas wallet key. Save and deploy. You need no `SWEEP_TREASURY`, second app, service binding or Cron.
3. Wait about a minute, then [check the connection and observe first](#observe-before-enabling-transactions) at `/admin#sweep?merchant=1`. A new key alone never enables a new rule. If the connection is missing, check the version, Alarm, deployment holding the Secret and bindings below.

The quick store uses three SQLite-backed Durable Object classes in one application. Retain `ShopVault` and `ShopStore` from migration `v1` and the `SWEEP_ENGINE` → `SweepExecutor` binding added with `v2`. These migration tags are separate from the shop database version.

**The Secret is scoped to the entire shop Worker deployment.** The current HTTP handlers and shop business logic receive no private key. Anyone who can update that deployment can publish code that reads the Secret. For strict isolation, deploy a standalone executor and control its edit and deployment permissions separately.

<a id="deploy-the-signer-from-the-dashboard"></a>

#### Standalone sweep executor

The dashboard button supports first-time standalone deployment for Direct and Delegated shops using the public Hub. Shop Worker names must have at most 57 lowercase letters, digits and hyphens, starting and ending with a letter or digit. For longer names, a name collision, a pinned release, custom code or a merchant-managed Hub, [use matching source](#deploy-from-matching-source). Update existing standalone executors in place.

1. Open `/admin#sweep?merchant=1`. In a quick store, expand 「备选方案 · 独立部署执行器」. Check the production shop Worker name. On a custom domain or preview URL, enter the production Worker name from Cloudflare without the domain. Copy the suggested project name. Select [独立部署自动归集执行器](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/sweep) to deploy the standalone sweep executor. Check that the public `sweep` branch of `ZWJKFLC/stapleport-cloudshop` matches the shop version.
2. Choose the **same Cloudflare account as the shop**, connect Git, select a private repository and turn off preview builds. Replace the default project name with the exact name from the dashboard, `<shop-worker-name>-sweep`. For a shop named `my-shop`, use `my-shop-sweep`. This name determines which shop the executor connects to.
3. Keep the default build and deployment commands. Set both fields in the standalone executor’s **Cloudflare Secrets**. Copy the public `0x` payout address from the shop without `eoa:` for `SWEEP_TREASURY`. Use the dedicated low-balance gas wallet key for `SWEEP_PRIVATE_KEY`. Keep this key out of the shop Worker in standalone mode.
4. Deployment sets up `SHOP_QUEUE` pointing to your shop’s `MerchantQueue`, `SWEEP_ENGINE` pointing to `MerchantSigner` and a Cron Trigger every minute. No additional D1 database is needed. Verify the bindings, schedule and absence of public domains, preview URLs and routes. Return to the shop to [check the connection and observe simulations](#observe-before-enabling-transactions).

<a id="configure-the-signer-from-matching-source"></a>

#### Deploy from matching source

1. Use the same [source](https://github.com/ZWJKFLC/stapleport-cloudshop/tree/v0.6.0) and Hub addresses as your shop with Node.js 22.13 or newer. Run `npm ci` in the directory containing `package.json`, then check the shop account with `npx wrangler login`. For an existing standalone executor, pause each rule and reconcile pending transactions first. Keep the original configuration and Worker name and skip creation.
2. Replace both placeholders, including the angle brackets. Use the deployed shop Worker name and the public `0x` treasury address saved in your shop. Omit any `eoa:` prefix. Never pass a private key, seed phrase, admin key or RPC credential to this command.

```sh
npm run setup:sweep -- --shop <shop-worker-name> --treasury <public-address>
```

3. This writes only the Git-ignored local file `wrangler.sweep.local.jsonc`. It runs offline, leaves existing files untouched and deploys nothing. Review any existing file before reuse. Check that `name` is unused for the first deployment. It normally ends in `-sweep`. Long names are shortened with a digest. If another Worker already uses that name, edit only `name` in the new file. Check that `SHOP_QUEUE` points to your shop's `MerchantQueue` and `SWEEP_TREASURY` matches your saved address. The standalone executor has no public route or shop database binding. The configuration disables workers.dev, preview URLs and observability.
4. **Deploy the standalone executor, verify that it has no public domains or routes, then set its secret.** Keep `--config` on both commands. Enter the private key of a separate, low-balance hot wallet dedicated to this shop's gas only when prompted by the second command. Use `0x` followed by 64 hexadecimal digits.

```sh
npx wrangler deploy --config wrangler.sweep.local.jsonc
npx wrangler secret put SWEEP_PRIVATE_KEY --config wrangler.sweep.local.jsonc
```

#### Keys and nodes for both deployment methods

Restrict edit and deployment access to the selected Worker. [Setting a secret](https://developers.cloudflare.com/workers/configuration/secrets/) deploys a new version immediately. Keep this wallet separate from other software. Gas requires BNB on BSC and ETH on Ethereum, Base and Arbitrum One. If on-chain `collect_auth` is nonzero, verify authorization for this wallet.

The automatic sweep executor uses public nodes by default. It does not inherit the shop’s read RPCs. To override a network, set `SWEEP_RPC_URL_<chainId>` as a Secret on the Worker running the executor. Use a trusted independent HTTPS node supporting standard JSON-RPC batches, finalized blocks, historical state, simulation, broadcasting and receipts. Avoid read-only proxies, Stapleport domains, IP addresses, query strings and redirects. Use this command only for a standalone deployment from source. For networks other than BSC, replace `56` with `1`, `8453` or `42161`.

```sh
npx wrangler secret put SWEEP_RPC_URL_56 --config wrangler.sweep.local.jsonc
```

### Observe before enabling transactions

**In standalone mode**, Cron wakes the private Worker’s `MerchantSigner` SQLite-backed Durable Object every minute. It contacts the shop over a [private service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/#named-entrypoints). Job records stay in the shop. Retain the standalone executor’s `SWEEP_ENGINE` binding and `v1` migration on upgrades. If an older configuration lacks them, generate a fresh file in a separate copy of the matching source, compare it with your old file and keep the existing Worker name.

At `/admin#sweep?merchant=1`, select 「检查连接」 or refresh the page. Look for 「最近已连接」 and verify the last executor type, a connection within the past 10 minutes, the payout address and the separate gas wallet address. For embedded mode, check the shop Alarm and `SWEEP_ENGINE`. For standalone mode, also check both Worker names and versions, the Secret’s target, `SHOP_QUEUE` and Cron. [Cron changes](https://developers.cloudflare.com/workers/configuration/cron-triggers/) can take up to 15 minutes to propagate. Resolve address mismatches and executor conflicts before proceeding. See [switching steps](#switch-executors).

Each network and token contract has a separate rule. The default is `manual`. Choose `observe`, set limits, check the addresses and confirm with your shop admin key. Observation simulates eligible batches without signing or broadcasting. After a successful simulation review outstanding orders and costs. Check for other executors or manual transactions on those channels before choosing `auto`.

| Setting | Meaning |
| --- | --- |
| `minimum` | Batch threshold from 0.000001 to 10,000,000 tokens, up to 6 decimal places. Each mode considers its oldest 10 candidates by verification time. The full candidate total may span multiple batches. |
| `delayMinutes` | Wait 0 to 43,200 minutes after each order's payment verification. |
| `intervalMinutes` | Wait 0 to 43,200 minutes between submissions under the same rule. Scheduling and pending transactions still apply at zero. |
| `maxGasPriceWei` | Enter a positive gas price up to 1,000 Gwei with up to 9 decimal places. |
| `maxFeeWei` | Enter a positive fee per batch up to 0.1 BNB or ETH with up to 18 decimal places. Both fee fields convert to integer wei on submission. |
| `dailyLimit` | 1 to 1,440 transactions per network and token per UTC day. The count resets at midnight UTC. Recorded attempts include failures and uncertain broadcasts. |

**Automation can sweep previously delivered Direct or Delegated orders**, even after a change to the mode for new orders. Only verified, fully paid, delivered and unswept orders without additional payments qualify. Each batch includes up to 10 orders with the same network, token and payment mode. The original treasury and Hub must match the current settings. The contract takes each channel's entire balance at execution. Later payments can affect the amount. Failed balance, permission, block or simulation checks, insufficient gas funds or excessive costs prevent submission. The Base budget includes estimated L1 data and operator fees. The fee cap is a pre-signing check. Reconcile actual costs on-chain, including gas spent on failures.

### Pause and reconcile

- Pause each rule and confirm the return to `manual` with your admin key. Closing the store or disabling a checkout option only affects new sales. Recorded transactions can still be broadcast. Pausing cannot cancel them. Pause and reconcile outstanding transactions before changing either wallet, upgrading or restoring a backup.
- The executor records a transaction hash in the shop before broadcasting. If the result is unknown, keep that hash. Check recent jobs against the original chain receipt, channel transfers, treasury credit and gas spent. If no receipt is available, check the original transaction hash and gas wallet nonce. `pending` and `review` block new automatic transactions on the same chain. A timeout never triggers automatic re-signing. Avoid duplicate manual sends, clearing records or restoring old data to bypass this protection.
- After `confirmed`, recheck the shop ledger. For `reverted`, inspect the failure, gas spent and remaining balances before enabling automation again. Verify [wallet results](sweep.md#english) separately from fulfillment.

### Switch executors

1. Under 「资金归集 → 商家自动归集」, pause **all** observe and automatic rules and return them to manual. Pausing sales leaves sweeps active.
2. Keep the old executor available while reconciling all outstanding transactions. For any `pending` or `review` job, check the original hash, receipt and gas wallet nonce before switching.
3. Stop the old executor. For embedded mode, remove `SWEEP_PRIVATE_KEY` from the shop Worker. For standalone mode, stop the executor’s Cron and keep the shop’s own schedule. Confirm that no fresh connection appears. Wait until **more than 10 minutes** have passed since the last connection.
4. Configure only the new executor. Shops with a connection history hide the initial deployment button. To switch to standalone mode, [deploy from matching source](#deploy-from-matching-source). Recheck the connection, both wallets, Hub, earlier orders and fee limits. Save each market’s rule in observe mode again. Review simulations before enabling each rule. If a conflict persists, check the previous Secret or Cron. Never run both executors at once.

### Check usage

Quick stores use three SQLite-backed Durable Object classes and no Cron for the embedded executor. Standalone deployment adds one Cron Trigger and one SQLite-backed Durable Object class. D1 shops also have their own Cron. Roughly 1,440 scheduling opportunities per day do not predict order throughput.

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) allows 5 Cron Triggers and 100,000 daily requests per account with 10 ms of CPU per Cron invocation. Signing can exceed that CPU budget, so Cron only triggers the object.
- [SQLite-backed Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/) have a default CPU limit of 30 seconds per invocation and a 100-class limit per free account. [Free allowances](https://developers.cloudflare.com/durable-objects/platform/pricing/) include 100,000 requests and 13,000 GB-s of duration per day. The executor uses requests and duration even without writing data. Exceeding the account's SQLite row limits can prevent the object from starting.

Measure actual CPU, requests, duration, [storage usage](capacity.md#english-capacity-notes) and failures across the account. Free limits can change and may be insufficient. Budget separately for gas and RPC charges.
