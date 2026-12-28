# 收款网络与币种 · Networks and tokens

[English](#english) · [验款与交付](payment.md) · [归集与核账](sweep.md) · [升级前检查](migration.md) · [API](api.md)

CloudShop 0.3.0 提供四条网络的七种付款选项。**只收 BSC USDT 可跳过本页的开通步骤。** 本店无需为每条链另建 Worker、数据库或机器人。

## 第一次增加收款选项

1. 备份店铺，确认仍有原管理钥匙和收款钱包的控制权。用合约钱包或交易所地址时，逐链核实相同地址、指定代币、最低充值额及合约转入是否受支持。小额归集也可能低于交易所入账要求。
2. 0.3.0 新店从 v3 起步。旧店 v2 保留原有的 1 USDT 底价，在「店铺设置 → 零售底价」单独确认启用 0.1 USDT 后才能继续。供货商预存款仍至少 1 USDT。
3. 仅委托收款需先为各链配置对应的可信 RPC。详见[收款说明](payment.md)。若钱包直连，提前准备每条链需要的原生币。若用官方托管，先在「试算自动归集门槛」检查预期客单价。
4. 到「店铺设置 → 收款网络与币种（可选）」保留 BSC USDT，添加需要的选项。逐项核对网络与代币合约，勾选确认并输入管理钥匙。首次增选并保存才升级到 v4。完成后在「开店自检」逐项检查，再核对店面。
5. 选项按网络与代币合约区分。商品标价 2.50 时，买家选择 Base USDC 就支付 2.50 USDC。切换只改变支付资产，不做汇率换算、跨链转账或补差。尽量只开通自己确实能接收和归集的资产。

| 网络 | 链 ID | 可选代币 | 代币精度 | 钱包直连归集用 |
| --- | ---: | --- | ---: | --- |
| BSC | 56 | USDT、USDC | 18 | BNB |
| Ethereum | 1 | USDT、USDC | 6 | ETH |
| Base | 8453 | USDC | 6 | ETH |
| Arbitrum One | 42161 | USDC、USD₮0 | 6 | ETH |

Arbitrum One 的 USD₮0 在接口中使用 USDT 符号。请按界面给出的合约核对，其他同名代币、桥接版本或错误网络可能无法自动入账。精确地址和确认条件见[验款与交付](payment.md)。

## 标价可以低于自动归集门槛

零售底价决定能否给商品定价。自动归集门槛影响款项何时从订单地址转入收款钱包。买家在有效期内按对应网络、代币和金额付足，最终确认并通过验款后就可履约。**未归集的金额仍在订单地址。** 开通低额收款前，先看单笔费用和自归集是否划算。

官方托管模式 v3、v4 的店主可试算未开启的选项。当前官方结果取自服务返回的自动归集条件，可能显示需手动、限额、暂不可用或尚未达标。下发规则试算只在服务另外提供有效预览时显示。试算参数不会保存、提交给付款人或变成扣费授权。商户填写的上限仅在本店计算。暂停、过期、数据不匹配时，等新报价后再试。钱包直连和委托收款的成本另算。

**限额授权的范围。** 新的 EIP-712 授权和配套执行器仅在 BSC USDT 与 Base USDC 的本地分叉测试，尚未上主网。开通付款选项或试算费用均不会签发授权。现有托管归集仍按原有条件执行。

**算例**　假设某笔 Base USDC 的成本为 0.005，缓冲 0.0001，加价 0.001，合计 0.0061。单笔费用上限 0.015，最低净收 0.081，规则最低金额 0.10。这些数字只用于演示。

- 占比上限 150 基点（1.5%）时，最低金额向上取到 0.406667。
- 若仅试算时改成 1500 基点（15%），最低金额变成 0.10，预计净收 0.0939。放宽上限不会改变官方收费，也不保证立即归集。
- 若单笔费用上限降到 0.006，这份报价超限。提高订单金额也无法解决单笔封顶，需等更低的报价。

预览用规则底价、费用加最低净收、费用除以占比这三项中的最大值，按 6 位小数向上取整。费用上限取双方较低值，最低净收取较高值。不同链的原生币价格、用量、附加费与兑换池不同。同一网络的两个代币也可能有不同结果。

## 已出账单与停用

- 买家在下单前选网络。已生成的账单锁定原收款方式、网络与代币。不要照搬上一单的地址，不要对同一账单换链或重复付款。误转、迟到、少付或多付请保留交易哈希并联系店主复核。
- 停用只影响新单。旧单继续按原快照验款和归集，保留必要 RPC、Cron、密钥与钱包。停用额外选项不会降级数据库。变更收款地址前先停用所有额外选项，换好后逐项重新确认。
- 归集后若暂时缺少回执，先查已归集金额和交易记录。按[补查说明](sweep.md)处理。不要重复发卡或重复归集。账表合计是按标价面值相加，核对钱包余额请按网络及币种分别筛选。

## English

CloudShop 0.3.0 offers seven payment options across four networks. New stores accept BSC USDT by default. You can keep that setting without enabling any other network.

1. Back up the store and verify control of the same receiving address on each network. Check token contracts, deposit minimums and support for contract transfers, especially with exchanges or smart wallets.
2. New stores start on v3. Existing v2 stores retain the 1 USDT retail floor until the owner explicitly enables 0.1 USDT in settings. Supplier top-ups still start at 1 USDT.
3. For delegated payments configure the appropriate RPC for each network first. Direct wallet sweeps require BNB on BSC or ETH on the other three networks. Hosted stores can check the collection estimate before enabling a market.
4. In store settings keep BSC USDT, add at least one option, acknowledge the wallet check and enter the admin key. The first save upgrades to v4. Run the store checks for each option. All options share one store, database and schedule.
5. BSC (56) offers USDT and USDC with 18 decimals. Ethereum (1) offers both with 6 decimals. Base (8453) offers USDC. Arbitrum One (42161) offers USDC and USD₮0, the latter tagged USDT in the API. Both rollups use 6 token decimals. The [payment guide](payment.md#english) lists exact contracts. No exchange rate or bridge is applied. A 2.50 listing costs 2.50 units of the selected token.

**Pricing and collection are separate.** A timely, exact payment on the selected market can be fulfilled after verification and finality. Funds may still be at the order address. A hosted estimate shows the official automatic collection check and, when supplied, a separate advisory cost breakdown. Changing local limits neither saves them nor authorizes a charge. Direct and delegated terms are separate.

The new EIP-712 fee authorization and its executor are limited to local forks of BSC USDT and Base USDC. They are unavailable on mainnet. Enabling a market or previewing a fee grants no such authorization. Existing hosted sweeps retain their original conditions.

For example, a hypothetical 0.0061 USDC fee with a 0.015 fee cap, 0.081 minimum net and 0.10 minimum gross gives a 0.406667 minimum at 150 basis points (1.5%). At 1,500 basis points (15%) the simulated minimum is 0.10 and the estimated net is 0.0939. A cap below 0.0061 blocks that quote at any order size. The preview rounds the largest of the gross floor, fee plus net floor and fee divided by the share limit up to six decimal places. Actual eligibility may change.

Choose before checkout. Never switch networks or pay twice on an existing invoice. Contact the store with the transaction hash if anything differs. Disabling an option leaves existing invoices on their original terms. Retain the wallet, RPCs and scheduled checks. Disable extra options before changing the treasury, then verify each again. Reconcile by network and token. A combined nominal total is not an exchange rate. See [sweeping](sweep.md#english), [upgrades](migration.md) and [API details](api.md#english).
