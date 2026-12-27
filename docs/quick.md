# 用 Cloudflare 部署自己的数字商店

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop)

[English quick start](#english-quick-start) · [手动 D1 安装](dashboard.md) · [首页](../README.md)

## 准备两项资料

1. 在 [@BotFather](https://t.me/BotFather) 用 `/newbot` 新建本店专用机器人，私下保存 Token。同一个 Bot 只能指向一个回调地址。请勿复用已有业务的机器人。
2. 从你控制的钱包复制一个可接收 **BNB Smart Chain 56 上 USDT** 的公开地址，核对完整的 `0x` 地址和链。不能填交易所的共用充值地址、其他链的收款地址、私钥或助记词。

若仅想预览，在下表两栏都填小写 `demo`。这会创建只读演示店，可以认领后台，不能新增商品、连接机器人、下单或收款。该选择保存在数据库中，正式营业请另建部署。

## 部署和认领

1. 点击上方按钮，登录自己的 Cloudflare 并连接 Git。建议勾选「创建专用 Git 存储库」，用私有仓库接收模板副本。输入新 Worker 名称，首次使用可能需要选一个 `workers.dev` 子域名。保留默认的构建和部署方式，检查使用的是自己的账号和全新的 Worker。不要覆盖其他店铺。
2. 在 Cloudflare 的 Worker Secrets 填写下表两项，点部署。不要把内容提交到 GitHub、发到聊天或拼在链接中。

| 名称 | 内容 |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | BotFather 给出的完整 Token |
| `SHOP_TREASURY` | 你的 BSC 收款公开地址 |

3. 部署成功后先打开新网址的 `/admin`。首次访问会创建本店数据库、管理钥匙和一次性认领码。新店默认使用[官方托管](payment.md)，公开店面暂时没有商品。
4. 用具备此 Worker 编辑权限的账号进入 [Cloudflare 的 Durable Objects](https://dash.cloudflare.com/?to=/:account/workers/durable-objects)，在列表中按 Worker 名称找到本店的 **ShopStore** → Data Studio。在「按 ID 或名称搜索」里输入小写 `store`，选择「使用此名称」，保留默认管辖区域，点「探索」。打开 `shop_activation` 表，复制 `activation_code` 列中 `claim_` 开头的完整认领码。也可以在 Query 中执行下列只读查询。

```sql
SELECT activation_code FROM shop_activation WHERE id=1;
```

5. 回到自己的 `/admin`，核对域名，粘贴认领码。把返回的 `admin_` 管理钥匙保存到密码管理器再继续。认领码使用一次就会失效。以后用管理钥匙登录和确认敏感操作。
6. 如需 Telegram 菜单，在「我的机器人」中连接，10 分钟内在自己的机器人点 Start，核对账号并回网页提交 6 位配对码。也可以跳过，稍后从 `/admin#telegram` 进入。详见[店主机器人](telegram.md)。
7. 完成店铺设置，核对收款地址，检查运行状态。导入[自有商品](migration.md)或[接入供货店](peer.md)，确认售价、库存、商品页和售后入口后再推广。链上最终确认且恰好足额后自动发卡。款项可以稍后[归集](sweep.md)。

拥有公开网址或抢先打开店铺都不能取得管理钥匙。机器人资料不能证明访客就是机器人创建者，因此首次登录要通过 Cloudflare 认领。请限制 Worker 编辑权限，认领码和管理钥匙都不要分享。

## 遇到问题

- **首次连接 GitHub**。如果授权完成后回到选仓库页面，重新点[部署按钮](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop)，从已连接账户中选择自己的 GitHub。不要选择已有店铺或将令牌填入构建命令。
- **看不到配置或找不到表**。核对源仓库、分支、默认 `wrangler.jsonc` 和两项 Worker Secrets。先访问本店 `/admin`，按提示修正配置后重试。确认选中对应的 ShopStore 和名称 `store`。可参考 [Cloudflare Data Studio](https://developers.cloudflare.com/durable-objects/observability/data-studio/)。
- **部署时地址或 Token 填错**。新店首次初始化会检查格式，不能确认地址归属。连接机器人时才会调用 Telegram 验证令牌。已开店后重新部署不会覆盖已保存的钱包，在「店铺设置」用管理钥匙确认更换。历史订单保留原收款路径。换 Token 后按[配对说明](telegram.md)重新连接。
- **丢失认领码或管理钥匙**。仅限店主在原店的 Data Studio 中运行下方 SQL。它会立即作废旧认领码。复制查询返回的新码，回本店后台重新取得原管理钥匙。此操作无法使已泄露的管理钥匙失效。

```sql
UPDATE shop_activation SET activation_code='claim_'||lower(hex(randomblob(32))) WHERE id=1 RETURNING activation_code;
```

- **更新与备份**。保留原 Worker 和两个 SQLite Durable Objects。ShopStore 存订单、加密库存和配置，ShopVault 存随机生成的店铺密钥。只保留代码副本或导出订单无法恢复加密库存。不要删除或重建任一对象。旧的 D1 店继续用 `wrangler.d1.jsonc`，两个版本不会自动互相迁移。
- **用量**。一键版不需要新建 D1 或配置 Cron。正式店使用 [Alarm](https://developers.cloudflare.com/durable-objects/api/alarms/) 约每分钟调度一次，首次检查请留出时间。空店也有后台用量。定时任务优先处理待查订单和归集，再处理库存同步。免费档受 [Workers 额度](https://developers.cloudflare.com/workers/platform/limits/) 和 [Durable Objects 额度](https://developers.cloudflare.com/durable-objects/platform/pricing/) 约束，另需考虑网络手续费和采购成本。

## English quick start

1. Create a dedicated bot with [BotFather](https://t.me/BotFather) and copy the public address of a wallet you control on BNB Smart Chain (chain ID 56). Only BSC USDT is supported. Never enter a private key or seed phrase.
2. [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop). Sign in, connect Git, choose a fresh Worker and enter `TELEGRAM_BOT_TOKEN` and `SHOP_TREASURY` as Worker secrets. For a permanently read-only preview set both to `demo`.
3. Open `/admin` on the deployed domain. In Cloudflare go to **Durable Objects → your Worker’s ShopStore → Data Studio**. Search by name for `store`, select the name, keep the default jurisdiction and click **Explore**. Copy the `activation_code` value from `shop_activation`. You need Worker editor access for this step.
4. Claim your store at `/admin` with that single-use code. Back up the `admin_` key privately before continuing. Optionally pair your own bot via `/admin#telegram`. Check the payout address and store health before listing goods. Checkout takes place on the web.
5. Keep the original Worker, ShopStore and ShopVault. Redeployment preserves your saved payout address. Change it from the authenticated dashboard. This template uses SQLite-backed Durable Objects and Alarms. Existing D1 stores should keep their original D1 configuration.
