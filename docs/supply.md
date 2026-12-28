# 从 Dujiao-Next 上游进货

使用 CloudShop 0.3.0 作为下游零售店时，可向已授权的 Dujiao-Next 供应商进货。请分开核对两笔账。

- **买家向本店付款。** 商品按 USDT 标价。新店最低售价和优惠后应付均为 0.1 USDT，未升级的 v2 店铺仍为 1 USDT。默认只收 BSC USDT。店主主动开通[多链收款](markets.md)后，买家按订单选定的网络和代币支付相同面额。
- **本店向上游采购。** 扣款使用该站账户余额和报价币种，例如 CNY、USD 或 USDT。充值方式和最低金额由上游决定。CloudShop [店间预存](peer.md)的 1 USDT 门槛仅适用于 CloudShop 分销余额。买家付款不会自动兑换或充值上游账户。

**Buying from Dujiao-Next.** New shops price goods in USDT with a 0.1 USDT retail minimum. An unupgraded v2 shop keeps its 1 USDT minimum. Buyers pay the same numeric amount in the token selected for their order. The supplier debits its own account currency and sets its own funding rules. The 1 USDT minimum for CloudShop dealer deposits does not apply to that external account.

如果要把本店自有卡密卖给独角，见[作为独角上游](upstream.md)。本页说明从独角进货的 `dujiao` 接口。自有卡密和 CloudShop 同类店铺的 `peer` 供货有独立流程，见[商家接口](api.md#商家)和[店间供货](peer.md)。[旧独角数卡已停更](https://github.com/assimon/dujiaoka)。新接口依据 [Dujiao-Next 站点对接说明](https://dujiao-next.com/api/integration-guide)、[Open API](https://dujiao-next.com/api/integration-open-api) 和 [v1.6.2 源码](https://github.com/dujiao-next/dujiao-next/releases/tag/v1.6.2)。[上游适配器](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/upstream/adapter.go#L147-L179)只注册 Dujiao-Next 协议。其他供货系统需要提供兼容接口或另行适配。

## 商户接入

1. 先确认转售授权、真实供货和退款规则，选择允许一件自动交付的合法商品。向上游申请启用 API Key 与 API Secret。上游账户需有充足余额，充值和换汇由商户自行确认。
2. 在后台供应商页选择独角协议，输入上游根地址、Key 和 Secret。根地址形如 `https://supply.example.com`，使用默认 HTTPS 端口。不要追加 `/api/v1/upstream`、账号、路径、参数或片段。若站点要求跳转，使用最终的受信根地址。不要输入钱包私钥。
3. 拉取目录，核对币种、余额、商品和规格。仅导入已启用、正价、无需填写额外表单的自动交付 SKU，每单固定 1 份。只同步商品资料与库存数量，卡密留在供应商处。缺货时禁止新购。上游的无限库存标记只代表对方的库存声明。
4. 核对原币种采购成本，输入本店 USDT 零售价和售后说明，或批量定价后复核。同步发生改价或币种变化时重新确认。上游账户余额与商品价格没有自动换算。库存、价格与余额都是读取时的快照，上游采购接口不提供预占或最高扣款价。
5. 本店按原单网络、代币合约和地址核实截止前的准确到账金额，等到链上最终确认后才发起采购，最多提交一次。上游扣款成功仍需等待交付。本店用上游订单 ID 查询，不配置公开回调。收到并核对自动交付内容后，买家即可在原单取码，无需等归集。订单异常先查上游记录，避免再次扣款。

上游规格在本店各有独立商品 ID。规格组只影响店面选项，采购始终使用已确认的上游商品和 SKU。导入商品单独下单，每单 1 份，不进入购物车，不参与阶梯价或会员折扣，也不能改为本店人工交付。普通优惠券由本店承担，不改变上游采购成本。

**Fulfillment.** Each imported SKU is sold separately, one unit per order. There is no cart, volume pricing or member discount for these items. After verifying the exact on-time payment and its on-chain finality, CloudShop submits at most one purchase. It checks delivery on the original supplier order and releases the code before a sweep is required. A sweep or a status refresh never starts another purchase.

## 批量定价

在供应商目录选择规格，展开「按成本批量加价」。直接用 USDT 结算时不需要汇率。其他币种手填 1 USDT 对应的上游币种数量，最多 12 位小数。这只用于当前网页试算。不会询价换汇、修改上游账户或从钱包扣款。

1. 本店售价等于上游成本除以换算比例，再乘以（1 ＋ 成本加价率），最后加每份固定加价。加价率最多两位小数，固定加价最多六位小数，至少填一项，另一项留空按零算。加价率按采购成本计算，实际利润还要扣除优惠、归集等费用。
2. 例如测试商品成本为 3.25 CNY，假设本次试算比例为 6.5 CNY / USDT，填加价率 50%、固定加价 4.50 USDT，结果为 5.25 USDT。若买家选择 Base USDC 且未用券，本店核收 5.25 USDC，上游扣 3.25 CNY。示例比例仅用于定价。外币成本单列，未折算进[已交付毛利](retail.md#本店成本与毛利)。
3. 点击「按成本填入售价」。只在最后向上取至 6 位小数，低于本店零售底价的按底价填入。有规格超过 1,000,000 USDT 或输入无效时整批保持原样。核对所选规格的售价，手动调整个别规格，再确认导入。已导入商品也会更新售价，保留原上下架状态。后续同步库存不会自动套用加价规则。

**Pricing example.** With an assumed rate of 6.5 CNY per USDT, 3.25 CNY costs 0.50 USDT. A 50% markup plus 4.50 USDT gives a retail price of 5.25 USDT. If the buyer pays 5.25 USDC on Base, the supplier still charges 3.25 CNY. The rate is for pricing only. The reports list foreign costs separately and exclude those orders from gross profit.

## 接口与核验

入口为 [src/supply/index.js](../src/supply/index.js)。`supplierOrigin(input)` 返回规范化的 HTTPS origin。其余函数均为异步调用，首参为服务端的 `{origin,key,secret}`，末参可注入 `{fetch,timeoutMs}`。商品、SKU、本地和上游订单 ID 对调用者均为字符串。

| 调用 | 上游路径，统一前缀 `/api/v1/upstream` | 输出和处理 |
| --- | --- | --- |
| `catalogue(supplier,{page})` | `POST /ping` 和 `GET /products?page=1&page_size=20` | `{currency,balance,items,page,hasMore}`。按上游商品翻页，每页展开至多 500 个 SKU。即使某页没有符合条件的 SKU，也按 `hasMore` 翻页 |
| `quote(supplier,{productId,skuId})` | `POST /ping` 和 `GET /products/:id` | 返回 `{productId,skuId,name,price,stock,currency,balance}`。库存 `null` 代表上游的 `-1`，`0` 为售罄。余额未知为 `null`，禁止采购 |
| `purchase(supplier,{productId,skuId,orderId,cost,currency})` | 重新报价，再发至多一次 `POST /orders` | 传数值 `sku_id`、`quantity=1`，`downstream_order_no` 与 `trace_id` 均为本地唯一单号，最长 64 字符。结果 `{remoteId,state,reason?}`，状态为 `waiting` 或 `review` |
| `lookup(supplier,{remoteId,productId,skuId,orderId,cost,currency})` | `GET /orders/:id` | 只读查单。增加 `delivered` 状态和 `code` 字段。交易异常或无法核实转 `review`。瞬时网络错误保持 `waiting` |

币种取自[账户查询](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/modules/upstreamapi/transport/http/upstream_ping.go)，成本取自[商品规格](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/modules/upstreamapi/transport/http/upstream_catalog.go#L272-L325)的 `skus[].price_amount`。只接收十进制金额字符串，最多 30 位整数、18 位小数，用整数定点比较。供应商可在查价与下单之间改价。若 POST 返回金额或币种不符，可能已经发生扣款，保存上游 ID 并转人工核实。

查单校验上游 ID、金额、币种和退款状态。若上游返回 `items`，必须只有一项，商品、规格、数量及所报单价与总价均须符合快照。上游[查单实现](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/modules/upstreamapi/transport/http/upstream_order.go#L207-L296)可能省略订单项，也不保证回传下游单号，故须将上游 ID 与原供应商账号、本地订单和采购快照绑定。不要让买家直接指定上游 ID 或切换账号查旧单。

`paid` 和 `fulfilling` 继续等待。`delivered`、`completed` 或 `fulfilled` 还须有 `fulfillment.type=auto`、`fulfillment.status=delivered` 和非空的单行 `payload`，最长 500 个 UTF-16 单元。手工交付、多个码分行、部分交付、退款、取消、未知状态或字段冲突均转复核。只把交付文本写入受保护的订单，浏览器按纯文本展示，严禁输出到工单、日志、统计、公开商品或错误详情。

## 超时和重复请求

- 调用方必须在发送采购前持久化唯一订单并原子取得发送权，多个 Worker、后台刷新和买家刷新共用同一记录。已提交或无法判断是否已发送时禁止再次自动调用 `purchase`。上游会复用同一凭证和下游单号对应的未取消订单，但[已取消订单允许原单号重下](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/modules/upstreamapi/transport/http/upstream_order.go#L52-L85)。
- 只读目录、报价失败抛出 `SupplyError`。仅在 `retryable=true` 时退避重试读取。已知远端订单的瞬时查单失败保留 ID，继续低频查询原单。本模块不循环重试。每次上游请求默认限时 8 秒，含读取响应体。余额、目录、详情、下单、查单分别限制为 32、1024、256、64、96 KiB。
- 下单失败一律转复核。`payment_failed` 可能随 HTTP 200 和 `ok:false` 返回。`purchase_uncertain` 可能是连接中断、上游仍在处理、无有效单号或无可信响应。用原凭证对应的账户、原单号和金额核对扣款与履约，禁止更换单号盲重发、直接从本地库存补码或自动退款。订单状态未知时先与上游核查。确认采购未交付且原零售订单已核收、仍允许补发时，店主可在原单用管理钥匙补发一条卡密。请让买家使用原凭证[恢复订单](api.md#取货和恢复)，下单满 7 天后不能通过原单补发或取码。
- 使用[官方签名规则](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/upstream/signer.go)，按方法、去查询参数的路径、Unix 秒时间和原始请求体摘要计算 HMAC-SHA256。时钟偏差上限 60 秒。MD5 仅作旧协议要求的正文摘要，使用 [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) 或本地 Node 内置模块。密钥留在服务端，错误只返回固定枚举，绝不透传任意上游错误文本。
- 拒绝 IP 字面量、内网保留名称和重定向。生产环境须使用 [Workers 全局 fetch 的公网地址限制](https://developers.cloudflare.com/workers/runtime-apis/fetch/#outbound-fetch-ip-protections)。单靠域名语法无法保证 DNS 指向公网。本地测试只能用拦截请求的离线替身，不要把本地 Node 或自定义网络绑定当成等效隔离。

## 离线验收

在 CloudShop 根目录执行 `node --test test/supply.test.js test/multichain-supplier.test.js`。测试使用[本地供应商替身](../test/supply-fixture.js)和[模拟 Collect 与 RPC](../test/multichain-fixture.js)，核对签名、账户余额、SKU 库存、重复请求与单笔履约。多链用例覆盖 7 个网络与代币组合、3 种收款方案及两类供应商。可导入 `createSupplyFixture`，将 `fx.fetch` 传给客户端或 Miniflare 的 `outboundService`。每次创建新实例获得独立数据。

此前的协议验收还使用了本地 Node、Miniflare，以及另一个隔离环境中的 Dujiao-Next Go、Redis、独立测试库和浏览器。上游按 3.25 CNY 记一笔模拟采购，测试余额由 30.00 变为 26.75，三份测试库存剩两份。下游的 5.25 测试 USDT 在归集前已完成交付。未连接真实供应商、使用商户凭据或发生实际扣款。真实接入仍需核对目标站点版本、凭证权限、限频、原币种余额、扣款记录、返回字段、交付可用性和售后约定。
