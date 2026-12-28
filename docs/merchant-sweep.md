# 商家自动归集 · Merchant-run sweeps

[English](#english) · [收款方式](payment.md#选择收款方式) · [手动归集和核账](sweep.md)

首次开店时选 **钱包直连** 或 **自托管或第三方委托**，可以先交付、等金额累积或网络费降低后再归集。两种方式都由本店建单、验款和安排归集，无需 Stapleport 后端。直连使用内置公共节点。委托需先在店铺 Worker 配好各链独立的只读 RPC。第三种方式 **官方托管** 的订单仍走官方服务，不进入下述队列。

只需手动归集时，到 `/admin#sweep` 用钱包操作即可。自动归集需要你在同一 Cloudflare 账号增加一个私有签名 Worker。它通过区块链节点调用 `collectLean(treasury, token, paths, 0, 0, 0)`，在原链将代币转到订单原收款地址。商家另付原生币网络费。归集不会触发交付、退款或换币。

默认合约是公用 Collect Hub。若需要合约管理权也独立，请配置[商家自管 Hub](merchant-hub.md)。自动归集只接收当前合约的订单。更换前暂停并核清在途交易，保留历史地址，用钱包分别处理旧单。店铺和签名 Worker 须使用相同源码及合约表。委托订单需保持该链独立只读节点可用。

## 先部署店铺，再配置签名 Worker

先部署[快捷版](quick.md)或 [D1 版](dashboard.md)，已有店铺先按[原店升级](migration.md#原店升级)更新。快捷版先认领新店。完成收款设置后，核对店铺 Worker 名称和公开收款地址。签名端通过店铺的 `MerchantQueue` 接口取任务，0.4.0 的 D1 单文件已包含该接口。演示店不能启用。

### 从后台部署签名 Worker

当前选择直连或委托、使用公用 Hub 且首次添加签名端的店铺，可在后台点按钮部署。店铺 Worker 名最长 57 个字符，只用小写字母、数字和短横线，首尾为字母或数字。名称过长、签名项目名已占用、已有签名端、固定源码版本、定制代码或自管 Hub，请用[本地配置](#用同版源码配置签名-worker)。已有签名端只升级原项目。

1. 打开本店后台「资金归集 → 商家自动归集」或 `/admin#sweep?merchant=1`，核对「店铺 Worker 名」。使用自定义域名或预览网址时，手动填入 Cloudflare 中正式店铺的 Worker 名，不带域名。复制后台给出的签名项目名。点[部署私有签名 Worker](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/sweep)，核对来源为 `ZWJKFLC/stapleport-cloudshop` 的 `sweep` 分支。按钮跟随该分支的当前版本，先确认与店铺版本匹配。
2. 选择**店铺所在的 Cloudflare 账号**，连接 Git，勾选「创建专用 Git 存储库」，取消「启用预览构建」。把项目名从默认的 `cloudshop-private` 改成后台给出的 `店铺Worker名-sweep`。例如店铺为 `my-shop`，签名项目就必须叫 `my-shop-sweep`。名称决定连接哪家店。每家店各用一个签名端和独立的 Gas 钱包。
3. 保留默认构建和部署命令。在签名 Worker 的 **Cloudflare Secrets** 中填两项。`SWEEP_TREASURY` 是本店公开的 `0x` 收款地址，去掉 `eoa:`。`SWEEP_PRIVATE_KEY` 是本店专用低余额 Gas 钱包的私钥（`0x` 加 64 位十六进制字符），请先安全备份。**切勿使用收款钱包私钥。** 不要把私钥填进店铺、安装页、普通变量或仓库。
4. 部署会自动配置 `SHOP_QUEUE` 到本店的 `MerchantQueue`、`SWEEP_ENGINE` 到 `MerchantSigner` 和每分钟一次的 Cron，无需另建 D1。核对这些绑定和定时任务、确认没有公开域名或路由，再回店铺[检查连接并仅观察](#先观察再按链和代币开启)。新规则默认手动归集。

### 用同版源码配置签名 Worker

1. 使用与店铺相同的源码和合约表，安装 Node.js 22.13 或更高版本。在含 `package.json` 的目录运行 `npm ci`，通过 `npx wrangler login` 核对店铺所在的账号。已有签名端先暂停各条规则并核清在途交易，保留原配置和签名 Worker 名，跳过新建步骤。
2. 从本店后台复制**公开收款地址**。将下方两处尖括号连同内容替换掉。店铺名填 Cloudflare 中实际部署的 Worker 名称，地址以 `0x` 开头，不加 `eoa:`。命令不接收私钥、助记词、管理钥匙或 RPC 密钥。

```sh
npm run setup:sweep -- --shop <店铺Worker名> --treasury <公开收款地址>
```

3. 这一步只在本地生成 Git 忽略的 `wrangler.sweep.local.jsonc`，不联网、不部署、不覆盖。已有文件时先核对原配置。检查 `name` 是本店专用的新名称，通常为店铺名加 `-sweep`，长名称会缩短并附摘要。若已被其他 Worker 占用，只改新文件的 `name` 另取未用名。确认 `SHOP_QUEUE` 指向自己的店铺和 `MerchantQueue`，`SWEEP_TREASURY` 与本店保存的地址一致。签名 Worker 关闭公开地址、预览和可观测性，未设置路由，不绑定店铺数据库。
4. **先部署签名 Worker，核对没有公网域名和路由，再设置 Secret。** 两条命令都必须保留 `--config`。只在第二条命令的交互提示中输入本店独立、低余额、仅付 Gas 的热钱包私钥，格式为 `0x` 加 64 位十六进制字符。

```sh
npx wrangler deploy --config wrangler.sweep.local.jsonc
npx wrangler secret put SWEEP_PRIVATE_KEY --config wrangler.sweep.local.jsonc
```

### 两种部署方式的密钥与节点设置

**永远不要使用收款钱包私钥。** 不把付费私钥放入店铺 Worker、后台表单、配置文件、命令参数、仓库或聊天。限制可编辑签名 Worker 的人员。[写入 Secret](https://developers.cloudflare.com/workers/configuration/secrets/) 会立即发布新版本。付费钱包不要与其他程序共用。BSC 使用 BNB，Ethereum、Base 和 Arbitrum One 使用 ETH。若链上 `collect_auth` 非零，核对此付费钱包已获授权。

签名 Worker 默认独立连接各链公共节点，不继承店铺的只读 RPC。可用签名 Worker 的 Secret `SWEEP_RPC_URL_<chainId>` 指定可信的独立 HTTPS 节点。节点须支持标准 JSON-RPC 批量请求、最终区块、历史状态、模拟、广播和回执。勿使用只读网关、Stapleport 域名、IP 地址、查询参数或重定向。从后台部署时，在 Cloudflare 的签名 Worker 下设置该 Secret。使用本地配置时可运行以下 BSC 示例，其他链将 `56` 换成 `1`、`8453` 或 `42161`。

```sh
npx wrangler secret put SWEEP_RPC_URL_56 --config wrangler.sweep.local.jsonc
```

## 先观察，再按链和代币开启

签名 Worker 的 Cron 每分钟唤起同一 Worker 内的 SQLite Durable Object `MerchantSigner`，由它通过[私有服务绑定](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/#named-entrypoints)联系店铺、拉取任务、核对链上状态并按规则签名。它不向自己的存储写入密钥或任务，任务记录保留在店铺。升级时保留签名 Worker 的 `SWEEP_ENGINE` 绑定和 `v1` 迁移标签。若本地旧配置缺少它们，先在另一份同版源码副本中生成新配置，与原配置比对后保留原签名 Worker 名再升级。

打开本店 `/admin#sweep?merchant=1`，点「检查连接」或刷新页面，核对最近 10 分钟的连接、收款地址和付费钱包。连不上时检查两个 Worker 的版本和名称、Secret 所属 Worker、`SWEEP_ENGINE`、`SHOP_QUEUE` 与 Cron。[Cron 变更](https://developers.cloudflare.com/workers/configuration/cron-triggers/) 最长可能需要 15 分钟生效。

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
- 签名 Worker 在广播前先向店铺登记交易哈希。若广播结果未知，保留哈希，在「最近归集任务」核对原链回执、通道转出、收款钱包入账和实付费用。未找到回执时，按原交易哈希和付费钱包的交易序号（nonce）核查。`pending` 或 `review` 会阻止同链新的自动交易。系统不会因超时重新签名。切勿重复手动发送、清空记录或用旧备份绕过保护。
- `confirmed` 后复查店铺账本。遇到 `reverted`，先核实失败原因、Gas 支出和剩余余额，再决定是否重新开启。店铺的交付记录和链上归集结果分别核对，见[钱包核对](sweep.md)。

## 用量检查

签名 Worker 额外占用 1 个 Cron 和 1 个 SQLite Durable Object 类。D1 版店铺另有一个 Cron，快捷版使用 Alarm。每天约 1,440 次调度机会，不能据此估算成交量。

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) 每账号最多 5 个 Cron、每日 100,000 次请求，每次 Cron 的 CPU 时间为 10 ms。签名可能超出这项限制，Cron 只负责触发。
- [SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/) 每账号免费档最多 100 个类，单次调用默认 CPU 上限 30 秒。[免费用量](https://developers.cloudflare.com/durable-objects/platform/pricing/)每日 100,000 次请求、13,000 GB-s。即使签名对象不存数据，也会消耗请求和运行时长，账号的 SQLite 读写超限也可能阻止对象启动。

核对账号内所有应用的实际 CPU、请求、时长、[存储用量](capacity.md)和失败记录。免费额度会变动，无法保证足以运行，链上 Gas 和节点费用另计。

## English

Choose **Direct** or **Delegated** during initial setup to fulfill orders first and sweep later, for example after enough payments accumulate or fees fall. Both modes create and verify orders in your shop and can sweep without a Stapleport backend. Direct uses public nodes. Delegated requires [independent read RPCs](payment.md#english) on the shop Worker for each enabled chain. **Hosted** orders still use the official service and stay outside this queue.

For [manual sweeps](sweep.md#english), use your wallet at `/admin#sweep`. Automation adds a private signing Worker in your own Cloudflare account. It uses a blockchain node to call `collectLean(treasury, token, paths, 0, 0, 0)`. Tokens move to the original treasury on the original network. You pay network fees in native currency. Sweeping never triggers fulfillment, refunds or swaps.

The public Collect Hub is the default. For independent contract control, configure a [merchant-managed Hub](merchant-hub.md#english). Automation only selects orders for the current Hub. Pause and reconcile pending transactions before rotating. Retain historical pins and sweep those orders separately with your wallet. Build both Workers from the same sources and pins. Keep the independent read RPC for each Delegated network available.

### Deploy the shop first

Deploy a [quick store](quick.md) or a [D1 store](dashboard.md#english-d1-guide). For an existing store, [back up and update the original Worker](migration.md#upgrading-an-existing-store). Claim a new quick store, complete payment setup and check the deployed Worker name and public treasury address. The signer reads jobs through the shop’s `MerchantQueue` entrypoint, included in the 0.4.0 D1 bundle. Demo shops cannot enable automation.

#### Deploy the signer from the dashboard

The dashboard button is available to Direct and Delegated shops using the public Hub when setting up a signer for the first time. The shop Worker name can have up to 57 lowercase letters, digits and hyphens, starting and ending with a letter or digit. For longer names, a name collision, an existing signer, a pinned release, custom code or a merchant-managed Hub, use the [local configuration](#configure-the-signer-from-matching-source). Update an existing signer in place.

1. Open `/admin#sweep?merchant=1` in your shop and check the production shop Worker name. On a custom domain or preview URL, enter the production Worker name shown in Cloudflare, without the domain. Copy the suggested signer project name. Select [部署私有签名 Worker](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop/tree/sweep) to deploy the private signer. Verify the `sweep` branch of `ZWJKFLC/stapleport-cloudshop`. The button follows that branch, so check that its version matches the shop.
2. Choose the **same Cloudflare account as the shop**, connect Git, select a private repository and turn off preview builds. Replace the default `cloudshop-private` project name with the exact name from the dashboard, `<shop-worker-name>-sweep`. For a shop named `my-shop`, use `my-shop-sweep`. This name determines which shop the signer connects to. Give each shop its own signer and gas wallet.
3. Keep the default build and deployment commands. Set both fields in the signer’s **Cloudflare Secrets**. Enter the shop’s public `0x` address without `eoa:` for `SWEEP_TREASURY`. Back up your separate low-balance gas wallet first. Enter its key (`0x` plus 64 hex digits) only as `SWEEP_PRIVATE_KEY`. **Never use the treasury private key.** Keep keys out of the shop, installer, plaintext variables and repository.
4. Deployment sets up `SHOP_QUEUE` pointing to your shop’s `MerchantQueue`, `SWEEP_ENGINE` pointing to `MerchantSigner` and a Cron Trigger every minute. No additional D1 database is needed. Verify the bindings, schedule and absence of public domains and routes. Return to the shop to [check the connection and observe simulations](#observe-before-enabling-transactions). New rules start in manual mode.

#### Configure the signer from matching source

1. Use the same sources and Hub addresses as your shop with Node.js 22.13 or newer. Run `npm ci` in the directory containing `package.json`, then check the shop account with `npx wrangler login`. For an existing signer, pause each rule and reconcile pending transactions first. Keep the original configuration and signer name and skip creation.
2. Replace both placeholders, including the angle brackets. Use the deployed shop Worker name and the public `0x` treasury address saved in your shop. Omit any `eoa:` prefix. Never pass a private key, seed phrase, admin key or RPC credential to this command.

```sh
npm run setup:sweep -- --shop <shop-worker-name> --treasury <public-address>
```

3. This writes only the Git-ignored local file `wrangler.sweep.local.jsonc`. It runs offline, leaves existing files untouched and deploys nothing. Review any existing file before reuse. Check that `name` is unused for the first deployment. It normally ends in `-sweep`. Long names are shortened with a digest. If another Worker already uses that name, edit only `name` in the new file. Check that `SHOP_QUEUE` points to your shop's `MerchantQueue` and `SWEEP_TREASURY` matches your saved address. The signer has no public route or shop database binding. The configuration disables workers.dev, preview URLs and observability.
4. **Deploy the signer, verify that it has no public domains or routes, then set its secret.** Keep `--config` on both commands. Enter the private key of a separate, low-balance hot wallet dedicated to this shop's gas only when prompted by the second command. Use `0x` followed by 64 hexadecimal digits.

```sh
npx wrangler deploy --config wrangler.sweep.local.jsonc
npx wrangler secret put SWEEP_PRIVATE_KEY --config wrangler.sweep.local.jsonc
```

#### Keys and nodes for both deployment methods

**Never use the treasury private key.** Keep the gas key out of the shop Worker, admin forms, configuration files, command arguments, repositories and chat. Restrict edit access to the signer. [Setting a secret](https://developers.cloudflare.com/workers/configuration/secrets/) deploys a new version immediately. Keep this wallet separate from other software. Gas requires BNB on BSC and ETH on Ethereum, Base and Arbitrum One. If on-chain `collect_auth` is nonzero, verify authorization for this wallet.

The signer uses independent public nodes by default. It does not inherit the shop's read RPCs. To override a network, set `SWEEP_RPC_URL_<chainId>` as a secret on the signer. Use a trusted independent HTTPS node supporting standard JSON-RPC batches, finalized blocks, historical state, simulation, broadcasting and receipts. Avoid read-only proxies, Stapleport domains, IP addresses, query strings and redirects. After dashboard deployment, set this secret on the signing Worker in Cloudflare. With a local configuration, use the BSC command below. For networks other than BSC, replace `56` with `1`, `8453` or `42161`.

```sh
npx wrangler secret put SWEEP_RPC_URL_56 --config wrangler.sweep.local.jsonc
```

### Observe before enabling transactions

Every minute Cron wakes the SQLite-backed Durable Object `MerchantSigner` inside the signing Worker. It contacts the shop over a [private service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/#named-entrypoints), requests work, checks the chain and signs according to the rules. The object persists no keys or tasks. The shop keeps the job records. Retain the signer's `SWEEP_ENGINE` binding and `v1` migration tag on upgrades. If an older configuration lacks them, generate a fresh file in a separate copy of the matching sources, compare it with your old file and keep your existing signer name when upgrading.

At `/admin#sweep?merchant=1`, select 「检查连接」 or refresh the page. Verify a connection within the past 10 minutes, the treasury and the gas wallet address. If missing, check both Worker names and versions, the secret's target, `SWEEP_ENGINE`, `SHOP_QUEUE` and Cron. [Cron changes](https://developers.cloudflare.com/workers/configuration/cron-triggers/) can take up to 15 minutes to propagate.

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
- The signer records a transaction hash in the shop before broadcasting. If the result is unknown, keep that hash. Check recent jobs against the original chain receipt, channel transfers, treasury credit and gas spent. If no receipt is available, check the original transaction hash and gas wallet nonce. `pending` and `review` block new automatic transactions on the same chain. A timeout never triggers automatic re-signing. Avoid duplicate manual sends, clearing records or restoring old data to bypass this protection.
- After `confirmed`, recheck the shop ledger. For `reverted`, inspect the failure, gas spent and remaining balances before enabling automation again. Verify [wallet results](sweep.md#english) separately from fulfillment.

### Check usage

The signer uses one extra Cron Trigger and one SQLite-backed Durable Object class. D1 shops use another Cron and quick shops use an Alarm. Roughly 1,440 scheduling opportunities per day do not predict order throughput.

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) allows 5 Cron Triggers and 100,000 daily requests per account with 10 ms of CPU per Cron invocation. Signing can exceed that CPU budget, so Cron only triggers the object.
- [SQLite-backed Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/) have a default CPU limit of 30 seconds per invocation and a 100-class limit per free account. [Free allowances](https://developers.cloudflare.com/durable-objects/platform/pricing/) include 100,000 requests and 13,000 GB-s of duration per day. The signer uses requests and duration even without writing data. Exceeding the account's SQLite row limits can prevent the object from starting.

Measure actual CPU, requests, duration, [storage usage](capacity.md#english-capacity-notes) and failures across the account. Free limits can change and may be insufficient. Budget separately for gas and RPC charges.
