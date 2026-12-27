# 用浏览器开一家 CloudShop

这是纯网页手动安装版。只填收款地址即可[一键开店](quick.md)，机器人可以稍后添加。两种方式的数据库不同，请先选定安装方式。

从 [GitHub 0.2.0 发布页](https://github.com/ZWJKFLC/stapleport-cloudshop/releases/tag/v0.2.0) 的 **Assets** 下载 `CloudShop.html` 和 `SHA256SUMS`。核对发布者和文件摘要后，在本机浏览器打开 HTML。程序已内置，无需再下载 `cloud-shop.mjs`，也无需将自己的 Cloudflare 账号连接到 Git 或安装命令行工具。源码里的 `shop-keys.html` 只含密钥向导。

**以下创建空库和生成密钥的步骤仅适用于新店。** 更新原公开版 v1 店铺请先看[原店升级](migration.md#原店升级)。保留原 Worker、原 `DB` 绑定、`SHOP_KEY` 和 Cron。新版首次校验原库时会自动升级至 v2，定时任务也可能先触发，请提前备份。

## 先备份两把钥匙

在本机打开离线安装页或 [shop-keys.html](../shop-keys.html)，为新店生成一对凭证，分别备份到私人密码管理器。走控制台流程可以跳过向导里的 Git 部署。验证下载时先核对发布者与包的 SHA-256 清单。内置的代码校验只能检查包内一致性。

| 凭证 | 填写位置 |
| --- | --- |
| `shop_` 开头的店铺密钥 | 仅填到自己 Worker 的 `SHOP_KEY` 加密密钥中。保留完整前缀。 |
| `admin_` 开头的管理钥匙 | 仅用于自己店铺的 `/admin` 登录与敏感操作确认。 |

两把钥匙都不能写入代码、网址、聊天记录或截图。不要输入钱包私钥或助记词。遗失管理钥匙时，用原 `SHOP_KEY` 在本机找回。

## 在 Cloudflare 控制台部署

1. **创建 Worker**。登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，在 Workers & Pages 选择 Create application → Start with Hello World!，为本店新建一个模块 Worker 并点 Deploy。记下自己的 HTTPS 访问地址。
2. **创建独立数据库**。在 D1 SQL database 选择 Create Database，新建一个空库。回到刚才的 Worker，进入 Bindings → Add binding → D1 database，Variable name 精确填写 `DB`，选择这个新库并保存。库名可以自定，每家店单独一个库。参见 [Cloudflare D1 创建与绑定指南](https://developers.cloudflare.com/d1/get-started/)。
3. **配置密钥**。在同一 Worker 的 Settings → Variables and Secrets → Add 选择 **Secret**，名称填 `SHOP_KEY`，值粘贴完整的 `shop_` 店铺密钥，点 Deploy。不要使用明文变量。参见 [Cloudflare Worker 密钥](https://developers.cloudflare.com/workers/configuration/secrets/)。
4. **粘贴店铺程序**。在离线安装页复制完整 Worker 代码，或用纯文本编辑器打开 `cloud-shop.mjs` 全选复制。进入 Worker 的 Edit code，替换入口文件里的全部示例代码，保存并部署。脚本已包含前后台、样式和二维码模块，无需再添加静态资源绑定。只部署已核对来源的程序，Worker 代码可以读取本店的密钥和数据。
5. **启用自动查单**。到 Settings → Triggers → Cron Triggers 添加 `* * * * *` 并保存，每分钟检查待处理订单和归集进度。变更最多需要约 15 分钟生效。可在触发器事件记录里检查运行情况。参见 [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)。
6. **首次开店**。在离线向导第 3 步填入自己部署好的店铺域名。对照 Cloudflare 控制台核对目标，按下方说明选择货源。也可手动访问本店 `/admin`。新窗口打开后再核对地址栏，确认无误才输入 `admin_` 管理钥匙。首次验证通过会自动建表。填写店名、自己的 BSC 收款公开地址和售后方式。保存后检查售价、库存与售后方式，在店铺设置逐字核对收款地址。
7. **开店自检**。保存成功后点「开店自检」，或从「店铺设置」找到它，再点「检查运行状态」。核对 D1 和密钥、所保存方案的 BSC 最终区块、USDT 合约和收款通道。官方托管还检查订单服务是否启用 BSC。新店若尚无运行记录，核对触发器并等待调度生效后重查。正常完成的定时任务约每 5 分钟更新一次记录，超过 10 分钟未更新时请检查 Cloudflare 的定时事件和额度。该检查没有创建订单或转账，无法证明钱包归属，也不能替代获授权的实单验收。

## 在离线向导选货源

`CloudShop.html` 和 `shop-keys.html` 都可使用此步骤。只填已部署的公网域名或 HTTPS 根地址，不带端口、路径或参数。向导在本机检查格式，无法核实域名归属、解析结果和部署状态。域名与自己控制台不符时不要登录。切勿把钥匙、钱包地址、库存或上游凭据填入向导的域名栏或发到聊天中。

| 入口 | 首次登录后 |
| --- | --- |
| 自有库存 | 默认开启「同时导入卡密并上架」。填写首款商品和单价，导入自己的库存，核对后开店并上架。 |
| 对接供应商 | 默认关闭首款商品录入。确认开店后进入「供应商」，在自己的后台连接授权货源。 |

点击货源入口才会打开本店后台。链接只带固定的页面片段 `#setup?source=stock` 或 `#setup?source=supplier`，首次开店时仍能切换。手动访问 `/admin` 保留自有库存默认选项。已有店铺通过这两个入口均进入概览，原设置和商品不变。网页开店和经营无需 Telegram 账号或机器人。

要先卖人工交付商品，关闭「同时导入卡密并上架」，开店后转到「商品库存 → 添加商品」，选择「人工交付」。首款自动发卡商品也可在开店后编辑规格、售价和限购。详见[从上架到交付](retail.md)。

## 用自己的 Telegram 机器人开店（可选）

机器人与店铺共用商家自己的 Cloudflare Worker。无需另建服务，开店前后都能连接。

1. 在 Telegram 私聊 `@BotFather`，发送 `/newbot`，为这家店新建专用机器人。不要复用正在服务其他应用的机器人。
2. 打开本店 Worker 的 Settings → Variables and Secrets → Add，选择 **Secret**，名称填 `TELEGRAM_BOT_TOKEN`，值填 BotFather 给出的完整令牌，点 Deploy。令牌只填在自己的 Worker，切勿粘贴到向导、店铺后台、代码、网址或聊天中，也不要发给 SP。
3. 在离线向导第 3 步核对店铺域名，展开「用自己的 Telegram 机器人开店（可选）」，点「打开本店后台连接机器人」。也可以直接打开本店 `/admin#telegram`。登录后点「连接我的机器人」，由本店 Worker 注册 Webhook。首次开店页和「店铺设置」也有入口。
4. **10 分钟内**点「去私聊配对」，在自己的 Telegram 机器人私聊中点 **Start**。回到原后台，若还未显示 ID，点「刷新状态」。核对自己的 Telegram 用户 ID，输入 **6 位配对码**，点「确认绑定」。若 ID 不符，请勿确认或转发配对码。

配对后在私聊菜单选择自有库存或供应商，再到本店后台完成开店。若未看到菜单，发送 `/openstore`。用 `/stock`、`/orders` 和 `/tickets` 分别查看库存、订单和工单摘要。也可在后台订阅[店主私聊提醒](retail.md#员工与店主提醒)。机器人不能代替后台登录。聊天中不收付款，不发送卡密、密钥或买家资料。详见[配对、解绑与排错](telegram.md)。

## 运营与更新

- **手动更新程序**。控制台粘贴版更新时，在原 Worker 替换程序，核对原库和密钥，再检查订单、库存与定时任务。更换或遗失店铺密钥可能导致旧库存无法解密。仅恢复旧程序不能撤销数据库升级。
- **留意用量**。单文件版的脚本和样式也由 Worker 响应。检查 [Workers](https://developers.cloudflare.com/workers/platform/limits/) 和 [D1](https://developers.cloudflare.com/d1/platform/pricing/) 的用量、失败请求、积压订单和数据库容量。详见[用量检查](capacity.md)和[收款说明](payment.md)。

## 从源码生成单文件

维护者在已安装锁定依赖的项目根目录执行 `node scripts/standalone.mjs`，默认创建 `dist/cloud-shop.mjs`。也可以用 `node scripts/standalone.mjs dist/my-cloud-shop.mjs` 指定新路径。脚本拒绝覆盖已有文件。运行 `node test/standalone.mjs` 可用本地 workerd 和临时 D1 验证发布文件，无需 Cloudflare 登录。
