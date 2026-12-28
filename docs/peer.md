# CloudShop 店间供货与 USDT 预存

使用 CloudShop 0.3.0 互供时，两家店各自管理 Worker、数据库和收款钱包。零售店默认收 BSC USDT，开通[多链收款](markets.md)后可接受买家在订单中选定的网络和代币。供货店始终从该零售店的 **USDT 采购余额**扣批发价。两店的零售收款选项可以不同。

**Store-to-store supply.** Each shop manages its own wallet and retail payment options. Dealer deposits accept **BSC USDT only**, from 1 to 1,000,000 USDT with up to six decimal places. Each peer order covers one unit at a wholesale price of 0.000001 to 1,000,000 USDT. The supplier debits that price from the dealer’s USDT balance. Retail payments never automatically fund or convert that balance. Imported goods are sold individually, outside the cart, with no volume pricing or membership discounts. The retailer covers any coupon discount.

如果下游店使用独角，改用[独角供货授权](upstream.md)。如果本店从独角采购，见[从独角进货](supply.md)。三个方向的授权和余额分别管理。

## 供货方

1. 为自有自动发卡商品填写「分销供货价」并上架，营业时可对外供货。店间单价为 0.000001 至 1,000,000 USDT，最多 6 位小数。人工交付和上游导入商品不开放批发。
2. 在分销商管理里为每一个合作店铺生成单独的 Key 和 Secret。通过双方认可的安全渠道转交，Secret 只展示一次。关闭分销商前先核对在途订单、预存和未结余额。
3. 将自己的 HTTPS 根地址交给对方。请先在真实域名做一次授权的目录连通性检查。Cloudflare 的普通 Route 在同一区域有[跨 Worker 调用限制](https://developers.cloudflare.com/workers/platform/limits/#worker-to-worker-subrequests)。优先使用不同店主的独立站点或[自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。源码版开启 [global_fetch_strictly_public](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#global-fetch-strictly-public)，控制台粘贴版可在兼容性设置中开启。同域名无法自供，不能用本机地址和跳转链接。
4. 供货方可以在分销商流水中按单号核对预存和扣款。供货方需自行管理预存退还规则、售后和网络成本。

每个规格按独立商品 ID 供货。授权分销商能看到商品名、批发价和实际可售数量，即使零售页只显示库存状态。目录不传规格组、规格名、零售阶梯价、图片或私有使用说明，建议在供货商品名中标清规格。

## 零售方

1. 在供应商页选择 CloudShop，填写受信站点根地址和分销凭证。连接时检查目录、授权和币种。只用为本店签发的独立凭证，不要输入任何管理钥匙。
2. 确认批发价、余额和可用数量，填写自己的 USDT 零售价。选中一批规格，展开「按成本批量加价」。例如批发价 2 USDT，加价率 25%，每份再加 2.75 USDT，可算出 5.25 USDT。核对新旧售价，确认导入后才会生效。可以先导入商品，余额不足时暂停接单。上游报价或币种改变时按新条件核对并重新导入，不会自动提高采购价。
3. 在供应商页申请预存单。**只用 BSC（链 ID 56）上的 USDT，单笔 1 至 1,000,000 USDT，最多 6 位小数。** 核对供货店、网络、金额、截止时间和专属地址，待转账时一次付清。保留原编号和金额，断线后复查原单，勿重复付款。供货店负责链上确认和记账。预存页可见时，每 15 秒按原编号查询进度。遇到网络错误会退避重试，连续失败三次、超过付款截止两分钟或进入复核时停止。恢复页面后可随时复查原单。自动查询不会申请新单或发起钱包转账。余额到账后可直接刷新已导入商品。
4. 已上架商品的库存轮查在有空闲时进行，每次查一个规格。正常每款至少间隔 15 分钟，上游异常逐步退避至 4 小时。新预存的首次确认会唤醒因余额不足而暂停的商品。下单前再次查询，并扣除本店已有订单占用的数量和预算。

每个导入商品单独下单，每单 1 份，不参与购物车、阶梯价或会员折扣。普通优惠券由零售店承担。新店折后最低应付为 0.1 USDT 标价，未升级的 v2 店铺仍为 1 USDT。零售底价不限制店间供货价，也不降低预存门槛。

零售店按原单核对网络、代币和收款地址。截止前准确到账且链上最终确认后，零售店才发起采购。供货店扣款并交付后，买家在零售原单取码。两店均可稍后归集。

## 一笔账的例子

| 动作 | 零售店 | 供货店 |
| --- | --- | --- |
| 预存 8 USDT 到账并最终确认 | 获得 8 USDT 采购额度 | 收款 8，给指定分销商记账 8，可延后归集 |
| 买家选已开通的 Base USDC，支付标价 5.25 USDT 的订单 | 在 Base 收到 5.25 USDC，最终确认后开始采购 | 还未扣减采购余额 |
| 上游按 2 USDT 交付一份 | 采购余额剩 6 USDT，向买家交付，按标价计算的差额为 3.25 USDT | 同一事务扣 2 USDT、分配一份库存、记录批发单 |
| 双方各自归集 | 在 Base 归集本店的 USDC | 在 BSC 归集预存单的 USDT |

预存按核收面额记账，供货店承担自己的归集费用。示例中的差额按标价计算，未扣链费、归集费或兑换价差。系统不自动换币、跨链、补款或拆分买家转账。若使用[独角上游](supply.md)，账户币种及充值方式按原站处理。

**Example.** The dealer starts with an 8 USDT deposit. The buyer pays 5.25 USDC on Base by the deadline. After checking the network, token, address, amount and on-chain finality, the retailer buys one item for 2 USDT. The dealer has 6 USDT left. Delivery can proceed before either shop sweeps. The retailer sweeps USDC on Base and the supplier sweeps USDT on BSC. The 3.25 USDT difference is a pricing estimate before fees and exchange differences.

## 店间接口

两个 Worker 之间用 `POST /api/peer`，请求体为 JSON，带 `X-Dealer-Key` 和 `Authorization: Bearer <Secret>`。只从服务端调用，不带查询参数、Origin 或 Sec-Fetch-Site。不要在店面脚本、URL 或日志中放入凭据。每个请求都带 `action` 及对应字段。

| `action` | 其余字段 | 结果 |
| --- | --- | --- |
| `catalogue` | `{page}`，从 1 开始 | `{currency,balance,items,page,hasMore}`，每页最多 20 款。 |
| `quote` | `{productId,skuId}` | `{productId,skuId,name,price,stock,currency,balance}`。两个 ID 相同，币种为 USDT。 |
| `topup`、`status` | `{reference,amount}` | 创建或复查预存单。保留原编号和金额，返回 `{id,state,reference,amount,currency,address,expiresAt,received,accepted,net}`。 |
| `purchase`、`lookup` | `{productId,skuId,orderId,cost,currency}` | 采购一件或只查原单。成功交付返回 `{remoteId,state,orderId,productId,skuId,cost,currency,code}`，`code` 仅用于原订单交付。 |

## 异常处理

- 查单、核账和归集不会另起采购。上游以分销商及下游订单号去重，重试只能取回既有结果。网络中断后先按原单复查。查不到可靠结果时进入复核，避免重复扣款。
- 支付完成后仍可能缺货或余额不足。不要在原采购状态未核清时再次下单。核实交付失败后可按后台提示使用管理钥匙人工补发，或与买家协商处理。退款不自动执行。
- [接口说明](api.md)列出目录、预存、库存刷新和分销商流水。自动轮查不会锁定上游库存，请为在途单保留余量。
