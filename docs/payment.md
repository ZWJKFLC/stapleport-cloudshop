# 收款与交付 · Payments and fulfillment

[English](#english) · [网络与币种设置 / Market settings](./markets.md) · [归集与核账 / Sweeping and reconciliation](./sweep.md)

**CloudShop 0.3.0 默认只收 BSC USDT。** 新店零售底价为 0.1 USDT，v2 老店保留 1 USDT。降低旧店零售底价和增加网络需由店主分别确认。新的 EIP-712 限额授权与配套执行器只在 BSC USDT 和 Base USDC 的本地分叉测试，尚未上主网。

**在有效期内恰好付足，经最终确认和验款后即可履约。** 无需等待归集。归集前，尚未转出的款项留在订单专属地址，店主收款钱包（国库）余额不会因此增加。付款、履约、归集分别跟踪。

## 开通和变更

1. 先备份店铺数据库、配置和密钥，检查优惠后的最低实付金额。数据库 v2 保留 1 USDT 零售底价。旧店要先在「店铺设置 → 零售底价」确认升级到 v3，才可使用 0.1 USDT 底价和可选网络。分销商预存仍走 BSC USDT，最低 1 USDT。
2. 保存收款方案和你能控制的公开钱包地址。逐链确认该地址能接收所选代币和合约转账，尤其注意合约钱包与交易所地址。格式通过不能证明所有权。店铺不需要钱包私钥、助记词、Collect 令牌或回调密钥。
3. 在「收款网络与币种（可选）」保留 BSC USDT，首次至少多选一项。核对链 ID、合约和国库，勾选逐链确认，用店铺管理钥匙保存。首次开通升至数据库 v4，之后只保留 BSC USDT 也仍是 v4。请继续用支持 v4 的程序读写订单。
4. 换国库前先只保留 BSC USDT 并保存，再更换地址，逐链确认后重新开通所需选项。关闭选项、更换模式或国库只影响新单。保留原国库控制权和各链委托节点的读取能力，直到历史账单全部核清。原单不随设置改变。

## 支持的链与代币

商品按 USDT 标价，启用 USDC 时按相同面额支付。例如实付为 5.25，选 Base USDC 就转 5.25 USDC。店铺不兑换、不跨链合并。**下表合约只用于核对代币，收款地址以订单为准。**

| 网络 / Network | 链 ID / Chain ID | 代币 / Token | 精度 / Decimals | 网络费 / Gas | 代币合约 / Token contract |
| --- | --- | --- | --- | --- | --- |
| BSC | 56 | USDT | 18 | BNB | `0x55d398326f99059ff775485246999027b3197955` |
| BSC | 56 | USDC | 18 | BNB | `0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d` |
| Ethereum | 1 | USDC | 6 | ETH | `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48` |
| Ethereum | 1 | USDT | 6 | ETH | `0xdac17f958d2ee523a2206206994597c13d831ec7` |
| Base | 8453 | USDC | 6 | ETH | `0x833589fcd6edb6e08f4c7c32d4f71b54bda02913` |
| Arbitrum One | 42161 | USDC | 6 | ETH | `0xaf88d065e77c8cc2239327c5edb3a432268e5831` |
| Arbitrum One | 42161 | USDT | 6 | ETH | `0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9` |

## 选择收款方式

| 店铺设置 | 建单和验款 | 归集 |
| --- | --- | --- |
| 官方托管 `hosted`（默认） | 在 Stapleport 登记、查询订单，店铺另用对应链的内置节点复核。 | 符合现行条件时官方执行器可代归集，也可手动归集。 |
| 钱包直连 `direct` | 店铺自己建单，通过内置只读节点验款。 | 手动归集或另行安排执行器。 |
| 自托管或第三方委托 `delegated` | 店铺自己建单，按链使用店主指定的只读网关。 | 网关不签名。手动归集或另行委托执行。 |

| 链 / Chain | 托管与直连内置 RPC / Built-in RPC | 委托模式服务端密钥 / Delegated server secret |
| --- | --- | --- |
| BSC 56 | `https://bsc-dataseed.bnbchain.org/` | `SHOP_RPC_URL` |
| Ethereum 1 | `https://ethereum-rpc.publicnode.com/` | `SHOP_RPC_URL_1` |
| Base 8453 | `https://base-rpc.publicnode.com/` | `SHOP_RPC_URL_8453` |
| Arbitrum One 42161 | `https://arb1.arbitrum.io/rpc` | `SHOP_RPC_URL_42161` |

委托模式须先为每条已选链配置完整的 HTTPS 地址。`SHOP_RPC_URL` 只用于 BSC，缺配置或故障时不会回退到其他链、模式或国库。使用可信的公网域名、默认端口，避免 IP 字面量、私网主机名、用户信息、查询参数、片段和重定向。地址检查无法确认 DNS 解析或节点诚实性。节点须支持最终区块和历史区块的合约读数。

## 开店自检

保存后在「店铺设置 → 开店自检」点击「检查运行状态」。开通多链后逐项点「检查」按钮。查看读到的网络、代币、国库、最终区块和最近的定时任务记录。自检用随机临时通道读取 Hub，不登记订单、不转账。托管模式额外读取 `GET /api/health` 并检查对应链已启用。自检通过仅说明当时这些读取成功，无法保证历史数据可用、实际建单、转账或归集成功。

## 付款与交付

- 买家选定网络和币种后，按订单最终应付 `amount` 付款，最多 6 位小数。购物车整单一个地址。二维码仅含地址，需手填金额，另备网络费。确保扣除提现费后收款地址恰好收到应付金额。错链、同名异合约代币或原生币无法触发交付。
- 已发送转账时可点「我已转账，收起付款信息」。它在当前标签页隐藏付款信息，继续轮询。仅在确认未转账时重新展开。禁用会话存储后，刷新页面可能恢复显示。此操作不改变服务器状态，也不能加速确认或触发发货。直连和委托模式在最终确认前可能仍显示待付款，请勿再付。
- 以订单显示的截止时间为准。托管有效期从服务签发起最长 30 分钟，直连和委托为创建后 30 分钟。尽早转账，交易需在截止前上链。看到「确认中」请等待，勿重复付款。保留原单和取货凭证，每单的专属地址不再分给新单。
- 店铺核对累计到账，即专属地址余额加历史已归集总额。截图、交易哈希、页面跳转或官方到账提示均不足以发货。首次验款跨过截止时间时，须等待最终区块越过截止点。累计已足额时，回查截止前最后一块。
- 例如订单应付 5 USDC，截止前恰好付清，之后又收到 1 USDC。若首次核验时已能证实两笔，则按 5 USDC 履约一次，累计到账 6 USDC，追加的 1 USDC 单独核账。如果截止前只有 4 USDC，期后才补足，需人工复核。期内超付、到期只收到部分款项或关键历史证据确实缺失也转人工。已签发的订单须在最终区块越过截止点、累计到账为零且无先前收款记录时才能按未付款释放库存。已过期并释放库存的订单不会自动恢复交付。
- `pending`、`partial`、`confirming` 分别表示待付款、少付、等待确认。首次验款得到 `funded` 或 `collected` 都可以启动履约，每单只启动一次，后续归集、余额清零或追加款不会再次发货。`expired` 或 `review` 时先联系店主核对原单。
- [买家订单](./api.md#取货和恢复)另有履约状态。自动发货商品在 `delivered` 时取货，人工订单 `paid` 后还需店主交付。上游供货需另核采购结果。人工交付和买家取回均须在下单后 7 天内完成。

## 归集与成本

「试算自动归集门槛」供已采用 0.1 底价的托管店铺按链、币种和金额查询，开通该币种前也能试算。区分「当前官方门槛」与「下发规则试算」。后者可能暂停或缺失。本次费用上限、占比和最低净收不保存，不约束开单、旧执行器或实际扣费。**试算不建单、不授权、不扣款，也不保证自动归集或延后。** 小额订单请预留自行归集的网络费。

在 `/admin#sweep` 按原链、代币合约、国库分组，每次 1 至 10 笔。已归集但缺少托管回执的订单可能仍在补查净额，无需再次归集。见[手动归集、旧账单与迟到回执](./sweep.md)。

## 开发接入

- 数据库 v4 的新零售单在 `/api/quote` 和 `/api/orders` 使用店铺已启用的 `marketId`，格式为 `链ID/小写代币地址`。建单同时提交报价确认的 `expectedAmount`。切换选项后重新报价。即使只剩 BSC USDT 也须明确选择。升级前的店铺不传 `marketId`。无标记的旧单和预存沿用 BSC USDT。未知标记须拒绝，禁止删掉标记重试。
- 服务端用[支付入口](../src/payment/index.js)的 `payoutAddress` 和 `validateRpcUrl` 预检配置。首次建单前保存 `treasury, channel, amount, createdAt, mode`，明确选币的订单另带 `market = { chainId, token, decimals }`。`channel` 由 16 个安全随机字节编码为不带前缀的 32 位小写十六进制字符串。通道、收款单号和地址分别设唯一约束。
- `issuePayment(input, options)` 返回 `collectId, address, expiresAt`，有明确选币时另回传 `market`。这类订单的生产入口须设置服务端 `options.enableMarkets === true`，委托模式另传对应链的 `options.rpcUrl`。客户端不能决定开关、节点、地址、时钟、模式、通道或验款标记。时间均为 Unix 毫秒，`amount` 是十进制字符串。
- 托管原始编号来自 Collect，直连和委托用 `local_` 加通道。明确选币后 `collectId` 追加绑定订单参数的摘要，须完整保存并原样传回 `checkPayment`。原始字段与签发结果一同传入。验款返回 `received, swept`，按需附 `deadlineReceived, net`，均为**对应代币 6 或 18 位精度的最小单位整数字符串**。[店铺账本](../src/settlement.js)将这些字段统一换算至 18 位再核算，展示为十进制金额。
- 首次核收须校验 `block, blockHash, time`，满足 `time + 999 >= createdAt`、`time < expiresAt` 且 `deadlineReceived ?? received` 恰好等于应付。明确选币时再逐项核对 `verifiedFor` 的模式、链、代币、精度、Hub、国库、路径和通道。`additional_payment` 的追加款单列。首次证据入库后才可由服务端传 `verified: true` 跟踪归集，保留最初付款证明。

## 核验证据与请求预算

[传输层](../src/payment/transport.js)不发送授权头或 Cookie。不要公开订单编号、收银台链接或含服务商路径的 RPC 地址。

- [托管订单 API](https://collect.stapleport.com/developers/managed-api/) 使用 `POST https://api.stapleport.com/v1/orders`，字段为 `chain_id, kind, treasury, token, channel, expect_amount`。`kind` 为 `order`，发送十进制应付金额，按最小单位整数核对响应。查询用 `GET /v1/orders/{id}?chain_id={chainId}&fresh=1`。试算独立调用 `GET /v1/estimate?view=collection_quote` 并带链、代币、金额。
- 普通节点使用标准 JSON-RPC 批量请求，按 ID 对应结果。委托地址恰为 `https://api.stapleport.com/api/rpc`（忽略末尾斜杠）时，逐条发 `{ chain_id, request }` 并核对 `{ success: true, chain_id, result }`。其他以 `/api/rpc` 结尾的委托地址沿用 `{ chainId, request }` 和 `{ success: true, result }`。验款只需 `eth_chainId`、`eth_getBlockByNumber`、`eth_getCode`、`eth_call`、`eth_getTransactionReceipt`。
- [验款代码](../src/payment/evm.js)固定 Hub 为 `0x16c171e909c29d86267150f004bdd26a6b0d2743`。用 `keccak256(UTF-8(channel))` 求路径。固定最终块高核对链、Hub 与代币代码、版本和精度。用 `getwalletadd` 和 `gettokensreceiveds` 逐项核对地址、路径、资产和 `total_received == received == balance + paid_total`。建单时累计为零。读取后复核区块哈希，明确选币时还会复核链 ID。
- 明确选币的 BSC 单要求 `finalized` 最多落后 90 秒。其他链要求 `latest` 最多落后 90 秒，`finalized` 最多落后 30 分钟且不得超过 `latest`。均拒绝未来时间。无标记的 BSC USDT 单保留最终区块最多落后 90 秒、领先 15 秒的旧容差。这些是节点时效条件，实际等待时间取决于链。
- 明确选币时首次核收还要验证开单所在秒之前累计为零。托管取店铺创建和官方签发二者较晚者。每个历史边界最多探测 22 个高度，并复读相邻块及最终块。节点过旧、重组、临时故障会阻止本次交付。明确裁剪、缺失或查证超出上限时，无法建立付款证明的订单转人工。到期后超过一天仍无法确认的订单也会转人工。
- 不含历史和回执时，普通建单或查单用 3 次批量 RPC，托管另加 1 次订单请求。单条封装网关的基础读取分别为旧单 9 次、明确选币的 BSC 单 10 次、其他链 11 次。明确选币的每次适配器操作最多使用 40 次 HTTP，含订单、历史与回执。数据库和其他业务请求另计。为 Worker 预留额度，避免在同一请求中叠加多笔历史查询。

### 官方默认限流

| 接口 / Endpoint | 每来源 IP 每小时 / Per source IP per hour | 短时限制 / Burst |
| --- | --- | --- |
| 匿名标价建单 / Anonymous priced orders | 60 | — |
| 非缓存查单 / Uncached order reads | 3,600 | 查单 / Reads 30 / 10 s |
| 试算 / Estimates | 120 | 20 / 10 s |
| 官方 `/api/rpc` / Official proxy | 每方法 / Per method 600 | — |

共享出口的订单会竞争同一额度，不能按链将额度倍增。共享额度由服务端执行，实际限制以服务响应为准。单次 HTTP 超时 8 秒。正常建单后首查最早约 12 秒，成功查到仍待付款时，官方委托代理约 90 秒后安排下一次常规检查，其他路径约 12 秒。定时任务和排队可使间隔更长。

建单、验款或归集跟踪收到 HTTP 429 时，`chain_rate_limited` 或 `collect_rate_limited` 会使原单按 `Retry-After` 等待，支持秒数和 HTTP 日期，缺失或无效则等 60 秒，最长按一天计。冷却期间手动补查也不能提前发起。普通临时验款故障按 15 至 300 秒退避。试算限流时稍后再试，勿反复刷新。

## English

**CloudShop 0.3.0 starts with BSC USDT only.** New stores have a 0.1 USDT retail minimum. Existing v2 stores keep a 1 USDT minimum. Lowering the minimum and adding networks require separate owner approvals. The new EIP-712 fee authorization and its executor are limited to local forks of BSC USDT and Base USDC. They are unavailable on mainnet.

**An exact, timely payment can start fulfillment once the shop verifies finalized evidence.** Sweeping can happen later. Until then, unswept funds remain at the order address. The shop tracks payment, delivery and treasury transfers separately.

### Set up a shop

1. Back up the database, configuration and secrets. Review discounts before lowering the minimum. Database v2 retains a 1 USDT retail minimum. An existing v2 shop must first approve the v3 upgrade to a 0.1 USDT retail minimum in shop settings. Dealer deposits still require at least 1 BSC USDT.
2. Save the payment mode and a public treasury address you control. Verify control and support for incoming contract transfers on every selected network, especially for contract wallets and exchange addresses. Address validation cannot prove ownership. Never enter a wallet private key or seed phrase in the shop. No Collect token or callback secret is required.
3. Under the optional payment networks and tokens setting, keep BSC USDT and add at least one other choice on first activation. Check the [chain IDs and token contracts](#支持的链与代币), acknowledge control and confirm with the shop admin key. This upgrades the database to v4. Keep using v4-compatible software even if you later disable all optional choices.
4. To change the treasury, save BSC USDT alone, change the address, then confirm each network again. Changes to enabled assets, mode and treasury apply to new orders only. Keep control of old treasuries and retain RPC access for historical orders until reconciled.

### Modes, RPCs and checks

- `hosted` is the default. The shop creates and queries Collect orders and independently verifies payment on the corresponding chain. Existing automatic sweeps may run when eligible.
- `direct` creates orders locally and uses the built-in RPC for each chain. `delegated` creates orders locally and uses a read-only endpoint configured by the owner. Arrange sweeping separately in both modes.
- Use the [RPC and server secret table](#选择收款方式). For delegated mode, configure every enabled chain. `SHOP_RPC_URL` applies only to BSC. There is no fallback to another chain, payment mode or treasury. Use a trusted public HTTPS hostname on the default port. IP literals, private hostnames, user credentials, queries, fragments and redirects are rejected. URL validation cannot verify DNS resolution or node integrity. Finalized blocks and historical contract state are required.
- Save settings and run the shop health check for each enabled pair. Check the reported network, token, treasury, finalized block and recent scheduled task. A random temporary channel lets the shop read the Hub without creating an order or transferring funds. Only hosted mode also calls `GET /api/health` and checks that the chain is enabled. A pass does not establish wallet ownership, archive access or successful payment and sweeping.

### Checkout and delivery

Prices are in USDT. The same number of USDC is due when selected. A 5.25 order on Base requires 5.25 USDC. The shop performs no conversion or bridging. Use the address on the original order. **Token contract addresses in the table are for identification only.** A cart has one payment address. Its QR code contains only the address. Enter the exact discounted total, with up to six decimal places. Cover gas and withdrawal fees separately. The wrong network, a different contract with the same symbol or native currency cannot trigger delivery.

Use the displayed expiry. Hosted orders are valid for up to 30 minutes from issue. Local orders expire 30 minutes after creation. Allow time for inclusion before the deadline. Finality may come later. Keep the original order and retrieval proof. Never reuse the address or pay again while waiting for confirmation.

After sending funds you can hide the payment details for this tab. Polling continues. Hiding the instructions neither reports a payment to the server nor triggers fulfillment. With session storage blocked, details can reappear after reload. Direct and delegated verification may show a pending invoice until finality. Do not pay twice.

The shop checks cumulative receipts, equal to the balance plus past gross sweeps. Screenshots, transaction hashes, redirects and API status alone cannot authorize delivery. If the first check crosses expiry, the shop waits for finality to cross it too. When the cumulative amount is sufficient it checks the last block strictly before expiry. A 5 USDC payment in time plus 1 USDC later qualifies for one 5 USDC fulfillment and separate reconciliation of the extra 1. A payment of 4 in time and 2 late requires manual review. Overpayment before expiry, a partial payment at expiry and missing historical proof also require review. An issued but unpaid order can release stock once the finalized chain reaches expiry with no receipts and there is no earlier payment record.

`pending`, `partial` and `confirming` mean waiting for payment, insufficient payment and waiting for finality. Either `funded` or `collected` can start fulfillment at first verification. The order is fulfilled only once. Contact the merchant on `review` or `expired`. Released inventory cannot be reclaimed by a late transfer. In the [buyer order](./api.md#取货和恢复), `paid` may still require merchant delivery or supplier verification. Retrieve goods at `delivered`. Manual delivery and buyer retrieval must finish within seven days of order creation.

Hosted shops on the 0.1 minimum can estimate collection thresholds before enabling a pair. The current official threshold and the optional preview of new rules are separate. Trial limits are neither saved nor enforced on orders or execution. A quote cannot create an order, authorize a debit, guarantee a sweep or delay an existing executor. Budget for manual gas on small orders. See [sweeping and delayed receipts](./sweep.md#english).

### Integration and evidence

- Before v4, omit `marketId`. On v4, send the same enabled `marketId` (`chain ID/lowercase token address`) to `/api/quote` and `/api/orders`, even with only BSC USDT enabled. Include the quoted `expectedAmount` on creation. Requote if the choice changes. Unmarked legacy invoices and deposits keep the BSC USDT flow. Reject unknown metadata.
- Persist `treasury, channel, amount, createdAt, mode` and the explicit `market = { chainId, token, decimals }` where applicable. Use decimal strings, Unix milliseconds and a fresh 16-byte random channel encoded as 32 lowercase hex digits without a prefix. Enforce unique channels, collection IDs and addresses. In the [payment adapter](../src/payment/index.js), explicit production markets require server-side `options.enableMarkets === true`. Supply per-chain `options.rpcUrl` for delegated mode. Buyers cannot override routing, time or verification.
- Save `collectId, address, expiresAt` and any returned `market` from `issuePayment`. Keep the full ID including its binding digest for explicit markets. Pass these and the original terms to `checkPayment`. The amounts `received, swept, deadlineReceived, net` are integer strings in token base units at 6 or 18 decimals. The [ledger](../src/settlement.js) normalizes them to 18 decimals before reconciliation.
- Verify `block, blockHash, time`, `time + 999 >= createdAt`, `time < expiresAt` and exact payment via `deadlineReceived ?? received`. Match `verifiedFor` to the original mode, chain, token, decimals, Hub, treasury, path and channel for explicit markets. Keep `additional_payment` separate. Use server-side `verified: true` only after persisting the original proof.
- For hosted orders, `POST https://api.stapleport.com/v1/orders` takes `chain_id, kind, treasury, token, channel, expect_amount` with `kind` set to `order`. Send a decimal amount and check the returned base units. Query `GET /v1/orders/{id}?chain_id={chainId}&fresh=1`. Keep IDs, checkout links and RPC paths private.
- Standard endpoints require JSON-RPC batches. Only the exact official delegated endpoint `https://api.stapleport.com/api/rpc`, allowing trailing slashes, uses `{ chain_id, request }` and verifies the returned `chain_id`. Other `/api/rpc` endpoints use `{ chainId, request }`. Both require `success: true` and a result. Provide the five read methods in the [RPC reference](#核验证据与请求预算).
- The [verifier](../src/payment/evm.js) checks the fixed Hub, code, version, token decimals, wallet and totals at a finalized height and rereads block hashes. The channel path is `keccak256(UTF-8(channel))`. The initial cumulative amount must be zero. Explicit orders also require zero receipts before the opening second, using the later of order creation in the shop and issue by Collect.
- Explicit BSC orders require `finalized` within 90 seconds. Other chains require `latest` within 90 seconds and `finalized` within 30 minutes, no later than `latest`. Future timestamps fail. Legacy BSC USDT allows a finalized timestamp up to 90 seconds behind or 15 seconds ahead. These checks measure freshness. Confirmation times vary.
- Each historical boundary allows up to 22 height probes plus verification reads. Stale nodes and reorgs block delivery. Missing proof, pruned history or exhausted evidence budgets lead to review. Unresolved verification more than a day past expiry also requires review.

### Request budgets and throttling

A normal issue or check takes three RPC batches, plus one order request when hosted, before history or receipts. A single-request proxy uses 9 HTTP reads for legacy orders, 10 for explicit BSC and 11 for other chains. Each explicit adapter operation is capped at 40 HTTP requests including history, order and receipt reads. Leave room for database and business requests in the Worker.

[Default public limits](#官方默认限流) apply across a shared source IP. Follow the actual response. Each HTTP request times out after eight seconds. The first check is due after about 12 seconds. Successful outstanding checks normally schedule the next poll after 12 seconds, or 90 seconds on the official delegated proxy. Scheduling and backlog can add delay. HTTP 429 on order issue, verification or sweep tracking defers even manual retries using `Retry-After` in seconds or HTTP date format. The fallback is 60 seconds and the cap is one day. Transient verification failures back off from 15 to 300 seconds. Wait before repeating a rate-limited estimate.

### 离线验证 / Offline checks

在店铺根目录运行以下模拟测试。它们不访问公网，也不能证明线上可用性。Run these mocked tests from the shop root. They do not attest to live service availability.

```sh
node --test test/payment*.test.js test/rpc-envelope.test.js test/market-settings.test.js test/market-checks-ui.test.js test/collection-estimate.test.js
```
