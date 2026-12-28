# 收款网络与币种 · Networks and tokens

[English](#english) · [验款与交付](payment.md) · [归集与核账](sweep.md) · [升级前检查](migration.md) · [API](api.md)

CloudShop 0.5.0 提供四条网络的七种付款选项。**只收 BSC USDT 可跳过本页的开通步骤。** 本店无需为每条链另建 Worker、数据库或机器人。

**收款方案和付款资产分开选。** 新店先选[钱包直连、自托管或第三方委托、官方托管](payment.md#选择收款方式)之一。没有预选方案。增加网络或代币不会开通自动归集，也不会授予扣费权限。

## 第一次增加收款选项

1. 备份店铺，确认仍有原管理钥匙和收款钱包的控制权。用合约钱包或交易所地址时，逐链核实相同地址、指定代币、最低充值额及合约转入是否受支持。小额归集也可能低于交易所入账要求。
2. 新店从 v3 起步。旧店 v2 保留原有的 1 USDT 底价，在「店铺设置 → 零售底价」单独确认启用 0.1 USDT 后才能继续。供货商预存款仍至少 1 USDT。
3. 仅委托收款需先为各链配置[独立的只读 RPC](payment.md#选择收款方式)。直连和委托都要为自行归集准备原生币。若用官方托管，先在「试算自动归集门槛」检查预期客单价。
4. 到「店铺设置 → 收款网络与币种（可选）」保留 BSC USDT，添加需要的选项。逐项核对网络与代币合约，勾选确认并输入管理钥匙。首次增选并保存才升级到 v4。完成后在「开店自检」逐项检查，再核对店面。
5. 选项按网络与代币合约区分。商品标价 2.50 时，买家选择 Base USDC 就支付 2.50 USDC。切换只改变支付资产，不做汇率换算、跨链转账或补差。尽量只开通自己确实能接收和归集的资产。

| 网络 | 链 ID | 可选代币 | 代币精度 | 自行归集的网络费 |
| --- | ---: | --- | ---: | --- |
| BSC | 56 | USDT、USDC | 18 | BNB |
| Ethereum | 1 | USDT、USDC | 6 | ETH |
| Base | 8453 | USDC | 6 | ETH |
| Arbitrum One | 42161 | USDC、USD₮0 | 6 | ETH |

Arbitrum One 的 USD₮0 在接口中使用 USDT 符号。请按界面给出的合约核对，其他同名代币、桥接版本或错误网络可能无法自动入账。精确地址和确认条件见[验款与交付](payment.md)。

## 标价可以低于自动归集门槛

零售底价决定能否给商品定价。自动归集门槛影响款项何时从订单地址转入收款钱包。买家在有效期内按对应网络、代币和金额付足，最终确认并通过验款后就可履约。**未归集的金额仍在订单地址。** 开通低额收款前，先看单笔费用和自归集是否划算。

**直连与委托。** 默认手动归集。开店后可在自己的 Cloudflare 账号选配[自动归集执行器](merchant-sweep.md)，使用本店专用的低余额 Gas 钱包，无需 Stapleport 后端。快捷版支持内置，D1 版或需隔离密钥时独立部署。每种网络与代币组合单独设定起归金额、等待时间和费用上限。先观察模拟，再启用自动执行。即使同链，USDT 和 USDC 的规则也各自独立。未达门槛、费用过高时继续等待。

官方托管模式 v3、v4 的店主可试算未开启的选项。当前官方结果取自服务返回的自动归集条件，可能显示需手动、限额、暂不可用或尚未达标。下发规则试算只在服务另外提供有效预览时显示。试算参数不会保存、提交给付款人或变成扣费授权。商户填写的上限仅在本店计算。暂停、过期、数据不匹配时，等新报价后再试。钱包直连和委托收款的成本另算。

在 Arbitrum One 试算时，展开「费用明细与试算条件」可查看 L2 执行费和 L1 数据费。两项按网络费占比分摊，合计为链上成本。**L1 数据费已经计入，不要再加一次。** 低于代币最小显示单位的部分显示为小于 0.000001。预览缺少数据费来源或数量对不上时，店铺会提示暂时无法核对。最终扣费请核对订单的归集回执。

**算例**　假设某笔 Base USDC 的成本为 0.005，缓冲 0.0001，加价 0.001，合计 0.0061。单笔费用上限 0.015，最低净收 0.081，规则最低金额 0.10。这些数字只用于演示。

- 占比上限 150 基点（1.5%）时，最低金额向上取到 0.406667。
- 若仅试算时改成 1500 基点（15%），最低金额变成 0.10，预计净收 0.0939。放宽上限不会改变官方收费，也不保证立即归集。
- 若单笔费用上限降到 0.006，这份报价超限。提高订单金额也无法解决单笔封顶，需等更低的报价。

预览用规则底价、费用加最低净收、费用除以占比这三项中的最大值，按 6 位小数向上取整。费用上限取双方较低值，最低净收取较高值。不同链的原生币价格、用量、附加费与兑换池不同。同一网络的两个代币也可能有不同结果。

## 官方托管的限额授权

**仅适用于官方托管订单，生产限额代扣尚未启用。** CloudShop 提供费用试算和限额授权界面。授权登记与配套执行器仅在隔离环境和本地分叉验证。直连与委托不使用这些授权。

进入「设置 → 收款钱包」先试算自动归集门槛，再进入「限额归集授权」(`/admin#settings/policy`)。0.10 U 小单示例会填入单笔费用上限 0.015、费用占比上限 15% 和最低净收 0.085。可按百分比或基点填写。另选笔数、累计预算、Gas 垫付上限和截止时间。可按「单笔上限 × 笔数」填预算。延后归集默认关闭，填入示例不会勾选、签名或登记。

点「查询折算」用当前市场的 0.10 示例报价估算 Gas 垫付上限约合多少收款代币。有效期内修改上限时在本地重算。报价到期、版本不符或切换市场后需重新查询。折算仅供参考，实际签名仍按 ETH 或 BNB 的最小单位限制垫付。

这是一项可选功能，适用于 v3、v4 已启用的零售市场。四条链上的七种付款选项按各自的网络、代币和收款钱包分别管理。需等对应市场的合约、规则和服务开放才可使用。新店、未授权市场、原先已开的账单和供货商预存款继续沿用原条件。

1. 先在管理页读取规则，核对网络、收款钱包、代币、执行器、路由与合约地址。确认每单费用、最低净收、累计扣费上限、最高费用占比、原生币垫付上限、可用订单数、到期时间和是否接受延后归集。若最低净收达到商品标价，该单没有可用的扣费空间。
2. 使用管理钥匙准备授权，在同一管理会话内用收款钱包核对并签署 EIP-712 消息。签名请求五分钟内有效。登记成功后，新账单才按授权开单。暂停、限额超出、规则改变或授权失效时，店铺不会自动改用普通收费。暂时读不到规则时仍可在本地查看和停用。
3. **先发卡，再放行归集。** 店铺独立核对原链付款和最终确认。采购结果不明或卡密尚未保存时，款项留在订单地址。确认发卡后，店铺才通知服务可以归集。短暂故障由定时任务补查。允许延后归集时，服务可等待费用符合约定后再执行。以原链最终回执核对净收，放行本身不代表已到账。
4. 停用时须明确确认后续新单恢复普通托管条件，已开账单仍按原授权处理。停用不会撤销链上授权。改签其他条件前，须先在原链撤销并确认授权序号已更新。换钱包后另行授权。切回原收款方式、钱包和市场时，店铺保留对应的授权状态。

已收款却未交付的订单可在管理详情查看原钱包、订单地址、通道和路径。先核实供应商是否已扣款并发卡，再决定是否补发。超过七天无法在店内补发时，按原链记录联系买家人工核对退款。请勿重复采购或归集。

- 成功开出账单就占用一个名额并预留扣费额度。未付款、过期或自行归集不会自动返还名额和预留额度。链上可用量可能高于实际还能开单的数量。
- 登记中断时，新单暂缓。刷新规则并核对已登记的摘要与授权序号。与本店提交记录相符时，可用管理钥匙确认恢复，无需重新签名。也可明确接受普通收费。不要把签名复制到客服或工单中。
- 迟付、少付、多付和过期的授权账单也提供只读核账路径。若原归集交易已被替代，系统停止重排，店主应先核对原链资金。只有归集回执与实际扣费、净收一致时，管理详情才展示实扣金额。

## 已出账单与停用

- 买家在下单前选网络。已生成的账单锁定原收款方式、网络与代币。不要照搬上一单的地址，不要对同一账单换链或重复付款。误转、迟到、少付或多付请保留交易哈希并联系店主复核。
- 停用付款选项只影响新单。要暂停商家自动归集，请另行暂停对应规则并核清在途交易。旧单继续按原快照验款和归集，保留必要 RPC、Alarm 或 Cron、密钥与钱包。停用额外选项不会降级数据库。[变更收款地址](payment.md#开通和变更)前先停用所有额外选项，换好后逐项重新确认。
- 归集后若暂时缺少回执，先查已归集金额和交易记录。按[补查说明](sweep.md)处理。不要重复发卡或重复归集。账表合计是按标价面值相加，核对钱包余额请按网络及币种分别筛选。

## English

CloudShop 0.5.0 offers seven payment options across four networks. New stores accept BSC USDT by default. You can keep that setting without enabling any other network. Each new store must first choose [Direct, Delegated or Hosted](payment.md#modes-rpcs-and-checks). No mode is preselected. Adding a token or network grants no debit authority and does not start merchant-run sweeps.

1. Back up the store and verify control of the same receiving address on each network. Check token contracts, deposit minimums and support for contract transfers, especially with exchanges or smart wallets.
2. New stores start on v3. Existing v2 stores retain the 1 USDT retail floor until the owner explicitly enables 0.1 USDT in settings. Supplier top-ups still start at 1 USDT.
3. For delegated payments configure the independent read RPC for each network first. Merchant-paid sweeps for Direct and Delegated require BNB on BSC or ETH on the other three networks. Hosted stores can check the collection estimate before enabling a market.
4. In store settings keep BSC USDT, add at least one option, acknowledge the wallet check and enter the admin key. The first save upgrades to v4. Run the store checks for each option. All options share one store, database and schedule.
5. BSC (56) offers USDT and USDC with 18 decimals. Ethereum (1) offers both with 6 decimals. Base (8453) offers USDC. Arbitrum One (42161) offers USDC and USD₮0, the latter tagged USDT in the API. Both rollups use 6 token decimals. The [payment guide](payment.md#english) lists exact contracts. No exchange rate or bridge is applied. A 2.50 listing costs 2.50 units of the selected token.

**Pricing and collection are separate.** A timely, exact payment on the selected market can be fulfilled after verification and finality. Funds may still be at the order address. A hosted estimate shows the official automatic collection check and, when supplied, a separate advisory cost breakdown. Changing local limits neither saves them nor authorizes a charge.

**Direct and Delegated.** Sweep manually by default. After opening, you can add an [automatic sweep executor](merchant-sweep.md#english) with a dedicated low-balance gas wallet in your Cloudflare account. Quick stores support embedded execution. For D1 or key isolation, use standalone deployment. These modes can operate without a Stapleport backend. Set thresholds, delays and fee limits separately for each network and token. USDT and USDC on the same network use independent rules. Observe simulations before enabling automatic execution. Payments wait when a batch falls below the threshold or fees exceed the limits.

On Arbitrum One the estimate splits the network cost into L2 execution and L1 data in proportion to their underlying fees. Both are already included. A share that rounds to zero is shown as less than 0.000001. Missing or inconsistent L1 details make the advisory estimate unavailable. Check the receipt for the final charge.

For example, a hypothetical 0.0061 USDC fee with a 0.015 fee cap, 0.081 minimum net and 0.10 minimum gross gives a 0.406667 minimum at 150 basis points (1.5%). At 1,500 basis points (15%) the simulated minimum is 0.10 and the estimated net is 0.0939. A cap below 0.0061 blocks that quote at any order size. The preview rounds the largest of the gross floor, fee plus net floor and fee divided by the share limit up to six decimal places. Actual eligibility may change.

### Optional hosted fee authorization

**Hosted orders only. Production capped debits remain disabled.** CloudShop includes fee estimates and the authorization form. Registration and execution have only been tested in isolated environments and on local forks. Direct and Delegated use separate merchant controls.

In the receiving wallet settings, check the collection estimate first. Open `/admin#settings/policy` for a specific market. The 0.10 example fills a 0.015 per-order cap, a 15% share and a 0.085 minimum net. Enter the share as a percentage or in basis points. Set the order count, total budget, native gas cap and expiry separately. The budget shortcut multiplies the per-order cap by the count. Deferral starts unchecked. Applying the example never signs or registers a grant.

Request a conversion to see the approximate token value of the gas cap using a 0.10 reference quote. Changes to the cap recalculate locally while the quote is valid. Refresh after expiry or a market or rule change. The signed gas cap stays in native units.

Hosted v3 and v4 stores can manage each enabled retail market and receiving wallet separately. Availability depends on the contracts, rules and service for that market. New stores, markets without a grant, existing invoices and supplier deposits keep their original terms.

1. Review the network, receiving wallet, token, executor, router and contract. Check the per-order and total fees, minimum net, percentage limit, native gas advance, order count, expiry and permission to defer collection. A minimum net equal to the listing price leaves no room for fees.
2. Use the admin key to prepare a request. Check and sign the EIP-712 message with the receiving wallet in the same admin session within five minutes. Only successful registration activates the terms for new orders. Pauses, exhausted limits, changed rules or an expired grant never trigger an automatic switch to standard pricing. Local status and disabling remain available during an outage.
3. **Delivery comes first.** The store independently checks payment on the original chain and waits for finality. An uncertain purchase or missing code holds collection. Once delivery is saved, the store releases the order for collection and retries temporary failures through scheduled checks. If you permit deferral, collection can wait until fees fit your limits. Use the final on-chain receipt to confirm net proceeds.
4. Disabling requires explicit acceptance of standard hosted terms for new orders. Existing invoices retain their original terms. An on-chain grant remains valid until revoked or expired. To sign different terms, revoke the original grant on its chain and verify the updated nonce. A new receiving wallet needs a separate authorization. Returning to the previous mode, wallet and market restores their saved status.

For a paid order awaiting delivery, open the admin order details to check the original wallet, order address, channel and path. Verify the supplier's charge and delivery before issuing any replacement. After seven days the in-store delivery window closes. Use the original chain records to agree on a refund with the buyer. Avoid duplicate purchases or collections.

- Issuing an invoice uses a slot and reserves a fee allowance. An unpaid, expired or manually collected invoice does not automatically restore either. The on-chain balance may overstate the remaining capacity for new orders.
- An interrupted registration puts new orders on hold. Refresh the rules and check the registered digest and nonce. When they match the local submission, confirm recovery with the admin key without signing again. Alternatively, explicitly accept standard pricing. Keep signatures out of support messages.
- Late, partial, excess and expired payments retain a read-only path for reconciliation. A superseded collection transaction ends automatic retries. Check the original chain before taking action. The actual charge appears only when the receipt agrees with both the fee and the net amount.

Choose before checkout. Never switch networks or pay twice on an existing invoice. Contact the store with the transaction hash if anything differs. Disabling an option leaves existing invoices on their original terms. Retain the wallet, RPCs and scheduled checks. Pause each merchant sweep rule separately and reconcile any transactions in flight. Disable extra options before [changing the treasury](payment.md#set-up-a-shop), then verify each again. Reconcile by network and token. A combined nominal total is not an exchange rate. See [sweeping](sweep.md#english), [upgrades](migration.md) and [API details](api.md#english).
