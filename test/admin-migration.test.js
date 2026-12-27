import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MigrationFault,
  migrationPreview,
  migrationTask,
  parseMigration,
  readMigrationFile,
} from '../public/admin/migration.js'
import { Problem } from '../public/admin/values.js'
import { merchant, store } from './shop-fixture.js'

const header = 'sku,name,category,description,price,code'
const csv = (...rows) => [header, ...rows].join('\n') + '\n'
const row = (i, sku = 'Paper.A_01') => [sku, '练习册', '', '', '5.2500', 'DEMO-NOT-REDEEMABLE-' + i].join(',')
const sample = (n) => csv(...Array.from({ length: n }, (_, i) => row(i)))
const failed = (text, line, pattern) =>
  assert.throws(
    () => parseMigration(text),
    (error) => {
      assert.ok(error instanceof MigrationFault)
      assert.equal(error.line, line)
      assert.match(error.message, pattern)
      assert.doesNotMatch(error.message, /DEMO-NOT-REDEEMABLE/)
      return true
    },
  )

test('BOM, escaped CSV quotes and multiline descriptions preserve physical row numbers and SKU case', () => {
  const sheet =
    '\ufeff' +
    csv(
      'Paper.A_01,"练习, ""册""",图书,"第一行\n第二行",5.2500,"DEMO-NOT-REDEEMABLE-1,2"',
      row(2, 'paper.a_01'),
      'Paper.A_01,"练习, ""册""",图书,"第一行\n第二行",5.25,"DEMO-NOT-REDEEMABLE-3"',
    ).replaceAll('\n', '\r\n')
  const groups = parseMigration(sheet)
  assert.deepEqual(groups[0], {
    sku: 'Paper.A_01',
    name: '练习, "册"',
    category: '图书',
    description: '第一行\n第二行',
    price: '5.25',
    codes: ['DEMO-NOT-REDEEMABLE-1,2', 'DEMO-NOT-REDEEMABLE-3'],
    lines: [2, 5],
  })
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[1].lines, [4])
  assert.equal(groups[1].sku, 'paper.a_01')
  assert.equal(groups[1].category, '')
  assert.equal(groups[1].description, '')
})

test('only valid UTF-8 CSV and TSV files are read with explicit headers and exact decimal pricing', async () => {
  const data =
    'price\tcode\tname\tcategory\tsku\tdescription\r\n1.000001\tDEMO-NOT-REDEEMABLE\t演示, 练习册\t\tA\t'
  const [parsed] = await readMigrationFile(new File(['\ufeff', data], 'sample.TSV'))
  assert.deepEqual([parsed.sku, parsed.name, parsed.price], ['A', '演示, 练习册', '1.000001'])
  assert.equal((await readMigrationFile(new File([sample(1)], 'sample.csv')))[0].price, '5.25')
  for (const file of [
    new File([data], 'sample.csv'),
    new File([data], 'sample.xlsx'),
    new File([new Uint8Array([0xc3, 0xff])], 'sample.tsv'),
  ]) {
    await assert.rejects(readMigrationFile(file), MigrationFault)
  }
  await assert.rejects(
    readMigrationFile({
      name: 'sample.csv',
      size: 2 * 1024 * 1024 + 1,
      arrayBuffer() {
        assert.fail('oversized file read')
      },
    }),
    /2 MiB/,
  )
})

test('unknown or sold fields, invalid quotation, missing values and extra cells never produce a partial list', () => {
  for (const heading of [
    '',
    'SKU,name,category,description,price,code',
    header.replace('description', 'status'),
    header + ',sold',
    header.replace('code', 'price'),
    row(1),
  ]) {
    failed(heading + '\n' + row(0), 1, /表头/)
  }
  failed(csv(), 2, /只有表头/)
  failed(csv(row(1), '', row(2)), 3, /6 列/)
  failed(csv(row(1) + ',sold'), 2, /6 列/)
  failed(csv('A,"示例,图书,,5,DEMO-NOT-REDEEMABLE'), 2, /双引号/)
  failed(csv('A,"示例"外,图书,,5,DEMO-NOT-REDEEMABLE'), 2, /双引号/)
  failed(csv('A,示"例,图书,,5,DEMO-NOT-REDEEMABLE'), 2, /双引号/)
  failed(csv('A,示例,图书,"第一行\n第二行",5,DEMO-NOT-REDEEMABLE', row(1, 'B/2')), 4, /sku/)
})

test('non-USDT price strings, control characters, status placeholders and ambiguous codes are rejected without echoing cell contents', () => {
  for (const price of [
    '0',
    '0.999999',
    '2元',
    '$2',
    'USDT 1',
    '12 CNY',
    '1e3',
    '01',
    '1.0000001',
    '1000000.000001',
  ]) {
    failed(csv(row(1).replace('5.2500', price)), 2, /USDT/)
  }
  for (const sku of ['', 'A B', ' A', '中文', 'A/'.repeat(2), 'A'.repeat(49)])
    failed(csv(row(1, sku)), 2, /sku/)
  for (const value of [
    '',
    '已售',
    '已发货',
    '已兑换',
    'Sold',
    'SOLD_OUT',
    'null',
    'a ',
    '"a\nb"',
    'ü'.repeat(501),
  ]) {
    failed(csv('A,示例,,,1,' + value), 2, /code/)
  }
  for (const char of ['\0', '\t', '\u202e', '\u2069', '\udc00']) failed(csv(row(1) + char), 2, /无效字符/)
  failed(csv(row(0).replace('练习册', ' ')), 2, /name/)
  failed(csv(row(1).replace('练习册', 'a'.repeat(81))), 2, /name/)
  failed(csv(row(1).replace(',,,', ',' + 'a'.repeat(33) + ',,')), 2, /category/)
  failed(csv(row(1).replace(',,,', ',,' + 'a'.repeat(801) + ',')), 2, /800/)
})

test('duplicate lines, cross-SKU cards and inconsistent metadata report both input lines', () => {
  failed(csv(row(0), row(1), row(0)), 4, /第 2 行卡密重复/)
  failed(csv(row(0), row(0, 'B')), 3, /第 2 行.*不同 SKU/)
  for (const changed of [
    row(1).replace('练习册', '新名称'),
    row(1).replace(',,,', ',其他,,'),
    row(1).replace(',,,', ',,新说明,'),
    row(1).replace('5.2500', '5.26'),
  ]) {
    failed(csv(row(0), changed), 3, /第 2 行.*不一致/)
  }
})

test('a card pasted into a product field or its own description line is caught before preview', () => {
  const card = 'DEMO-NOT-REDEEMABLE-1'
  for (const metadata of [
    card + ',名称,,',
    'Item,' + card + ',,',
    'Item,名称,' + card + ',',
    'Item,名称,,"说明\n  ' + card + '\n第二段"',
  ]) {
    failed(csv(metadata + ',1,DEMO-NOT-REDEEMABLE-2', row(1)), 2, /卡密只能填入/)
  }
})

test('UTF-8 bytes, inventory rows and distinct SKU limits are enforced independently', () => {
  const groups = parseMigration(sample(2000))
  assert.equal(groups[0].codes.length, 2000)
  failed(sample(2001), 2002, /2,000/)
  const products = Array.from({ length: 201 }, (_, i) => row(i, 'ITEM-' + i))
  assert.equal(parseMigration(csv(...products.slice(0, 200))).length, 200)
  failed(csv(...products), 202, /200 个 SKU/)
  failed('汉'.repeat(700000), null, /2 MiB/)
})

test('preview exposes no card values and blocks conflicts and store capacity before posting', async () => {
  const groups = parseMigration(csv(row(1), row(2), row(3, 'B')))
  const existing = {
    id: 'p_a',
    migrationSku: 'Paper.A_01',
    source: 'local',
    active: true,
    name: '练习册',
    category: '',
    description: '',
    price: '5.25',
  }
  const preview = migrationPreview(groups, [existing])
  assert.deepEqual([preview.created, preview.total, preview.available], [1, 3, 199])
  assert.deepEqual(
    preview.items.map((item) => [item.count, item.active, item.conflict]),
    [
      [2, true, false],
      [1, false, false],
    ],
  )
  assert.doesNotMatch(JSON.stringify(preview), /DEMO-NOT-REDEEMABLE|"codes"/)
  const conflict = migrationPreview(groups, [{ ...existing, price: '5.26' }])
  const full = migrationPreview(groups, [
    existing,
    ...Array.from({ length: 199 }, () => ({ source: 'peer' })),
  ])
  for (const [plan, code] of [
    [conflict, 'conflict'],
    [full, 'shop_limit'],
  ]) {
    await assert.rejects(migrationTask(groups, plan, () => assert.fail('invalid preview posted')).run(), {
      code,
    })
  }
})

test('interruption only resubmits unconfirmed rows, never a parallel request, an extra column or a completed task', async () => {
  const groups = parseMigration(sample(52))
  const plan = migrationPreview(groups, [])
  const sent = []
  const task = migrationTask(groups, plan, async (payload) => {
    sent.push(payload)
    if (sent.length === 2) throw new Problem('rate_limited', 429)
    return { ok: true, id: 'p_a', created: sent.length === 1, added: payload.codes.length - 1 }
  })
  const first = task.run()
  await assert.rejects(task.run(), { code: 'file_pending' })
  await assert.rejects(first, { code: 'rate_limited' })
  assert.deepEqual([task.progress().line, task.progress().processed], [27, 25])
  const receipt = await task.run()
  assert.deepEqual(receipt, {
    ids: ['p_a'],
    processed: 52,
    added: 49,
    created: 1,
    line: undefined,
    uncertain: false,
  })
  assert.deepEqual(await task.run(), receipt)
  assert.deepEqual(
    sent.map((body) => body.codes.length),
    [25, 25, 25, 2],
  )
  assert.deepEqual(sent[1], sent[2])
  for (const body of sent)
    assert.deepEqual(Object.keys(body).sort(), ['category', 'codes', 'description', 'name', 'price', 'sku'])
  assert.doesNotMatch(JSON.stringify(receipt), /DEMO-NOT-REDEEMABLE/)
})

test('invalid or inconsistent acknowledgements halt the batch and preserve its first input line', async () => {
  const groups = parseMigration(sample(26))
  for (const invalid of [
    { ok: false },
    { added: 2 },
    { added: -1 },
    { added: '1' },
    { id: 'p_b' },
    { created: true },
    { created: undefined },
  ]) {
    const task = migrationTask(groups, migrationPreview(groups, []), async (body) => ({
      ok: true,
      id: 'p_a',
      added: body.codes.length,
      created: body.codes.length === 25,
      ...(body.codes.length === 1 && invalid),
    }))
    await assert.rejects(task.run(), { code: 'uncertain' })
    assert.deepEqual(
      [task.progress().line, task.progress().processed, task.progress().uncertain],
      [27, 25, true],
    )
  }
})

test('Worker and SQLite accept the browser batches, including replay of a committed request that lost its response', async (t) => {
  const shop = await store(t)
  await shop.open(merchant())
  const groups = parseMigration(csv(...Array.from({ length: 26 }, (_, i) => row(i)), row(26, 'Second')))
  const send = (payload) => shop.admin('migration', payload)
  const preview = async () => migrationPreview(groups, (await shop.dash()).products)
  let lost = false
  const task = migrationTask(groups, await preview(), async (body) => {
    const result = await send(body)
    if (lost) return result
    lost = true
    throw new Problem('uncertain')
  })
  await assert.rejects(task.run(), { code: 'uncertain' })
  const recovered = await task.run()
  assert.deepEqual([recovered.processed, recovered.added, recovered.uncertain], [27, 2, true])
  const products = (await shop.dash()).products
  assert.equal(products.length, 2)
  assert.equal(
    products.every((p) => !p.active && p.source === 'local'),
    true,
  )
  assert.equal(products.find((p) => p.migrationSku === 'Paper.A_01').stock, 26)
  const repeated = await migrationTask(groups, await preview(), send).run()
  assert.deepEqual([repeated.created, repeated.added, repeated.processed], [0, 0, 27])
  assert.deepEqual((await shop.data('/api/shop')).products, [])
})
