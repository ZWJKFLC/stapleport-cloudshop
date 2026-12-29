# 小店的免费额度与运行检查

[English capacity notes](#english-capacity-notes) · [小额零售与多链用量](#小额零售与多链用量)

先以测试店观察实际用量。Workers、Durable Objects 和 D1 的免费额度分别按账号计算，同一账号的其他应用也会占用。下列额度按 2026-12-27 查阅的 Cloudflare 文档记录，部署时以自己的账号和现行计划为准。

| 资源 | 免费计划 | 店铺里哪些操作消耗 |
| --- | --- | --- |
| [Worker 请求及 CPU](https://developers.cloudflare.com/workers/platform/limits/) | 每日 100,000 次请求，每次 HTTP 或定时触发的 CPU 时间 10 ms | 页面、API、查单、服务端渲染、加密及定时工作。等待数据库或网络响应的时间不计入 CPU |
| [Workers 静态资源](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) | 直接由静态服务命中的请求免费 | Wrangler 版分离静态 JS、CSS 和二维码模块。控制台粘贴版内嵌的资源必须经过 Worker |
| [SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) | 每日 100,000 次请求、13,000 GB-s，SQL 每日读 5,000,000 行、写 100,000 行，总存储 5 GB | 快捷版的 ShopStore、ShopVault、SweepExecutor 和 Alarm 还需看请求数、持续时间和调度。每个浏览器请求可能调用多个对象 |
| [D1 读写](https://developers.cloudflare.com/d1/platform/pricing/) | 每日读 5,000,000 行、写 100,000 行，账号总存储 5 GB | 查询扫描的行、索引和触发器更新均要计入，按 UTC 日重置 |
| [D1 单库限制](https://developers.cloudflare.com/d1/platform/limits/) | 单库最多 500 MB，每账号 10 个数据库，每次 Worker 调用最多 1,000 次 D1 查询 | 每店使用一个独立库。`batch()` 算一次查询，内部语句仍按实际行数计量 |

免费额度无法保证每笔都在预期时间处理。高峰时先看 Worker 错误率、CPU、对象用量、数据库读写与剩余空间，再看待核验订单最早的创建时间、复核原因、待归集总额和供应商可用余额。接近限额时可以先暂停接收新单，保留既有订单的查单和工单入口。超限恢复后先核对原单。

## 文件传输样本

2026-12-28 在数字交付预览版运行 `node test/capacity.mjs --digital`。本地 workerd + Miniflare D1，单个文件 1,048,577 字节，5 块，模拟到账。首次建库和开店除外。该表来自 SQL 实际返回的行计数，不能预测线上 CPU、网络延迟或账单。

| 操作 | 浏览器请求 | D1 请求 | 读行 | 写行 |
| --- | ---: | ---: | ---: | ---: |
| 开始、上传五块和确认 | 7 | 19 | 40 | 13 |
| 文件列表 | 1 | 2 | 5 | 0 |
| 发布文件商品 | 1 | 4 | 17 | 16 |
| 买家建单 | 1 | 11 | 47 | 31 |
| 待付款刷新一次 | 1 | 7 | 18 | 6 |
| 确认到账并交付 | 1 | 9 | 37 | 12 |
| 申请下载票 | 1 | 3 | 6 | 0 |
| 跨设备读取文件信息 | 1 | 2 | 5 | 0 |
| 下载五块 | 5 | 10 | 30 | 0 |
| 合计 | 19 | 67 | 205 | 78 |

单次下载的块数为原始字节数除以 262,144 后向上取整。这个样本中每块上传读 5 行、写 2 行，每块下载读 6 行、写 0 行。原订单直接下载无需另查跨设备文件信息。1 MiB 恰好 4 块，直接签票下载共 5 次浏览器请求。64 MiB 需要 256 块，含签票共 257 次。重新下载、换设备、播放、页面与查单另计。店铺文件上限按原始字节计，数据库还有编码、索引和订单开销。详见[私有文件使用限制](digital.md#存储与运行)。

同版默认测试中，一份自有卡密在两种存储上各读 37 行、写 26 行建单，核款时读 24 行、写 10 行。200 款商品且已有历史订单时，后台总览在 SQLite Durable Objects 上读 278 行，在 D1 上读 276 行。数字交付新表和状态检查会影响原测量结果。

## 小额零售与多链用量

**0.3.0 开发期间的本地样本。** 两个容量脚本从空库建立 v3，使用默认 BSC USDT 和模拟支付。单份自有商品建单在两种存储上各读 35 行、写 26 行。200 款商品且有历史订单时，后台总览在 SQLite Durable Objects 上读 276 行，在 D1 上读 274 行，均无写入。下文保留 0.2.0 的历史样本供对照。`npm run test:markets` 在本地用两种存储验证 v3 → v4、旧 BSC 未结单、并发下单和 0.1 Base USDC，使用模拟订单服务与 RPC。v4 的生产用量和真实链上时延仍需另测。

- **迁移与存储。** [v2 → v3](migration.md#小额零售升级) 重建五张表，预留临时空间、读写额度与执行时间。首次[开通更多收款选项](migration.md#多链收款升级)升至 v4，给订单和店铺加列，创建回执索引及保护触发器。索引创建成本随历史订单增加。先在同等数据量的副本上核对。
- **网络请求。** 新零售订单按所选网络与币种核验。带选项的单次建单或验款调用在支付模块内各最多发出 40 次 HTTP 请求。托管订单请求计入其中，标准 JSON-RPC 一批算一次，委托 `/api/rpc` 每个调用各算一次。后续复查、自检、托管归集估算及供应商请求另计。节点还可能按方法或计算量计费。详情见[请求预算](payment.md#核验证据与请求预算)和[网络清单](markets.md)。
- **调度与回执。** 全店验款和查回执共用原 Alarm 或 Cron。v4 定时检查在没有到期归集任务时，还会查询待补回执。托管订单已足额归集但缺回执时，符合条件的订单最多再自动复查 5 次，继续缺失会标为 `receipt_missing`。每次复查占用调度机会。分网络查看最终确认延迟、限流、历史区块可用性、未决订单与缺失回执。0.1 USDT 是零售底价，小额订单仍可能需要手动归集。
- **自动归集。** 0.6.0 快捷版一个应用共三个 SQLite Durable Object 类，[内置执行器](merchant-sweep.md#内置自动归集执行器)复用店铺 Alarm，无需 Cron。配置后还需计算执行器调用、运行时长、数据库读写和 RPC。独立部署另加一个私有 Worker、一个 SQLite Durable Object 类和一个 Cron。D1 店铺自身的 Cron 保留。下方历史样本未包含自动归集执行器。

## English capacity notes

In the digital delivery sample, `node test/capacity.mjs --digital` runs a separate local D1 sample with simulated payment. The 1,048,577-byte file uses five chunks. Issuing a download ticket and fetching those chunks directly took six browser requests, 13 D1 calls, 36 rows read and no writes. A cross-device metadata read adds one browser request, two D1 calls and five rows read. Check actual CPU, traffic and account quotas before sharing large files.

The free-plan table records limits consulted on 2026-12-27. Check the account’s current plan and other applications sharing it. The detailed tables below retain the 0.2.0 local baseline. In a local run during 0.3.0 development, `npm run test:capacity:do` and `npm run test:capacity` used fresh v3 stores, default BSC USDT and simulated payments. Creating a single local-stock order read 35 rows and wrote 26 on either backend. With 200 items and order history, the dashboard read 276 rows on SQLite Durable Objects and 274 on D1, with no writes. `npm run test:markets` checks v4 behavior on both backends with simulated services. Measure production usage and latency separately.

- Allow space, time and read/write headroom for the five-table rebuild on v2 → v3 and the new columns, receipt index and triggers on v3 → v4. Test against a similarly sized copy first.
- For a selected network and token, each payment issue or verification call has an internal 40-HTTP-request budget including hosted order requests. A standard JSON-RPC batch counts once. Delegated `/api/rpc` counts each call. Add subsequent checks, estimates, retries and supplier requests separately. See [payment request budgets](payment.md#request-budgets-and-throttling).
- All networks share the same shop Alarm or Cron for payment and receipt checks. A minute offers at most one scheduled work item, about 1,440 opportunities per day. A single order can consume several. On v4, eligible fully swept hosted orders with no receipt get up to five additional automatic checks before `receipt_missing`. Monitor finality delays, throttling, historical reads, pending orders and receipts per network. A 0.1 USDT order may still require manual collection.
- A 0.6.0 quick store uses three SQLite-backed Durable Object classes in one application. The [embedded executor](merchant-sweep.md#embedded-automatic-sweep-executor) reuses its Alarm without Cron. Include executor invocations, duration, database reads and writes, and RPC requests when configured. Standalone deployment adds a private Worker, one SQLite-backed Durable Object class and one Cron Trigger. D1 shops keep their own Cron. The historical samples below exclude automatic sweep executors.

## 可重复的测量

以下两张明细表及估算沿用 0.2.0 历史测量。用不同版本源码运行同一脚本时，应记录该次的程序和库版本。

### 快捷版 SQLite Durable Objects

运行 `npm run test:capacity:do` 或 `node test/capacity-do.mjs --json`。[测量脚本](../test/capacity-do.mjs)在本地 workerd 中消费完 SQLite 游标后记录行数，包含适配层的 `total_changes()` 检查。创建两家店，每家两款商品各有 25 张可用卡。第二家另有 30 天内同一来源的 512 笔旧单，已交付和过期各半。第二家扩到 200 款后再测，包含 10 款合单。下列是本地重复测量中观察到的数值。

| 单次操作 | 读行 | 写行 |
| --- | ---: | ---: |
| 200 款的首页 / 目录接口 | 205 / 203 | 0 |
| 单品页 / 只读店铺摘要 | 4 / 2 | 0 |
| 200 款后台总览 | 275 | 0 |
| 创建 1 份自有商品单 | 35 | 26 |
| 待付款只读 / 主动查链仍未付款 | 4 / 12 | 0 / 6 |
| 核验并交付 1 份 | 23–25 | 10 |
| 创建 2 款共 3 件合单 | 79–81 | 42 |
| 核验并交付上述合单 | 46–48 | 18 |
| 创建 10 款共 10 件合单 | 262–264 | 102 |
| 核验并交付上述合单 | 127–129 | 46 |
| 514 笔报表导出前 500 笔 / 剩余 14 笔 | 505 / 17 | 0 |

历史店继续导入 400 张卡，到 716 张、39 个批次时，批次列表首页读 835 行。筛选占用中且没有匹配时读 209 行，一张占用时读 266 行。停用一张和停用整批 25 张时筛选停用批次分别读 65、161 行。库存变多时，按商品和批次筛选可以缩小范围。计数、匹配很多批次或跨历史翻页仍可能扫描更多行。

样本关闭了 Telegram 提醒，使用模拟支付。未计入初次配置、准备测试数据、查看执行计划、ShopVault、Alarm 调度、真实上游、CPU 和网络延迟。一次 SQL 操作、一次对象调用和一次 Worker 请求是不同的计量项。请按实际部署核对。

### 手动版 D1

执行 `npm run test:capacity` 或 `node test/capacity.mjs --json`。[测量脚本](../test/capacity.mjs)在本地 workerd 和 Miniflare D1 中运行同一套请求处理、数据库触发器和定时逻辑，模拟支付响应。先开一款商品，再加入同一来源的 512 笔历史订单，一半已交付、一半已过期，最后扩容到 200 款商品。实测元数据如下。

| 单次操作 | D1 请求 | 读行 | 写行 |
| --- | ---: | ---: | ---: |
| 空闲定时检查 | 5–6 | 7–8 | 0–1 |
| 开店并导入 25 条 | 3 | 284 | 186 |
| 200 款时首页 | 5 | 205 | 0 |
| 200 款时全量商品接口 | 3 | 203 | 0 |
| 200 款时单品页 | 5 | 4 | 0 |
| 创建本地商品单，1 份 | 11 | 35 | 26 |
| 只读待付款状态 | 4 | 4 | 0 |
| 主动查链，仍未付款 | 7 | 12 | 6 |
| 核验并交付 1 份 | 10 | 23–25 | 10 |
| 再次取码 | 6 | 6–7 | 0 |
| 定时任务复查归集 | 6 | 7 | 3 |
| 200 款、含历史单的后台总览 | 9 | 273 | 0 |
| 创建同款商品单，10 份 | 12 | 108 | 62 |
| 核验并交付 10 份 | 10 | 86–88 | 46 |

测试店未发布分类说明和英文商品，公开分类、文章、译文会增加相应读取。管理员首次登录、开店、上架及调价等关键操作会额外写入变更记录与索引，保留最近 1,000 条。正常创建买家订单和交付不写这张表。

首次登录包含空表探测，该次失败探测无行数元数据，脚本标记为 `null`。建表用同一批执行。请求次数与批内语句数分开统计。脚本给单个操作设了 50 次 D1 请求的内部回归预算。平台对 D1 等内部服务和[外部子请求](https://developers.cloudflare.com/workers/platform/limits/#subrequests)分别计数，外部调用还需核对 RPC 与上游预算。表内没有计入真实链上调用、供应商请求、Cron 调度延迟或生产 CPU。脚本还核对取码、限频、工单、待处理订单、库存和归集的索引，防止历史数据变多时每笔查询都扫描整张表。

## 如何估算

举例，一张本地库存单从下单到归集，经历 4 次仍未付款的主动复查、一次交付和一次归集复查，样本写入为 `26 + 4 × 6 + 10 + 3 = 63` 行。一天 100 单在这几项约 6,300 行写入。还需预留补货、未完成订单、供应商同步、工单、异常重试、店主操作和其他应用的用量。这组算式不能作为可承载单量或延迟承诺。

- 公开首页和单品页首屏优先复用已经返回的公开数据，无需再请求全量目录。单笔取码页只读店铺摘要。静态脚本和样式在粘贴版另计请求。
- 买家停留在支付页时定期核验，服务端有节流。定时任务每分钟最多挑一项待处理工作，一天大约有 1,440 次调度机会，同一笔可能需要多次。每五分钟会优先检查逾期至少十分钟的归集或待补回执。没有到期待处理订单或归集工作时轮查上游库存，再尝试发送店主提醒。不要按每天 1,440 笔订单估算。成功执行后至多每 5 分钟写一次最近完成时间，约 288 行写入/天。店主可在「店铺设置 → 开店自检」核对记录。
- 链上最终确认、历史区块、回执与委托 RPC 的调用量见[验款预算](payment.md#核验证据与请求预算)。检查最后可用区块、节点历史状态、上游响应与错误率。批量导入和长商品说明应另测生产 CPU。
- 对外营业前在同一部署方式下核对真实的 Worker Analytics、Durable Objects 用量或 D1 行数、存储容量和失败请求。每次升级保留原程序和经验证的备份，避免迁移时重新分配已售卡密。
