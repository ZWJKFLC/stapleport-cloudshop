# Two paid orders, four delivery requests

A shop loses the first response for each renewal **after** the billing service has written the grant. Both orders eventually read `delivered`. Query the billing ledger to find out how many months each buyer got.

This lab adds tests to [CloudShop v0.6.0](https://github.com/ZWJKFLC/stapleport-cloudshop/tree/431e25aa3a38a401a09a3f7b6f1c88bccc352947). It runs the shop code locally with simulated Collect and chain reads, a fake clock and a separate in-memory SQLite ledger. All buyers, payments and delivery responses are synthetic.

## Reproduce

Use the **full source tree that contains this directory**. The original release tag alone does not include these examples. From the root next to `package.json`, run the following commands. Tested with Node.js 24.24.0 and npm 11.21.3.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test examples/renewal-retry/two-orders.test.mjs
node --test examples/renewal-retry/comparison.test.mjs
```

Only the download and dependency installation need network access. The tests need no wallet, RPC endpoint or merchant credentials. A Node.js experimental SQLite warning is expected on some versions.

- [Six regression cases](two-orders.test.mjs) check one month per order across three read paths (`hosted`, `direct`, `delegated`) and both payment sequences.
- [Twelve comparison cases](comparison.test.mjs) repeat those six and run the same six against a deliberately incorrect receiver. Those controls pass **only when duplicate grants are observed**.
- [The shared scenario](scenario.mjs) checks the order addresses, the partial payment, each retry key and both buyers' grant counts. One database row grants one month in this model.

## Inspect the first retry

Both buyers order the same 49 USDT plan on simulated BSC. A places the first order. For the run below B pays in full first. Each pair lists A then B.

| Checkpoint | Received (USDT) | One row per order (months) | One row per request (months) |
| --- | --- | --- | --- |
| Created | 0 / 0 | 0 / 0 | 0 / 0 |
| B's first response lost | 48.99 / 49 | 0 / 1 | 0 / 1 |
| B retried | 48.99 / 49 | 0 / 1 | 0 / 2 |
| A tops up, first response lost | 49 / 49 | 1 / 1 | 1 / 2 |
| A retried | 49 / 49 | 1 / 1 | 2 / 2 |

[checkpoints.csv](checkpoints.csv) is a snapshot of the `ROW` diagnostics in the comparison run. It has 120 records (12 cases × 5 checkpoints × 2 buyers). Filter for `mode=hosted` and `first_payer=B` to check this table.

To see a failing assertion, in a scratch copy of `two-orders.test.mjs` in the same folder, set `deduplicate: false` and keep `expectedMonths: 1`. Run the copy with `node --test`. The first retry yields `[2, 0]` where the assertion expects `[1, 0]`. That assertion lists the first payer first, unlike the table above.

## Limits

This in-process receiver simulates lost replies by throwing after the insert. It skips HTTP authentication. See the [delivery contract](../../docs/digital-api.md) and [payment modes](../../docs/payment.md). A real receiver needs authenticated requests, scoped order keys, account and SKU checks, durable grants and a replayable result. A local uniqueness constraint cannot ensure the outcome of a separate external API call. Live settlement, crash recovery, overpayments and late payments are outside the experiment.

## 中文复现说明

下载包含本目录的整个源码包，在根目录执行上面三条命令。第一个测试检查每单只续一个月，第二个测试还会运行故意重复续费的对照组。模拟商户先写入权益，再丢失每单的首次响应。两组订单查询最终都返回 `delivered`，按订单去重时 A、B 各得 1 个月，每次请求都写入时各得 2 个月。表中始终按 A、B 排列，代码里的断言则按先付清者、后付清者排列。

实验使用真实店铺代码，模拟收款服务、链上读数和商户响应。安装依赖后可本地运行，无需钱包或真实付款。示例接收端仅用于进程内测试，不能直接作为线上交付接口。
