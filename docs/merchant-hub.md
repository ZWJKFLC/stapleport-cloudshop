# 商家自管收款合约 · Merchant-managed Hub

[English](#english) · [收款方式](payment.md) · [自动归集](merchant-sweep.md) · [手动归集](sweep.md)

钱包直连和自托管或第三方委托都能在商家自己的 Cloudflare 账号运行。默认使用各链已部署的公用 Collect Hub，不调用 Stapleport 的订单、报价或执行服务。公用 Hub 是可升级的链上合约，管理权仍属于它的管理方。

生产版 Collect Hub 的实现源码不公开，CloudShop 不提供该合约的源码或部署脚本。CloudShop 不代为部署或管理链上合约。官方托管始终使用公用 Hub 和官方服务。

若你管理的 Hub 已在目标链上运行且兼容下述接口，可在构建店铺前按链固定其地址。此选项仅适用于直连和委托。归集仍需用原生币支付网络费。

## 使用现有兼容合约

1. 逐链核对自管 Hub 的源代码、当前实现、逻辑分片、管理与升级权限、依赖合约和代币。**不要原样复制带有第三方管理地址的编译产物。** 若基座含 `ADMIN` 或 `MANAGE_ADDR` 等常量，要同时核对编译值、初始化结果、日志合约以及实际角色持有人。确认只有商家认可的主体拥有管理权。
2. 在自己的 CloudShop 源码副本中编辑 [merchant-hubs.js](../public/admin/merchant-hubs.js) 的第一行。只写公开地址，不放任何密钥。以下为格式示例，尖括号内容须整体换成带 `0x` 前缀的 40 位小写十六进制地址。

```js
export const selfHubs = Object.freeze({
  56: ['<BSC 当前 Hub>', '<如有历史 Hub 则保留，否则删掉此项>'],
  8453: ['<Base 当前 Hub>'],
})
```

3. 空表表示使用公用 Hub。一旦非空，钱包直连和委托在没有有效配置的链上停止新建订单，不会回退公用合约。必须包含默认 BSC 链 `56`，以及启用的其他链。Ethereum 为 `1`，Base 为 `8453`，Arbitrum One 为 `42161`。每链 1 至 16 个不同地址，第一项处理新单和商家自动归集，后面各项只供历史订单核账和手动归集。不得填零地址、公用 Hub、收款地址或该链支持的代币地址。此文件是公开资源。
4. 用固定地址后的源码构建店铺。快捷版 0.6.0 的[内置自动归集执行器](merchant-sweep.md#内置自动归集执行器)直接共用店铺合约表。[独立部署自动归集执行器](merchant-sweep.md#用同版源码独立部署)时，须使用与店铺相同版本的 CloudShop 源码和同一份合约地址配置。后台的独立部署按钮只支持公用 Hub。D1 单文件版也须重新构建。刷新后台，核对每条链的自检、归集规则、合约和钱包地址。先在隔离环境跑通完整流程，再使用仅观察模式。商品页、买家订单参数、RPC 和后台表单均不能指定其他 Hub。

## 升级与旧订单

- 切换地址前暂停自动归集并核清所有在途交易，备份原配置和账本。保留旧地址及其可用逻辑。漏掉历史地址会阻止对应订单验款或核账，恢复原地址列表再处理。
- 每张订单固定原合约。公用旧单继续走公用 Hub，自管旧单使用创建时的地址。手动归集按合约分组。旧版 SelfSweep 导出只适用于公用 Hub 的 BSC USDT。
- 当前地址变化后，旧规则停用，需在后台重新核对和保存。切换前已登记的交易仍可能上链，不能用新地址重复发送。自动归集执行器遇到与当前合约不符的任务会停止签名或转人工复核。

## 兼容性核对

- 需与模板的 [验款读取](../src/payment/evm.js) 和 [归集校验](../src/merchant/tx-chain.js) 一致，包括 `Stapleport_version()` 返回 1、`getwalletadd`、`gettokensreceiveds`、`treasury_settings`、`logicOf` 及其返回结构。地址预测和实际收款通道必须一致，原国库与路径不可重定向。
- `collectLean(treasury, token, paths, 0, 0, 0)` 在同链向原国库结算。核对 `LeanCollect` 事件、代币转账记录及累计到账与转出。若限制 `collect_auth`，付费钱包须具备相应权限。自动归集执行器不会授权第三方代扣。
- 现有兼容实现即使零垫付也可能读取路由器的 `WETH()` 和 `getAmountsOut`。请确认每条链上的代币至包装原生币路径可用、有流动性，且该依赖由你认可。建单读取成功不能证明归集会成功，须使用实际通道做模拟。

## English

Direct and Delegated run in your Cloudflare account without Stapleport's order, quote or execution services. By default they use the deployed public Collect Hub on each network. Its administrators can upgrade the on-chain contract. Hosted always uses the public Hub and official services.

The source code for the production Collect Hub is private. CloudShop includes neither the contract source nor its deployment scripts. CloudShop does not deploy or manage contracts for you.

Only Direct and Delegated support a merchant-managed Hub. If you already manage a live Hub that meets the interface requirements below, you can pin its address per network before building the shop. Sweeps still require the network’s native currency for gas.

1. On each network, check your Hub’s source code, current implementation, logic modules, dependencies, tokens and administrators. Verify the compiled `ADMIN` and `MANAGE_ADDR` constants if present, initialization, logging contract and current upgrade and management roles. Copying an existing build can preserve third-party control.
2. In your copy of the CloudShop source, edit the first line of [merchant-hubs.js](../public/admin/merchant-hubs.js) using the example above. Use public, lowercase `0x` addresses with 40 hex digits. This file is public. Keep secrets out of it.
3. An empty table selects the public Hub. Once populated, Direct and Delegated reject new orders on unconfigured chains. Include BSC `56` and every other enabled network, Ethereum `1`, Base `8453` or Arbitrum One `42161`. Supply 1 to 16 distinct addresses per chain. The first is active for new orders and automation. Keep older addresses for verification and manual sweeps. Exclude zero, the public Hub, your treasury and supported token contracts.
4. Build the shop with the pinned addresses. The [embedded automatic sweep executor](merchant-sweep.md#embedded-automatic-sweep-executor) in 0.6.0 quick stores shares those pins. To [deploy a standalone sweep executor](merchant-sweep.md#deploy-from-matching-source), use the same CloudShop source version and Hub address configuration as the shop. The standalone deployment button supports only the public Hub. Rebuild the D1 bundle if applicable. Refresh the admin page and check each network, contract, wallet and rule. Rehearse in isolation and use observe mode before enabling automation. Buyer parameters, RPC responses and admin forms cannot select another Hub.

Before rotating, pause automation, reconcile all pending hashes and back up your settings and ledger. A recorded transaction can still land. Preserve the original contracts, their logic and all historical pins. Restore missing pins before reconciling affected orders. Public orders keep their original public routing. Manual batches stay separate by Hub. Legacy SelfSweep exports only support public Hub BSC USDT. A new active address requires rule confirmation again. Mismatches stop automated signing or require manual receipt review.

Check the [payment reads](../src/payment/evm.js) and [sweep checks](../src/merchant/tx-chain.js), including `Stapleport_version()` returning 1, `getwalletadd`, `gettokensreceiveds`, `treasury_settings` and `logicOf`. Match predicted and actual channels and enforce the original treasury and paths. For `collectLean(treasury, token, paths, 0, 0, 0)`, check `LeanCollect`, token transfers, cumulative totals and any `collect_auth` requirement. The reference implementation may read the router's `WETH()` and `getAmountsOut` even with zero gas advance. Verify liquidity on the token to wrapped-native route. Simulate a funded channel as well as testing invoice creation.
