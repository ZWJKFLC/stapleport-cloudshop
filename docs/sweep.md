# 延后归集与钱包核对 · Sweeping and reconciliation

[English](#english) · [收款与验款 / Payments](./payment.md) · [网络与币种设置 / Market settings](./markets.md)

**自行决定归集时间。** 开店时，在[三种收款方式](./payment.md#选择收款方式)中选「钱包直连」或「自托管或第三方委托」。默认由你手动归集，也可以在自己的 Cloudflare 账号[设置自动归集](merchant-sweep.md)，等金额累积或费用降低后再执行。选收款方案不会启动签名或广播。

官方托管单不进入商家的自动归集队列。官方执行器仍按现行条件归集，费用试算不会授权扣款。[官方托管限额授权](markets.md#官方托管的限额授权)及配套执行器仅在隔离环境和本地分叉验证，生产限额代扣尚未启用。

**订单已足额核收，就可以履约、继续接单。** 资金归集把订单专属地址的余额转入下单时指定的国库。它不会再次发货，也不能替代人工交付、处理采购异常、退款或结算上游货款。购物车整单一个通道。销售报表仅含零售订单，核账时请单列分销商预存。

## 旧账单和分组

- 进入商家后台「资金归集」`/admin#sweep`。列表按最近一次核查显示已核收、仍有余额的零售和预存订单。每页最多 40 笔。页内合计按网络与代币分列，只统计本页。展开「查看通道」核对专属地址、累计到账、已归集额和核验区块。
- 直连与委托默认使用各链已部署的公用 Collect Hub。若你已自行管理一个正常运行的[兼容 Hub](merchant-hub.md)，可在构建店铺前按链固定其地址。官方托管始终使用公用 Hub。保留历史地址，旧单仍按原合约核验。不同 Hub 的订单分开归集。
- **一笔交易只选同一网络、同一代币合约、同一 Hub、同一原国库的 1 至 10 笔订单。** 相同币名、相同地址或同一店铺都不足以合并。例如 BSC USDC 与 Base USDC 要分开，换过国库的同链同币订单也要分开。
- 未标记网络的旧单和预存沿用 BSC USDT，可与明确标记为 BSC USDT 且原国库和 Hub 都相同的订单一起归集。有标记但无法匹配[受支持的网络、合约和精度](./payment.md#支持的链与代币)时停止操作，保留原始记录排查。
- 关闭某个选项、更换方案或换国库后，已有账单仍走原链、原代币、原收款方案和原国库。保留对应的委托 RPC 与原钱包控制权。不要把旧地址用于新单。已完成的通道不会无限期追踪，之后又有人向旧地址转款时，需另查链上记录。

## 手动归集

若看到「自动归集已锁定」，先在「商家自动归集」暂停对应规则，核对已登记交易的原链回执后刷新列表。暂停不会撤回在途交易。请勿同时用钱包、其他执行器或导出参数重复处理同一批通道。

1. 在同一组勾选订单，点「复查所选」。后台每次最多并行复查两单。尤其在有托管或自托管执行器时，先核对是否已有其他人归集。
2. 使用带 EVM 钱包的浏览器，在钱包中切到该组原网络。点「连接钱包并预览」，允许读取账户。这一步核对合约、权限和余额并模拟交易，不发送交易。若 `collect_auth` 非零，只有国库或获授权钱包可执行。未限制时，其他钱包也可支付网络费，资金仍进入原国库。
3. 展开「交易参数和通道」，核对链 ID、代币合约、国库、签名钱包、Hub、路径、预计转入和费用。手动归集的协议费、垫付额和交易附带的原生币均为零。**签名钱包仍需支付网络费**，BSC 用 BNB，Ethereum、Base、Arbitrum One 用 ETH。请求的 Gas 限额按估算加 20% 余量。Base 页面执行费未含 L1 数据费和运营费，请在钱包核对总费用。
4. 点「到钱包确认交易」后，页面重新核验和模拟。账户、网络、合约、权限、余额改变或请求的 Gas 上限、单价上涨时，请重新预览。在钱包内再次核对交易后决定是否签名。店铺无需私钥、助记词或代币授权。
5. 保存钱包返回的完整交易哈希。稍后点「检查回执」，等待最终确认。核对结果后点「复查订单并结束本次核对」。钱包节点与店铺节点可能不同步，店铺列表未更新时先复查，勿重复发送。

合约按**执行时**各通道的全部余额归集。预览无法锁定金额。若他人先归集，交易仍可能消耗网络费。若期间收到追加款，实际转入也可能高于预览。不要让多个执行器或手动操作同时处理同一批通道。

## 如何核对结果

| 钱包或页面结果 | 下一步 |
| --- | --- |
| 待核对、尚未最终确认 | 保留本机记录，切到原链后稍后再查。 |
| 结果未知、未返回哈希 | 先查钱包活动。若已发出，将完整哈希填入「钱包中的交易哈希」再检查。 |
| 交易执行失败 | 核对网络费和通道余额。确认仍有余额后重新预览。 |
| 交易成功但没有归集转账 | 检查是否已有其他执行器先归集，复查累计归集和国库入账。 |
| 金额、路径或事件不符 | 逐笔核对对应代币的转账、通道和原国库入账，排查追加款或其他归集。 |
| 已最终确认且匹配 | 各通道转出、国库收款、事件和路径与本次预览一致。继续核对店铺账本。 |

请求钱包发送前，浏览器会在本机保存本批网络、代币、国库、商家自有 Hub 地址（如有）、账户、通道、金额和时间，收到哈希后追加保存。旧的无标记记录按 BSC USDT 恢复。待核对期间，同一浏览器在该站点暂停所有网络的新归集。明确拒签会清除本次记录。换设备、换浏览器或清除本机数据后，这项保护不再生效。

仅在钱包确认交易已取消、替换交易已最终确认或确实未发送后，才使用「核对已取消或已替换的交易」。这个操作复查订单并解除本机提醒，无法撤销链上交易，也不会补发交易。仍有待处理交易时保留提醒。

## 已归集但净额缺失

订单详情的 `received` 是累计到账，`swept` 是扣费前累计归集。余额为两者之差。`accepted` 是核收的原单金额。`tx` 是可核实的托管归集交易，`net` 是能单独归属这笔订单的国库净收。**横线或空值表示未知，不能记作零或全额。**

- 店铺只在托管回执与本单逐项匹配、单次归集单一通道且转入 Hub 的金额恰等于原单应付时，才登记 `net`。此时 `received - net` 可用于核对该笔代币扣减。批量或分次归集可能只有 `tx`。请按整批交易核对，避免把同一笔国库净入账重复记到每张账单。
- 手动归集页面从钱包核对交易。这个结果不会直接写入店铺验款证据或填充 `net`。直连、委托、追加款或托管未能关联的交易，请用原链钱包记录另行核账。签名钱包支付的网络费也须另计。
- 已核收且 `received = swept = accepted` 的托管单，如果还没有可验证的 `tx`，可以补查回执。此时订单已是 `swept`，会从待归集列表移除。补查只读取原订单和链上证据，不再归集或发货。已有可核实的 `tx` 但缺 `net` 时，不会反复追查或按比例猜算。
- **数据库 v4** 发现这类缺失时标记为 `receipt_pending`。定时任务优先检查到期的未清余额，再补查回执。最多安排 5 次补查，间隔依次至少为 1、3、9、27、81 分钟。失败和实际发起的人工补查也计入次数。排队、节点故障或限流会延后处理。仍无回执时转为 `receipt_missing`，停止自动补查。
- **数据库 v2/v3** 不自动扫描已清余额的订单，新发现缺回执时直接标为 `receipt_missing`。升级后也不要假设已清旧账会自动补齐。店主可在「订单详情 → 补查状态」核对符合条件的原单。缺失后的冷却时间至少 60 秒，若收到 HTTP 429，还须等待适用的 [`Retry-After`](./payment.md#官方默认限流)。反复点击无法缩短冷却时间。补查后仍可能无法核实净额。

## 自托管和委托

- 官方托管按现行条件判断能否代归集。执行器垫付网络费时，合约可能用部分代币换取原生币偿还垫款。Gas 预算、换币报价、流动性、权限和金额都会影响执行。例如，费用占比上限为 150 个基点（1.5%）时，用该上限计算可垫付额度，实际扣减以交易为准。小额单可能需要等待或手动归集。详见[现行费用说明](https://collect.stapleport.com/developers/guides/sweep-costs/)。
- 钱包直连和委托由本店建单、验款。两者均可使用[商家自动归集](merchant-sweep.md)，无需 Stapleport 后端。快捷版 0.6.0 可选内置自动归集执行器，D1 版或需隔离密钥时独立部署。两种方式共用同一套归集逻辑，通过专用的低余额 Gas 钱包和 RPC 调用链上 Collect Hub。按网络与代币设置金额、等待时间、提交间隔和费用上限，先观察，确认后再自动执行。每批最多 10 单，须同一收款方案、同链、同币，且原国库和原 Hub 均与当前配置一致。符合条件的已交付旧单也可能入选。更换 Hub 会暂停原规则的调度，请核对新合约并重新保存规则。旧 Hub 的订单请按原合约手动归集。关闭新单或切换方案不会暂停规则。
- 「自托管参数」目前仅为**使用公用 Hub 的 BSC USDT 订单**导出 [SelfSweep](https://github.com/Stapleport/Stapleport_SelfSweep) 参数。`CHAIN_IDS=56`，`TREASURY` 为原国库，`CHANNEL_ORDERS` 为逗号分隔的原始通道名。按国库分别合并去重，有新订单时更新清单。另行配置阈值与执行钱包，先用 `DRY_RUN=true` 检查。导出参数不会部署或启动 SelfSweep。该导出与本店的商家自动归集分开配置。

## 实现与验证

[钱包读取](../public/admin/sweep-wallet.js)使用浏览器的 EIP-1193 接口。[交易构造](../public/admin/sweep-tx.js)使用该组订单的原 Hub。公用 Hub 为 `0x16c171e909c29d86267150f004bdd26a6b0d2743`。调用 `collectLean(treasury, token, paths, 0, 0, 0)`，选择器 `0xd8af2e8f`。路径来自 `keccak256(UTF-8(channel))`，金额按原代币 6 或 18 位最小单位比较。

预览与签名前均在固定块高核验代码、版本、精度、`logicOf`、`collect_auth` 和 `gettokensreceiveds`，模拟后复核区块哈希。节点需要支持 `eth_estimateGas` 和 `eth_call`。即使零垫付，现行 `collectLean` 仍可能查询代币到路由器 `WETH()` 的 V2 报价。路径或流动性不足会导致模拟失败。使用商家自有 Hub 时也要核对路由和流动性。页面不会自动改用付费接口。

检查回执时核对原链、签名人、Hub、输入数据、交易附带金额、区块与执行状态，逐项匹配通道到 Hub、Hub 到国库的代币 `Transfer` 和 `LeanCollect` 事件。钱包的 `latest` 最多落后 90 秒。BSC 钱包的 `finalized` 也最多落后 90 秒，允许时钟领先 15 秒。其他链的最终区块最多落后 30 分钟且不晚于最新块，拒绝未来时间。钱包回执核对和[店铺付款验款](./payment.md#核验证据与请求预算)分别进行。

## English

**To control timing**, choose Direct or Delegated from the [three payment modes](./payment.md#english) when opening a shop. Sweep manually by default or [configure automatic sweeps](merchant-sweep.md#english) in your own Cloudflare account. You can wait for payments to accumulate or fees to fall. Selecting a payment mode alone never enables automatic execution.

Hosted orders stay outside the merchant queue. Eligible hosted orders can still be swept under existing terms. Fee previews grant no authority to debit funds. [Capped hosted authorization](markets.md#optional-hosted-fee-authorization) and execution have only been tested in isolated environments and on local forks. Production capped debits remain disabled.

Once the shop verifies full payment, it can fulfill and accept more orders. A sweep later transfers the available order balances to the original treasury. Sweeping cannot deliver twice, resolve supplier issues, refund customers or settle supplier invoices. A cart uses one channel. Reconcile dealer deposits separately from retail sales reports.

### Group current and historical invoices

Open `/admin#sweep` in the merchant dashboard. The page shows up to 40 verified retail or deposit orders with outstanding balances as of the last check. Totals cover the current page only and separate networks and tokens. Expand a channel to inspect the address, cumulative receipts, gross swept amount and verification block.

Direct and Delegated default to the shared Collect Hub already deployed on each network. If you already manage a [live, compatible Hub](merchant-hub.md#english), you can pin its address for each network before building the shop. Hosted always uses the shared Hub. Keep historical addresses to verify earlier orders against their original contracts. Orders on different Hubs require separate transactions.

**Select 1–10 orders with the same network, token contract, Hub and original treasury per transaction.** Separate BSC USDC from Base USDC and keep different treasuries separate. An unmarked legacy order or deposit uses BSC USDT and may be grouped with explicit BSC USDT orders sharing its Hub and treasury. Stop if provided metadata conflicts with the [supported assets](./payment.md#支持的链与代币).

Disabling an option or changing mode or treasury leaves existing invoices on their original terms. Retain the relevant delegated RPC access and control of old treasuries. Never reuse an order address. Reconcile later transfers to settled channels directly on the original chain. Background checks do not monitor those channels indefinitely.

### Sweep manually

For orders marked 「自动归集已锁定」, pause the matching rule under 「商家自动归集」, reconcile recorded transactions on the original chain and refresh the list. Pausing cannot cancel in-flight transactions. Avoid submitting the same channels through another wallet or executor.

1. Select a group and recheck the selected orders. The dashboard refreshes at most two at once. Look for sweeps by other executors before proceeding.
2. In a browser with an EVM wallet, switch the wallet to the original network. Connect and preview. This requests account access and simulates without sending a transaction. If `collect_auth` is nonzero, use the treasury or the authorized account. Otherwise another account can pay gas. The destination remains the original treasury.
3. Inspect chain ID, token contract, treasury, signer, Hub, paths, expected transfer and costs. Protocol fee, gas advance and native transaction value are all zero. **The signer pays network fees** in BNB on BSC or ETH on Ethereum, Base and Arbitrum One. The requested gas limit includes a 20% margin. Base execution estimates exclude L1 data and operator fees. Check the wallet's total.
4. Continue to wallet confirmation. The page checks and simulates again. Preview again if the network, account, contracts, permissions or balances change or if the requested gas limit or price increases. Check the wallet prompt before deciding whether to sign. Never provide a private key, seed phrase or token approval to the shop.
5. Save the full transaction hash. Check the receipt and wait for finality. Once reconciled, refresh the orders and close the local check. Wallet and shop RPCs can be at different heights. Recheck a stale list before considering another transaction.

The contract sweeps each channel's **full balance at execution**. The preview cannot lock that amount. Extra transfers can change it. An earlier executor can leave you paying gas for an empty sweep. Avoid running manual and automatic sweeps on the same channels at once.

### Resolve pending or unexpected results

- **Pending** — Keep the local record and check later on the original chain.
- **Unknown** — Check wallet activity first. If the transaction was sent, supply the full wallet hash and check the receipt.
- **Reverted** — Check gas spent and the remaining balances before making a new preview.
- **Success with no transfers** — Check for another executor and compare gross sweeps with treasury transfers.
- **Mismatch** — Inspect each token transfer, path, event and treasury credit for other sweeps or extra payments.
- **Finalized and matched** — Channel outflows, treasury inflow, events and paths agree with the preview. Reconcile the shop ledger too.

Before requesting a transaction, the browser stores the batch, network, token, treasury, merchant-managed Hub address (if any), signer, paths, amounts and time locally. It adds the hash when available. Old unmarked records resume as BSC USDT. One pending record blocks new sweeps on all chains for that site in the same browser. Explicit wallet rejection clears that attempt. Another device or browser, or clearing local data, removes this protection.

Use the cancellation or replacement check only after verifying cancellation, a finalized replacement or that nothing was sent. It refreshes the orders and clears the local reminder. It cannot cancel or resend a transaction.

### When a swept order has no net amount

`received` means gross cumulative receipts. `swept` means gross cumulative transfers out of the channel before deductions. The difference is the outstanding balance. `accepted` is the amount credited to the original order. `tx` identifies a verified hosted sweep and `net` is the treasury credit attributable to this order. **A dash or null means unknown.** Do not book zero or the full gross amount by default.

- Only a matching hosted receipt for one channel swept in one transaction with the exact amount due entering the Hub can establish `net`. Then `received - net` gives the token deduction. Batched or partial sweeps may have `tx` alone. Count a batch credit only once. Reconcile signer gas separately.
- A manual wallet receipt does not directly update the shop's payment proof or `net`. Use treasury records on the original chain for direct and delegated orders, extra payments and unlinked transactions.
- A verified hosted order with `received = swept = accepted` and no verified `tx` qualifies for another receipt check. It is already `swept` and leaves the outstanding list. Receipt checks read the original order and chain evidence without sweeping or fulfilling again. A verified `tx` with no attributable `net` ends automatic checks.
- **Database v4** marks newly detected missing receipts `receipt_pending`. Due balance checks take priority. Up to five additional checks are scheduled with minimum intervals of 1, 3, 9, 27 and 81 minutes. Failures and manual checks that actually run count toward this budget. Backlogs, node failures and throttling may extend it. After five misses the status becomes `receipt_missing` and automatic retries stop.
- **Database v2/v3** skips background scans of settled orders and reports `receipt_missing` directly when detected. Upgrading does not guarantee retroactive backfill. An owner can refresh an eligible order in its details using “补查状态”. Allow at least 60 seconds after a missing receipt and respect any longer [`Retry-After` interval](./payment.md#官方默认限流). Repeated clicks cannot bypass the cooldown or guarantee a net amount.

### Hosted and independent execution

Existing hosted sweeps may exchange part of the token proceeds for native currency to reimburse gas. The gas budget, swap quote, liquidity, permissions and amount all affect execution. For example, a 150 basis point (1.5%) limit is used to cap gas advances. Check the actual transaction for deductions. Small orders may need to wait or be swept manually. See the [current cost guide](https://collect.stapleport.com/developers/guides/sweep-costs/).

For Direct and Delegated, the shop creates and verifies orders. Both support [merchant-run sweeps](merchant-sweep.md#english) without a Stapleport backend. Quick stores on 0.6.0 support an embedded automatic sweep executor. For D1 or key isolation, use a standalone sweep executor. Both use the same sweep logic, a dedicated low-balance gas wallet and an RPC to call the on-chain Collect Hub. Set thresholds, delays, submission intervals and fee limits per network and token. Observe simulations before enabling automatic execution. Each batch holds up to 10 orders sharing a mode, network and token. The original treasury and Hub must match the current settings. Previously delivered orders can qualify. A Hub change pauses scheduling for the previous rule. Verify the new contract before saving the rule again. Sweep older orders on their original Hub manually. Closing the shop or changing modes leaves rules active.

The dashboard exports [SelfSweep](https://github.com/Stapleport/Stapleport_SelfSweep) parameters only for **BSC USDT orders on the shared Hub**. Use `CHAIN_IDS=56`, the original `TREASURY` and a comma-separated `CHANNEL_ORDERS` list of raw channel names. Deduplicate within a treasury and update the list for new orders. Configure thresholds and the executor separately. Check with `DRY_RUN=true` first. Exporting parameters never deploys or starts SelfSweep. This export is separate from the shop’s automatic sweep executor.

### Implementation

The injected EIP-1193 wallet targets the original Hub for the batch. The shared Hub is `0x16c171e909c29d86267150f004bdd26a6b0d2743`. The wallet calls `collectLean(treasury, token, paths, 0, 0, 0)`, selector `0xd8af2e8f`. Paths use `keccak256(UTF-8(channel))`. Amounts are compared in the original token's 6- or 18-decimal base units.

Preview and pre-sign checks verify code, version, decimals, `logicOf`, `collect_auth` and balances at a pinned height, then recheck its hash after simulation. The wallet node must support `eth_estimateGas` and `eth_call`. Even with zero advance, the current `collectLean` logic can request a V2 quote from the token to the router’s `WETH()`. A missing route or insufficient liquidity can prevent simulation. Check both on a merchant-managed Hub too. There is no automatic switch to a paid service.

Receipt checks verify the chain, signer, Hub, transaction input, native value, block and status. They match token `Transfer` logs from channels to Hub and Hub to treasury, plus the `LeanCollect` event. Wallet `latest` must be within 90 seconds. BSC wallet `finalized` must also be within 90 seconds, allowing up to 15 seconds of future skew. Other chains require finality within 30 minutes, no later than the latest block, and reject future timestamps. The shop independently [verifies payment](./payment.md#english).

### 离线验证 / Offline checks

在店铺根目录运行以下测试。仅用模拟钱包和本地数据。Run these tests from the shop root with mocked wallets and local fixtures.

```sh
node --test test/sweep.test.js test/sweep-markets.test.js test/receipt-retry.test.js
```
