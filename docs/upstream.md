# 用 CloudShop 给独角供货

适用 CloudShop 0.3.0。CloudShop 是上游，提供自有卡密。下游 Dujiao-Next 向买家收款，从预存余额采购，再查单取码。反向采购见[从独角进货](supply.md)，两家 CloudShop 互供见[店间供货](peer.md)。

**预存和批发仍按 USDT 记账。** 本店的 0.1 USDT 零售底价和[多链收款](markets.md)只影响本店零售。分销商预存仍只收 BSC USDT，最低 1 USDT。供货价须能以两位小数精确表示，最低 0.01 USDT。下游向买家收什么币，由下游自己设置。

**Supplying Dujiao-Next.** CloudShop supplies its own digital codes. Its retail payment options do not change the dealer ledger. Deposits require BSC USDT only, from 1 to 1,000,000 USDT with up to six decimal places. Wholesale prices start at 0.01 USDT and must be exact to two decimal places. Each purchase covers 1–10 units of one SKU. The downstream shop takes the buyer’s payment and polls for the codes.

**开卖前必须确认下游能轮询取码。** 本店只兼容独角 Open API 的轮询子集，不发送交付回调。回调 URL 可留空，即使下游传入 `callback_url`，本店也不保存、不访问。只等回调的下游无法完成交付。

## 双方开通

1. **供货方备货。** 在营业中的 CloudShop 为自有自动发卡商品补货，填写「分销供货价」并上架。单价须为正数，能用两位小数精确表示。例如 2.50 USDT 可用，2.501 USDT 会标为「独角不可见」，不会四舍五入。人工交付和从上游导入的商品不参与。每个规格单独供货，建议将规格写进商品名。
2. **供货方授权。** 双方先约定转售范围、售后和预存款退还方式。在「分销授权 → 新增授权」为每家下游单独选择「独角卡 · Dujiao-Next」，生成对接凭据。授权后对方能看到全部已开放商品的供货价和可售数量。凭据只显示一次，通过安全渠道交付本店 HTTPS 根地址、API Key 和 API Secret。不要交出管理钥匙或用分销商编号代替 Key。
3. **下游连接。** 在独角「对接管理 → 连接管理 → 新建连接」选择 `dujiao-next`，填根地址和凭据，地址末尾不要加 `/api/v1/upstream`。供货按 USDT 结算。按每 1 USDT 折合多少本地计价币填写汇率，核对加价及取整规则。保存后点「Ping」，确认连接已启用。
4. **下游检查任务。** 启用 Redis 队列并运行独角后台任务进程。默认 `all` 模式包含该进程，使用 `-mode api` 时需另启 `-mode worker`。确认采购提交、查单轮询和定时巡检都在执行。独角 v1.6.2 在[采购受理后](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/modules/procurement/application/submit.go#L107-L143)安排约 30 秒后首次[查单](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/modules/procurement/application/poll.go#L26-L77)。Ping 成功只能验证连接。

## 预存、导入与首单

1. **供货方开预存单。** 在「分销授权」选对分销商，点「预存单 → 开预存单」。金额为 1 至 1,000,000 USDT，最多 6 位小数。保留复查编号和原申请金额，将本笔专属地址、网络、金额和付款截止时间交给下游核对。
2. **下游自行付款，供货方核收。** 仅在「待转账」且未过期时，用 BSC（链 ID 56）向本笔地址一次转入准确金额的 USDT。供货方点「复查原单」。期内恰好足额到账且链上最终确认后，系统按预存面额记入采购余额，即可采购。在「对账流水」核实入账，供货方另行归集并承担费用。断线、部分付款或待复核时按原编号和金额查原单，勿重复付款。
3. **下游先导入一款。** 进入「对接管理 → 商品映射 → 从上游导入」，选择连接和商品。每笔采购限同一 SKU 的 **1–10 件**。独角 v1.6.2 导入时不带入限购，请在本地商品编辑页手动设「单次最小购买数量」为 1、「单次最大购买数量」为 10 或更低。核对映射、库存、售价、折扣和采购余额后再上架。目录同步不预留库存。
4. **双方核对首单。** 先在下游买 1 件。下游核收后发起采购，CloudShop 同时扣减余额、分配库存并记一笔供货流水。下游在「采购单管理」确认状态为「已交付」，买家能在原单取码。用独角的「本地订单号（子）」查 CloudShop 的「下游参考号」，或用「上游订单号」查「本店订单号」，确认只扣一次、库存减 1。

例如预存 10 USDT，采购 1 件单价 2.50 USDT 的商品，余额剩 7.50 USDT。若买家实付折合 4 USDT，零售价差为 1.50 USDT，尚未扣除收款、换汇等费用。买家付款不会自动补充采购余额，连接汇率仅用于计价。

**Reconciliation.** A final, exact payment received before the deposit deadline credits the face amount. The supplier can sweep later. A 10 USDT deposit followed by one 2.50 USDT purchase leaves 7.50 USDT. The downstream buyer’s payment never replenishes that balance. If the purchase response is lost, reconcile the original reference before retrying with the same credentials, SKU and quantity.

## 查单、暂停和调价

- **已扣款但买家没拿到码。** 上游采购成功即交付，响应只含订单摘要。下游若停在「已接受」`accepted`，检查 `procurement:poll_status` 和 `procurement:sync_accepted`。用原授权和原 `order_id` 查单，重复查询取回原码。已交付单不能取消，不自动退款。
- **提交超时或失败。** 先按下游原单号核对流水。已成单但丢失响应时，沿用同一授权、下游单号、SKU 和数量重试，只返回原单，不重复扣款。改 SKU 或数量会冲突。未成单时先解决缺货或余额不足，确认仍需交付，再到「采购单管理」重试原单。不要换号、换授权重购或在结果不明时补发。
- **暂停与恢复。** 计划停供时先让下游下架，核清在途采购、取码、预存和余额。暂停店铺营业或下架商品后，授权有效的下游仍能查已交付订单。暂停分销授权会连同查单一起阻断，供货方仍可复查已有预存单。恢复原授权后先查清旧单，再恢复销售。
- **调价与重绑。** 先让下游下架并核清在途单，再修改供货价。商品 ID 和 SKU ID 由商品与供货价共同决定。换价后原 ID 停售，按新报价重新导入或绑定。调回历史价格会复用当时的 ID。不要把在途单改绑到新价。
- **同步停售。** 下游[库存同步](https://github.com/dujiao-next/dujiao-next/blob/v1.6.2/internal/modules/catalog/mapping/application/sync.go#L538-L655)应带 `include_inactive=true`，接收下架、暂停营业或旧报价的 `is_active=false` 标记，及时停卖。零库存也要停接新单。上游恢复后重新同步，人工复核映射、限购、库存、余额及售价，再到下游商品页上架。

## 兼容接口速查

服务端统一使用 `/api/v1/upstream` 前缀。按独角[站点对接说明](https://dujiao-next.com/api/integration-guide)和 [Open API 签名规则](https://dujiao-next.com/api/integration-open-api)发送请求，签名路径不含查询参数，时钟误差不超过 60 秒。失败时检查 `ok=false` 和 `error_code`。凭据、签名和交付内容不得写入日志。

| 方法与路径 | 请求 | 返回与限制 |
| --- | --- | --- |
| `POST /ping` | 空正文 | `site_name`、`user_id`、`balance`、`currency=USDT` |
| `GET /categories` | 无参数 | `categories`，仅「自动发卡」 |
| `GET /products` | `page`、`page_size`、`category_id`、`updated_after`、`include_inactive` | `items`、`total`、`includes_inactive`。停售项只含 `id` 和 `is_active=false` |
| `GET /products/:id` | 数字商品 ID | `product` 的单个 SKU 与商品同 ID，含 `price_amount`、`stock_quantity` |
| `POST /orders` | JSON 含 `sku_id`、`quantity`、`downstream_order_no` | `order_id`、`order_no`、`amount`、`currency`、`status=delivered`。下游单号 1–64 字符，以英文字母或数字开头，其余可含下划线和连字符 |
| `GET /orders/:id` | 数字 `order_id` | `items` 和 `fulfillment.payload`，多件每行一码 |
| `POST /orders/:id/cancel` | 数字 `order_id`，空正文 | 已交付单返回 `409 cancel_not_allowed` |
