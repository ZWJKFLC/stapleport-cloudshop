# 文件下载、付费内容和 API 交付

[English](#english) · [收款后调用 API](digital-api.md) · [后台与买家接口](#店面接口) · [免费额度](capacity.md#文件传输样本)

CloudShop 0.6.0 在逐单发码之外增加三种交付方式。新店可用[快捷部署](quick.md)或 [D1 安装页](dashboard.md)。更新旧店前先看[原店升级](migration.md#原店升级)。

## 先上架一份文件

以一套有权销售的设计模板为例，买家付一次款，收到一份可重复销售的 ZIP。

1. 在店主后台打开「商品库存 → 添加商品 → 文件下载」。首次开店若只有发卡选项，先开空店，再添加商品。
2. 填名称、售价、公开说明。告诉买家文件格式、大小、适用软件、授权范围和取货期限。不要在标题、商品图或公开说明放付费内容或永久下载地址。
3. 在「私有文件」点「选择文件 → 上传并选用」。文件传完并经后台核对后，保存商品。可先保持下架，确认选中的文件名、大小和版本再上架。
4. 买家单独购买一份。店铺核实到账后，买家在原订单点「下载文件」。同一文件可被多个商品、多个订单重复使用。一次性授权码继续用自动发卡。
5. 换版时上传新文件，在商品里选用并保存。**已下单的买家仍领取下单时的版本**，包括换版之前建单、换版之后付款的买家。公开说明、解锁正文和附件用途要保持一致。

在「商品库存 → 私有文件」管理全店文件。上传中断可在原页点「重试上传」。刷新或关闭页面后先核对列表，清理不再需要的未完成记录。上传本身不会创建或修改商品。下架仍保留商品引用，需要换掉附件并等所有关联订单的取货期限结束后，才能删除原文件。删除不可恢复，商家应另存原件。

## 教程和音视频

选择「付费内容」，填写付款后可见的纯文本正文，可另附一个私有文件。正文最多 20,000 个 UTF-16 代码单元，表情等字符可能占用两个。正文按下单版本交付。适合教程、报告、课程讲义搭配音视频，也可只卖正文。多个附件可压成一个 ZIP。

浏览器支持相应编码时，买家可点「在线播放」预览合法的 MP3、MP4 或 WebM。浏览器先取回完整文件，再本地播放。加载需要流量和内存，遇到不支持的编码可下载后打开。没有转码、分段直播或播放权管理，已下载的副本可以被复制。避免在正文中放需要保密的永久外链。

## 开通会员或发放权益

选择「API 交付」，填写接收服务识别的 SKU。例如，填写 `membership.30d`，通过单个问题收集买家的会员编号。需提前配置商家 HTTPS 接口和独立的签名密钥。**实际增加会员天数或发放额度由商家服务完成**。该服务要按 `orderId` 去重，并在收到相同订单时返回第一次的结果。

首次核款成功才会创建交付任务。临时故障按退避时间重试。接收方拒绝、返回格式不符或重试耗尽，可在「订单 → 接口待处理」核对。先查接收端的原订单，再决定是否用店主钥匙确认重试。不能以网络超时判断买家尚未获得权益。[配置、签名、示例和错误处理](digital-api.md)。

## 买家取货与隐私

- 三种方式均为单独购买，每单一份。不可与卡密合单，不参与批发。支持英文商品页，需填写买家需求的 API 商品仅使用中文商品页。译文只覆盖公开资料，英文买家领取同一份原件或正文。
- 按订单原有收款设置核验。未付、少付、等待链上确认时，买家无法取得附件、付费正文或 API 结果。已核收与已成功交付在 API 订单上可能是两个不同时间点。
- 取货从**创建订单**起算 7 天。保留原浏览器的订单凭证，换设备前可备份[单笔订单恢复文件](retail.md#换设备查单与隐私)。取货期限结束前，原订单可重新申请下载。
- 临时取文件时点「在其他设备下载 → 复制临时链接」。链接最多有效 10 分钟，最迟随原订单取货权限一起失效。**持有链接的人都能在有效期内下载该文件，可重复使用**。它不包含买家原始订单凭证，不能用它阅读付费正文或查看其他订单。仅通过可信渠道传给自己的设备。
- 文件内容分块加密，正文和接口结果加密保存。文件名、大小、订单与版本关系属于数据库元数据。取货过期只关闭访问，不等同于物理删除。店主保管好数据库和对应密钥，文件名避免使用个人资料。

## 存储与运行

快捷版沿用 SQLite Durable Objects，手动版沿用 D1。文件和正文无需 R2、独立文件服务器或额外的交付服务。只有 API 商品需要商家另备接收服务。用量仍受账号的 [Workers](https://developers.cloudflare.com/workers/platform/limits/)、[D1](https://developers.cloudflare.com/d1/platform/limits/) 或 [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) 额度约束。

| 本版应用限制 | 数值 |
| --- | --- |
| 原始文件 | 单文件 1 字节至 64 MiB，每店累计 128 MiB，最多 512 个记录，含未完成上传 |
| 分块传输 | 每块最大 256 KiB，1 MiB 为 4 块，64 MiB 为 256 块。每块单独请求 |
| 实际容量 | 密文、编码、索引和历史订单另占空间。D1 中以 Base64 保存的密文约多占三分之一。不足时可能提前达到数据库上限 |
| 下载中断 | 取消并重试会从头传输。跨设备链接过期后，回原订单重新签发 |

建议先试小型文件。需要批量分发大课件时，先查看账号实际 CPU、请求和存储用量。定时任务要保持启用，店内其他订单和重试共用额度。文件原件、店铺数据和密钥分别做好备份。

## 店面接口

沿用[当前店铺认证、同源和订单凭证约定](api.md)。除上传块为二进制外，写接口发送 JSON。私人取货接口不将凭证放进地址查询参数。

| 接口 | 请求和返回 |
| --- | --- |
| `GET /api/admin/files` | 列出 `files` 和容量信息。每个文件有 `id,name,size,ready,createdAt,removable` |
| `POST /api/admin/files` | `{name,size}` 预留原始字节，返回 `{ok,id,partSize,parts}` |
| `POST /api/admin/files/{id}/{part}` | `application/octet-stream`，从 0 开始，大小必须与预留值匹配。同一块允许按相同字节重试 |
| `POST /api/admin/files/{id}/finish` | 发送 `{}`，核对完整性后才可选用 |
| `POST /api/admin/files/{id}/remove` | 发送 `{}`，受商品和 7 天内关联订单保护 |
| `POST /api/admin/product` | 沿用商品字段。`fulfillment` 为 `file` 时要有 `fileId`，`content` 时填写 `content`，可传 `fileId` 或 `null`，`api` 时填写 `apiSku`，按需设置问题。编辑保留原交付方式和版本校验 |
| `GET /api/order` | 已交付的订单按类型返回 `file:{name,size}`、`delivery` 或两者。API 状态见 `apiStatus` |
| `POST /api/order/download` | 带原买家凭证发送 `{}`，返回 `{ticket,name,size,partSize,parts,expiresAt}`。到期时间为毫秒时间戳 |
| `POST /api/download` | `{ticket}` 读文件信息，`{ticket,part}` 读二进制块。逐块重新校验，过期返回 410。前端把临时票放在 `#download=` 片段，读出后从地址栏移除 |

店主后台的 `deliveryApiReady` 表示本地配置格式已通过检查，不保证外部服务可用。商品 `apiAvailable` 还校验配置是否与保存时一致。`stats.api`、订单筛选及经营报表中的 `api` 单独表示核款后尚未完成的 API 单。重试参数见[商家接口](digital-api.md#失败与恢复)。

## English

CloudShop 0.6.0 adds three delivery options alongside individual codes. Use [quick deployment](quick.md#quick-deployment-from-source) or the [D1 installer](dashboard.md#english-d1-guide). Open a store with an empty catalogue, then add a product in the owner dashboard. [Back up existing stores](migration.md#upgrading-an-existing-store) before updating.

- **File download** sells the same private file repeatedly. Upload and select one file, then save the product. Maximum 64 MiB per file and 128 MiB per store, up to 512 records including unfinished uploads. File bytes use the existing D1 or SQLite Durable Object storage. No R2 binding is required.
- **Paid content** unlocks plain text with one optional attachment. Supported MP3, MP4 and WebM files can play in the browser after the complete file loads. Buyers can save copies. The store does not transcode or provide DRM.
- **API fulfillment** sends a signed request to your configured service after payment verification. Your service grants the entitlement and must return the same result for repeated requests with the same order ID. [Integration guide](digital-api.md#english).

Each product is purchased separately, one per order. A buyer gets the version selected at checkout. The original order credential works for seven days from order creation. Download links are reusable by anyone holding the link for up to ten minutes, capped at the order deadline. Keep the original receipt private. English listings use the same paid file or text as the original. Products that request buyer input are available on the Chinese storefront only.
