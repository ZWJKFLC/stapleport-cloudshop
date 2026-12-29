# 付款核实后调用交付 API

适合已经有授权、开通或定制服务的店主。每笔订单购买一份。CloudShop 核实收款后，用下单时保存的商品编号和买家回答请求店主指定的服务。服务返回文字结果，买家凭原订单查看。查单和交付期限均从下单起算 7 天。

**接收端必须按订单号去重。** 服务成功发货后，网络仍可能中断。CloudShop 会重发同一笔请求。上架前先用[接收端示例](#接收端示例)验证重复请求只返回原结果。

## 配置商店

1. 在商店 Worker 配置一个 `SHOP_FULFILLMENT_URL`，例如 `https://fulfill.example.com/v1/issue`。替换为自己控制的公开 HTTPS 服务。只用默认端口 443，地址不能含用户信息、查询参数、片段、IP 地址或密钥。服务须直接响应，禁止重定向。域名格式检查无法验证服务归属，请自行核对域名、DNS 和接收方。
2. 为本店生成一份独立随机密钥，例如用密码管理器生成 32 字节随机数的 64 位十六进制文本。将同一段文本分别保存为商店和接收端的 Worker Secret `SHOP_FULFILLMENT_SECRET`。支持 32–128 个英文字母、数字、下划线和连字符，至少 8 种不同字符。不要沿用 `SHOP_KEY`、管理钥匙或其他服务的 Token，不要填在商品资料中。
3. 配置生效后在「商品库存」添加 API 交付商品。每个商品填一个 `apiSku`，例如 `book:v1`。编号区分大小写，长度 1–80，首位为英文字母或数字，其余可用英文字母、数字、`.`、`_`、`:` 和 `-`。所有 API 商品共用上述接收地址。
4. 需要买家提供信息时，按[买家需求](retail.md#人工交付与售后)设置单个问题或自定义表单。提前在商品说明中告知用途和接收方。只收集履约所需信息，切勿索要密码、验证码、私钥或助记词。

下单时会固定 SKU、表单和接收配置的指纹。改商品不改变旧单。**换地址或换密钥前，先下架并核对所有未完结订单，包括待付款的订单。** 更换后为新单重新保存对应商品。旧单不会改发到新地址或使用新密钥。误改时可恢复原本可信的配置，核对后重试。若原密钥已泄露，切勿为重试而恢复它，请通过售后核对原单。

## 请求契约

商店发送 `POST`，正文是 UTF-8 编码的 `application/json`。接收端需先验签，再解析 JSON。

| 请求头 | 取值 |
| --- | --- |
| `Idempotency-Key` | 等于正文的 `orderId`。首次发送、自动重试和店主重试均相同 |
| `X-CloudShop-Timestamp` | 本次发送的 Unix 时间戳，单位为秒 |
| `X-CloudShop-Signature` | `v1=` 加 HMAC-SHA256 的小写十六进制结果 |

验签时用密钥文本本身的 UTF-8 字节。按顺序拼接时间戳、英文句点、幂等键、英文句点和**未经改写的原始请求体**，即 `timestamp + "." + orderId + "." + rawBody`。不要解码十六进制密钥，也不要重新序列化正文。建议限制时钟偏差不超过 5 分钟。校验时间戳不能替代订单去重。

```json
{"orderId":"o_0189abcdef0123456789abcdef012345","sku":"book:v1","quantity":1,"amount":"5.25","currency":"USDT","chainId":56,"answer":"简体中文"}
```

- `amount` 是折后应付的十进制字符串，最多 6 位小数。`currency`、`chainId` 来自该单原收款选项。例如 Base USDC 对应 `"USDC"`、`8453`。后续追加付款不增加购买数量。接收端可按 SKU 校验售价、币种和网络，请同时考虑活动与优惠。
- 无问题时省略回答。单个问题使用 `answer` 字符串。表单使用有序的 `answers` 数组，例如 `[{"label":"语言","value":"英文"},{"label":"备注","value":""}]`。把回答当作不可信的普通文本处理。
- 请求不含买家查单凭证、IP、店铺密钥、支付地址、交易哈希或工单内容。

服务须在 **10 秒**内返回 HTTP `200`、`Content-Type: application/json` 和 UTF-8 正文。响应体最多 16 KiB，只含以下两个字段。`orderId` 必须与原单相同。`content` 是交给买家的纯文本，去除首尾空白后长度为 1–2,000 个 UTF-16 码元。不要返回日志、内部错误或调试信息。

```json
{"orderId":"o_0189abcdef0123456789abcdef012345","content":"演示交付编号 71fd41b9"}
```

## 失败与恢复

| `apiStatus` | 店主操作 |
| --- | --- |
| `pending` | 付款已核实，等待首次请求 |
| `retrying` | 正在请求或等待重试。检查后台任务是否正常运行 |
| `attention` | 已暂停。先到接收端按订单号核对是否已经履约，再决定是否重试 |
| `delivered` | 原订单已可查看结果，不能再次交付 |

网络故障、超时、HTTP `408`、`429` 或 `5xx` 时，自动尝试总计最多 5 次。各次失败后最早分别间隔 1、5、15、60 分钟重试。后台任务繁忙时可能更晚。自动处理中断时，60 秒的任务占用到期后可由后台接手。店主发起的重试中断后，需再次核对后操作。订单号不符、响应无效、其他非成功状态或配置变更都会暂停。付款核实和资金归集记录保留。

店主在订单详情核对接收端记录，用管理钥匙确认重试。对应接口为 `POST /api/admin/orders/{id}/retry-api`，需店主会话和 JSON `{"key":"管理钥匙"}`。仅允许重试 `attention` 中尚在期限内的订单，每次确认发起一次尝试。接口返回的 `apiStatus` 表示处理结果，`apiAttempts` 表示累计尝试次数，`apiNext` 是下次可处理时间的毫秒时间戳或 `null`。请以 `delivered` 确认交付。

| `apiIssue` | 核对项 |
| --- | --- |
| `configuration` | 原接收地址、密钥是否被修改或缺失 |
| `unavailable`、`retry_limit` | 接收端、网络或本地保存异常，按原订单号查询履约记录 |
| `rejected`、`invalid_response` | 服务是否拒绝请求，返回值与响应头是否符合契约 |
| `invalid_order`、`expired` | 订单数据或时限异常。到期后通过售后处理 |

## 接收端示例

下面是一个独立的 Cloudflare Worker。它只为 `book:v1`、BSC USDT、`5.25` 的订单生成演示编号。每店单独使用一个接收端和 D1 数据库。将该库绑定为 `DELIVERIES`，设置与商店一致的 Secret `SHOP_FULFILLMENT_SECRET`，在接收端数据库执行一次建表语句。

```sql
CREATE TABLE IF NOT EXISTS api_receipts (
  order_id TEXT PRIMARY KEY,
  body_tag TEXT NOT NULL,
  receipt TEXT NOT NULL UNIQUE
)
```

把以下代码作为接收端 Worker 的模块入口。示例在数据库内原子登记演示编号，重复请求读取同一个编号。保存的是正文认证码，不保存买家回答原文。

```js
const utf8 = new TextEncoder()
const reply = (status, data = {}) => Response.json(data, {
  status, headers: { 'cache-control': 'private, no-store' },
})

async function readBody(request) {
  const reader = request.body?.getReader()
  if (!reader) throw new Error()
  const bytes = new Uint8Array(16_384)
  let used = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (used + value.length > bytes.length) {
      await reader.cancel()
      throw new Error()
    }
    bytes.set(value, used)
    used += value.length
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, used))
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/issue') return reply(404)
    if (!env.SHOP_FULFILLMENT_SECRET || !env.DELIVERIES) return reply(503)
    const orderId = request.headers.get('Idempotency-Key')
    const stamp = request.headers.get('X-CloudShop-Timestamp')
    const signature = request.headers.get('X-CloudShop-Signature')
    if (!/^o_[a-f0-9]{32}$/.test(orderId) || !/^[0-9]{10}$/.test(stamp) ||
        !/^v1=[a-f0-9]{64}$/.test(signature) ||
        Math.abs(Math.floor(Date.now() / 1000) - Number(stamp)) > 300) return reply(401)
    let body, data, bodyTag
    try {
      body = await readBody(request)
      const key = await crypto.subtle.importKey('raw', utf8.encode(env.SHOP_FULFILLMENT_SECRET),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['verify', 'sign'])
      const mac = Uint8Array.from(signature.slice(3).match(/../g), pair => parseInt(pair, 16))
      const signed = utf8.encode(stamp + '.' + orderId + '.' + body)
      if (!await crypto.subtle.verify('HMAC', key, mac, signed)) return reply(401)
      data = JSON.parse(body)
      if (data.orderId !== orderId || data.sku !== 'book:v1' || data.quantity !== 1 ||
          data.chainId !== 56 || data.currency !== 'USDT' || data.amount !== '5.25') return reply(422)
      const digest = await crypto.subtle.sign('HMAC', key, utf8.encode('receipt.' + body))
      bodyTag = btoa(String.fromCharCode(...new Uint8Array(digest)))
    } catch {
      return reply(400)
    }
    const db = env.DELIVERIES
    try {
      const [, saved] = await db.batch([
        db.prepare('INSERT INTO api_receipts(order_id,body_tag,receipt) VALUES(?,?,?) ON CONFLICT(order_id) DO NOTHING')
          .bind(orderId, bodyTag, crypto.randomUUID()),
        db.prepare('SELECT body_tag,receipt FROM api_receipts WHERE order_id=?').bind(orderId),
      ])
      const row = saved.results[0]
      if (row.body_tag !== bodyTag) return reply(409)
      return reply(200, { orderId, content: '演示交付编号 ' + row.receipt })
    } catch {
      return reply(503)
    }
  },
}
```

本地可运行 `node --test test/digital-api.test.js`，测试会直接加载本页示例和 SQL，使用内存数据库与模拟请求，无需配置真实服务。

接入实际服务时，请替换示例的 SKU 和金额校验。发放权益和保存结果必须同一事务完成。若还要调用另一个系统，请将原幂等键传到底层，要求它能去重并查回原结果。只在调用后记录订单号，仍可能在进程中断时重复发货。按业务需要加密真实交付内容，并保护去重记录至少覆盖订单的整个重试与售后期。不要把请求体、响应、签名或密钥写入日志。

## English

Configure a single public HTTPS `SHOP_FULFILLMENT_URL` and an independent `SHOP_FULFILLMENT_SECRET` on the shop Worker. Use the same secret on the receiving service. Each API product has one SKU and optionally a question or form. Tell buyers how their answers will be used. The shop only sends the order ID, SKU, quantity, discounted amount, payment token, chain ID and any answers after payment confirmation.

Verify the timestamp and HMAC against the raw UTF-8 body before parsing. Use the order ID as the idempotency key. Replays must return the original result. The [sample receiver](#接收端示例) uses a separate D1 binding called `DELIVERIES` and issues a demo receipt for `book:v1` at 5.25 USDT on BSC. Adapt the product and price rules before use.

Return HTTP 200 JSON with only `orderId` and `content` within 10 seconds. The JSON must fit in 16 KiB and the nonempty delivery text in 2,000 UTF-16 code units. Temporary failures allow up to five automatic attempts. Check the receiver’s records before a manual retry. Access and retries end seven days after checkout. A URL or secret change pauses delivery for earlier orders. Reconcile outstanding orders before changing either setting.

[店铺经营](retail.md) · [接口契约](api.md) · [开店首页](../README.md)
