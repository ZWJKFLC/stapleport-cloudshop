import assert from 'node:assert/strict'
import test from 'node:test'
import { parseDujiao, readDujiaoFile } from '../public/admin/dujiao-file.js'
import { MigrationFault, migrationPreview, migrationTask, parseMigration } from '../public/admin/migration.js'
import { merchant, store } from './shop-fixture.js'

const headers = 'id,secret,status,product_id,sku_id,order_id,batch_id,created_at'
const row = (id, status = 'available', order = '', sku = '3', code = 'PRIVATE-' + id, product = '8') =>
  [id, code, status, product, sku, order, '177', '2026-12-02T12:34:56+08:00'].join(',')
const sheet = (...lines) => '\ufeff' + [headers, ...lines].join('\r\n') + '\r\n'
const make = (data) => new File([data], 'export.CSV')
const entry = { sku: 'dj-8-3', name: '授权书', price: '1.200000' }

test('native CSV retains only available unassigned codes, never exposes content in the mapping summary', async () => {
  const csv = sheet(
    row(1, 'available', '', '3', '"000,1""23"'), row(2, 'reserved', '842'),
    row(3, 'used', '843'), row(4, 'shipped'), row(5, 'available', '844'),
    row(6, 'available', '', 0), row(7), row(8, ' available'), row(9, 'available', '0'),
  )
  assert.throws(() => parseMigration(csv), MigrationFault)
  const parsed = await readDujiaoFile(make(csv))
  assert.deepEqual(parsed.counts, { total: 9, available: 3, reserved: 1, used: 1, linked: 2, unknown: 2 })
  assert.deepEqual(parsed.groups, [
    { productId: '8', skuId: '3', sku: 'dj-8-3', count: 2 },
    { productId: '8', skuId: '0', sku: 'dj-8-0', count: 1 },
  ])
  for (const value of ['PRIVATE', '842', '844', '177', '2026-', '000,1']) assert(!JSON.stringify(parsed).includes(value))
  const [first, second] = parsed.toMigration([entry, { ...entry, sku: 'ebook.EPub', name: '电子书' }])
  assert.deepEqual(first, { ...entry, price: '1.2', category: '', description: '', codes: ['000,1"23', 'PRIVATE-7'], lines: [2, 8] })
  assert.deepEqual(second.codes, ['PRIVATE-6'])
  assert.equal(second.sku, 'ebook.EPub')
  assert.deepEqual(parseDujiao(sheet(row(1, 'reserved'), row(2, 'used'))).groups, [])
})

test('missing or extra headers, damaged CSV, duplicates even across statuses and illegal identifiers stop migration', async () => {
  const card = row(1)
  for (const raw of [
    '', headers, 'id,secret,created_at\n1,PRIVATE,example', sheet(card).replace('order_id', 'name'),
    sheet(card).replace('status', 'secret'), sheet(card).replace('id,secret', 'id,extra,secret'),
    sheet(card + ',extra'), sheet(card.slice(0, 10)), sheet('1,"PRIVATE-'),
    sheet(card, row(1, 'used', '72', 3, 'other')), sheet(card, row(2, 'used', '72', 4, 'PRIVATE-1')),
    sheet(card, row(2, 'reserved', '72', 4, ' PRIVATE-1 ')), sheet(row('0')), sheet(row(2, 'available', '', 'id')),
    sheet(row(1, 'available', '', '3', 'PRIVATE', '08')), sheet(row(1, 'available', '', '3', 'PRIVATE ')),
    sheet(row(1, 'available', '', '3', '"PRIV\nATE"')), sheet(row(1, 'available', '', '3', 'x'.repeat(501))),
  ]) assert.throws(() => parseDujiao(raw), (error) => error instanceof MigrationFault && !error.message.includes('PRIVATE'))
  await assert.rejects(readDujiaoFile(new File([sheet(card)], 'inventory.txt')), MigrationFault)
  await assert.rejects(readDujiaoFile(make(new Uint8Array([0xff, 0x00]))), MigrationFault)
  await assert.rejects(readDujiaoFile(make('a'.repeat(2097153))), MigrationFault)
  const reverse = [headers, card].map((line) => line.split(',').reverse().join(',')).join('\n')
  assert.equal(parseDujiao(reverse).counts.available, 1)
})

test('a merchant must choose a distinct SKU, public name and explicit USDT price per group, with no card in public fields', () => {
  const parsed = parseDujiao(sheet(row(1), row(2, 'used'), row(3, 'available', '', '4')))
  const other = { ...entry, sku: 'other' }
  for (const data of [
    [], [entry], [entry, entry], [entry, null], [entry, { ...other, sku: 'invalid SKU' }],
    [entry, { ...other, name: 'PRIVATE-1' }], [entry, { ...other, description: 'info\nPRIVATE-2' }],
    [entry, { ...other, price: '' }], [entry, { ...other, price: '3CNY' }],
    [entry, { ...other, category: '\t' }], [entry, { ...other, description: 'a'.repeat(801) }],
  ]) assert.throws(() => parsed.toMigration(data), MigrationFault)
  assert.deepEqual(parsed.toMigration([entry, other]).map((g) => g.codes), [['PRIVATE-1'], ['PRIVATE-3']])
})

test('limits count excluded rows, preserve uint64 IDs and apply the 200-item ceiling after filtering', () => {
  const big = '18446744073709551615'
  const id = parseDujiao(sheet(row(big, 'available', '', big, 'a', big))).groups[0].sku
  assert.equal(id, 'dj-' + big + '-' + big)
  const rows = Array.from({ length: 2000 }, (_, i) => row(i + 1, i < 200 ? 'available' : 'reserved', '', i))
  assert.equal(parseDujiao(sheet(...rows)).groups.length, 200)
  assert.throws(() => parseDujiao(sheet(...rows, row(2001))), /2,000/)
  rows[200] = row(201, 'available', '', 200)
  assert.throws(() => parseDujiao(sheet(...rows)), /200 个/)
})

test('native upload reaches the same resumable six-field import in 25-code batches, no upstream fields or sold code', async (t) => {
  const s = await store(t)
  await s.open(merchant())
  const rows = Array.from({ length: 27 }, (_, i) => row(i + 1))
  const parsed = parseDujiao(sheet(...rows, row(77, 'used', '555'), row(88, 'reserved')))
  const groups = parsed.toMigration([entry])
  const posted = []
  const save = (payload) => {
    posted.push(payload)
    return s.admin('migration', payload)
  }
  const commit = async () => migrationTask(groups, migrationPreview(groups, (await s.dash()).products), save).run()
  assert.equal((await commit()).added, 27)
  assert.equal((await commit()).added, 0)
  assert.deepEqual(posted.map((p) => p.codes.length), [25, 2, 25, 2])
  for (const payload of posted)
    assert.deepEqual(Object.keys(payload).sort(), ['category', 'codes', 'description', 'name', 'price', 'sku'])
  for (const value of ['PRIVATE-77', 'PRIVATE-88', '555', '177', '2026-', 'used', 'reserved']) {
    assert(!JSON.stringify(posted).includes(value))
  }
  const [item] = (await s.dash()).products
  assert.deepEqual([item.active, item.price, item.stock], [false, '1.2', 27])
})
