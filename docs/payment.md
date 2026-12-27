# 用一个钱包地址收 BSC USDT

在店铺后台填入你能控制的 BNB Smart Chain 钱包公开地址，核对完整地址后保存。默认使用官方托管。收款无需钱包私钥、助记词、Collect 服务令牌或回调密钥。请另行保管店铺管理和库存加密使用的密钥。地址格式校验无法证明钱包所有权，也无法确认交易所能否接收合约转账。

**买家在有效期内付足，链上最终确认后即可交付。归集可以稍后进行。** 例如，一笔 1 USDT 订单暂时不够支付自动归集成本，商品仍可交付。商家可以等多笔订单付清后再合并归集。资金归集前留在该订单的专属地址，商家钱包余额要等归集后才会增加。

## 选择收款方式

| 店铺设置 | 建单和验款 | 归集 |
| --- | --- | --- |
| 官方托管 `hosted`（默认） | 在 Stapleport 登记订单、查询订单，店铺另用 BSC 节点复核到账。 | 满足条件时官方执行器代归集，也可以手动归集。 |
| 钱包直连 `direct` | 店铺保存订单，只用内置 BSC 节点计算专属地址和验款。无需登记 SP 订单。 | 手动归集，也可另行运行 SelfSweep。 |
| 自托管或第三方委托 `delegated` | 店铺保存订单，使用商家指定的只读 HTTPS 网关验款，无需登记 SP 订单。 | 只读网关不签名。可手动归集、自行运行执行器或另行委托。 |

委托模式需要在 Worker 的密钥中设置 `SHOP_RPC_URL`。填写完整地址。路径以 `/api/rpc` 结尾时，使用 [ethers-rpc-proxy](https://github.com/Stapleport/ethers-rpc-proxy) 协议。其他路径按支持批量查询的标准 JSON-RPC 地址处理。仅接受正常的 HTTPS 公网域名与默认端口，不能带用户名、密码、查询参数或片段。店铺会拒绝 IP 字面量、常见私网主机名和重定向。地址格式校验无法确认 DNS 解析或节点诚实性。请选择你信任且确认指向公网的服务，确保它提供 BSC 主网的最终区块和合约历史读数。

切换模式或收款钱包只影响新单。请保留老订单使用的网关和归集资料直到完成核账。任何模式都不会在上游故障时自动切换订单服务、网络或收款地址。

## 开店自检

先保存设置，再在「店铺设置」点击「检查运行状态」。只读取已配置的节点和服务。通过与验款相同的链上查询复核 BSC、最终确认区块、Hub 和 USDT，使用一次性随机通道验证地址与累计到账计算。这个通道不对外作为付款地址，也不会登记订单。官方方案额外读取 `GET /api/health`，检查订单服务是否正常并启用 56 链。直连和委托不调用该接口。检查结果不包含 RPC URL、密钥或上游错误正文。该功能只确认检查时的链路可用，无法证明实际转账、历史读数或归集一定成功。

## 付款与交付

- 买家使用 BNB Smart Chain 主网（链 ID 56）的 USDT，合约为 `0x55d398326f99059ff775485246999027b3197955`，精度为 18 位。标价从 1 USDT 起，最多 6 位小数。买家另备 BNB 支付转账费。其他网络、同名代币和原生币均无法触发交付。
- 每单生成独立随机通道，长期保留原地址对应关系。重试和核账沿用原单，归集后也不把地址分给下一位买家。有效期最长 30 分钟。请在截止前留足确认时间，按标价一次付足。
- 核对同一通道的累计到账，即专属地址余额加历史已归集金额。新单两项都必须为零。分次转账和分次归集后仍可连续核算。截图、买家输入的交易哈希和前端跳转都不能触发发货。
- 首次查单已到期时，店铺会等最终区块越过截止时间。只要最新累计到账达到标价，就回查截止前最后一个区块。**截止前恰好付足即可交付**，迟归集或截止后追加一笔款项都不影响原单交付。多出的款项单独核账。期内超付、期后才补足或明确缺失历史证据时，转人工复核。限流和临时故障会保留原单等待重试。
- 例如一笔 5 USDT 的订单，截止时已付清，过期后又收到 1 USDT，首次查询时店铺会按 5 USDT 交付一次，完整记录累计到账 6 USDT 和追加款 1 USDT。如果截止时只收到 4 USDT，同样在过期后累积到 6 USDT，这笔订单需要人工核对。
- 已验款的订单保留首次付款证据。后续归集、地址余额清零和追加转账均不触发第二次交付。已过期且释放库存的订单不能重新自动交付。发现少付、超付、迟付或付款状态异常时，请联系商家核对原单，避免重复付款。

## 归集与成本

在后台 `/admin#sweep` 的「资金归集」里，可以选择同一钱包的最多 10 笔订单，核对链、合约、目标钱包和通道后，在钱包中签一次交易。后台手动归集调用 `collectLean(treasury, USDT, paths, 0, 0, 0)`，由发起人用 BNB 支付网络费，无需卖出 USDT 偿还 Gas 垫款。最终净款以钱包实际入账为准。设置归集权限时，需由有权限的账户签名。商家也可导出 SelfSweep 配置并单独运行执行器。切勿把钱包私钥交给店铺。

托管自动执行使用 `collectLean` 时，合约可将部分 USDT 换成 BNB 偿还执行器垫付的 Gas。垫付额度受 Gas 预算与本批预计金额的 150 个基点对应的换币报价共同限制。1.5% 是计算上限的参数，实际消耗取决于链上条件。小额订单可能需要等待合并或手动归集。网络、流动性、归集权限和执行器成本都会影响归集时间。使用 Workers 免费额度仍有链上成本。

`received` 是累计到账总额，`swept` 是累计归集总额，均按扣费前计算。只有托管单的单通道、单次归集回执逐项匹配时才返回 `net`，此时 `received - net` 为本次归集消耗的 USDT。合并或分次归集请核对整批交易和钱包净额，避免把批次净额重复记入多张订单。

每单只指定一个收款钱包。上游供货商货款需要另行结算，店铺应分开记录应付货款、实际划款和商家净入账。

## 开发接入

[支付入口](../src/payment/index.js) 提供 `payoutAddress(value)` 和 `validateRpcUrl(value)` 进行配置预检。校验失败时抛出错误。委托模式由服务端把 `SHOP_RPC_URL` 传给第二个参数的 `options.rpcUrl`。其余模式忽略这个参数。所有参数从服务端配置或持久化订单读取，买家不能指定验款来源、时间、通道、模式或验款标记。

1. 用安全随机源生成 16 字节，转成不带前缀的 32 位小写十六进制通道。首次请求前保存订单号、`mode`、通道、钱包、金额、创建时间。给通道、收款单号和专属地址设唯一约束。
2. `issuePayment({ treasury, channel, amount, createdAt, mode }, options)` 返回 `{ collectId, address, expiresAt }`。金额输入形如 `"5.25"`。时间均为 Unix 毫秒。托管使用官方订单编号和截止时间。直连与委托的本地编号为 `local_` 加通道，截止时间为创建后 30 分钟。
3. `checkPayment({ treasury, channel, amount, createdAt, mode, collectId, address, expiresAt }, options)` 返回状态 `state`、最新累计到账 `received`、最新累计归集 `swept`，以及按需返回的 `reason`、`deadlineReceived`、`tx`、`net`。输出金额均为 18 位精度的最小单位整数字符串。首次可交付的结果还带最终付款证明 `block`、`blockHash`、`time`。核对 `time + 999 >= createdAt` 且 `time < expiresAt`。历史付款证明和最新累计读数可能来自不同区块。
4. 首次可交付且包含期后追加款时，`reason` 为 `additional_payment`，`deadlineReceived` 为截止前最后一个区块的累计到账。首次交付时核对 `deadlineReceived ?? received` 与订单标价的最小单位整数完全相等。另存最新的 `received` 和 `swept`，按 `BigInt(received) - BigInt(deadlineReceived)` 核算后续追加额。有追加款时，不把整笔归集的净额归到原订单。
5. 仅在首次验款已落库后，由服务端传入 `verified: true` 追踪归集。此时返回的区块是当前最终区块，保留原付款证明。已足额托管单归集完成后可附带一次订单查询及回执复核，查询失败时仍保留累计归集状态。追加到账会标注 `additional_payment`，须单独核对。

| 状态 | 店铺动作 |
| --- | --- |
| `pending` | 尚未发现到账。允许在有效期内继续查询原单。 |
| `partial` | 确认少付，保留库存并核对原单。 |
| `confirming` | 等待最终确认，保留库存。 |
| `funded` | 已足额验款，归集尚未完成。保存付款证明，幂等交付一次。 |
| `collected` | 原单金额已归集。首次验款时同样可以幂等交付，后续仅更新归集账目。 |
| `expired` | 已截止且最终确认区块仍未见款项。店铺须核对没有先前付款记录，才可释放预留。 |
| `review` | 保留记录，转人工。无法核实订单或区块时可能没有区块字段。 |

上游出错时保留订单和历史收款记录，避免将异常当作未付款。单次 HTTP 超时为 8 秒。查询当前或历史区块时，节点返回 HTTP 429 会抛出 `chain_rate_limited`。托管订单 API 限流则抛出 `collect_rate_limited`。两者都会尽量保留 `retryAfter` 秒数。链上查询超时、临时 RPC 错误或复读区块时哈希发生变化会抛出 `chain_unavailable`。店铺保留库存，按原订单重试，最长一天仍无法核实时转人工。

建议每个活跃订单间隔 15–30 秒轮询并控制总量。匿名托管标价订单的默认限额为每来源 IP 每小时建单 60 次、非缓存查询 3600 次，共享出口可能共享限额。以实际响应为准。

## 核验证据与请求预算

[传输层](../src/payment/transport.js) 仅发送验款所需字段，无授权头和浏览器 Cookie。订单编号及收银台链接属于查单凭据，网关地址可能包含服务商分配的路径。请勿公开或写入日志。

| 用途 | 端点与格式 |
| --- | --- |
| [官方托管订单 API](https://collect.stapleport.com/developers/managed-api/) | `POST https://api.stapleport.com/v1/orders`，传 `chain_id: 56`、`kind: "order"`、`treasury`、`token`、`channel`、`expect_amount`。查单用 `GET https://api.stapleport.com/v1/orders/{id}?chain_id=56&fresh=1`。逐项核对订单、资产、金额、国库、专属地址、通道、创建及截止时间。 |
| 官方托管与钱包直连的链上读取 | `POST https://bsc-dataseed.bnbchain.org/`。标准 JSON-RPC 批量请求，按响应 ID 对应原调用。 |
| 委托网关 | 向指定 HTTPS 地址 POST。标准批量 RPC 或单条 `{ chainId: 56, request: { jsonrpc: "2.0", id: 0, method, params } }`，后者要求返回 `{ success: true, result }`。 |

[链上核验](../src/payment/evm.js) 固定 BSC Collect Hub 为 `0x16C171e909C29d86267150f004bdD26a6b0d2743`。用 `@noble/hashes` 做 EIP-55 校验并对通道原文的 UTF-8 字节计算 Keccak-256。不要把通道文本先解析成原始字节。

- 核对 `eth_chainId` 与 `finalized` 区块高度、哈希和时效。最新最终区块时间最多落后 90 秒或领先 15 秒。固定高度检查 Hub 和 USDT 的合约代码、`Stapleport_version()`、`decimals()`，合约读取后复核区块哈希。
- `getwalletadd(address,bytes32)` 用国库与通道路径导出收款地址。`gettokensreceiveds(address,(address,bytes32[])[])` 返回分组数组，组内为 `(bytes32 path,address token,address account,uint256 balance,uint256 paid_total,uint256 received)[]` 和 `uint256 total_received`。限定一组一条，验证路径、资产、账户和 `total_received == received == balance + paid_total`。
- 首次验款需要历史证据时，先向前扩大查找范围，再用二分查找定位跨过截止时刻的相邻区块。按截止前块高复读钱包和累计到账，核对边界两块及最新块哈希。最多探测 22 个历史高度。达到查找上限、历史区块或合约读数明确返回空值、节点明确报告历史状态已裁剪，均以 `deadline_unverified` 转人工。截止前累计不足而截止后才补足的订单以 `late_payment` 转人工，截止前已经超付的订单以 `overpaid` 转人工。
- 托管回执只补充归集明细。检查 `eth_getTransactionReceipt` 成功、交易目标为 Hub，核对区块和交易哈希、USDT 的 `Transfer(address,address,uint256)` 两段流向及 Hub 的 `LeanCollect(address,address,uint256,uint256,uint256,bytes32[])`。事件前两个参数带索引，路径必须包含本单。回执不完整时省略相关字段。
- 普通建单或查单各需 3 次批量 RPC，托管额外 1 次订单请求，附加回执最多 2 次批量 RPC。历史查证最多再用 24 次批量 RPC。采用单条信封的委托网关正常需 9 次 HTTP，历史查证最多再用 28 次。给数据库和业务调用预留请求额度，避免同一 Worker 请求里并发处理多笔需要历史查证的订单。

在店铺项目目录运行 `node --test test/payment.test.js` 复验离线样例。测试可从第二个参数注入模拟 `fetch`、隔离链 `testHub` 和时钟函数 `now`。测试不连接主网，不能证明当前公网服务可用性。
