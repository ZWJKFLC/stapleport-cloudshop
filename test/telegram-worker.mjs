import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bundle, runtime } from './runtime.js'
import { fakeTelegram, linkBot } from './telegram-fixture.js'
import { error, local, merchant } from './shop-fixture.js'

const tg = fakeTelegram()
const script = process.argv[2] ? readFileSync(process.argv[2], 'utf-8') : bundle()
const worker = await runtime(script, { telegramToken: tg.token, outboundService: tg.fetch })
try {
  await worker.login()
  const status = () => worker.admin('telegram').then((r) => r.telegram.stage)
  assert.equal(await status(), 'idle')
  assert.equal((await linkBot(worker, tg)).menuReady, true)
  assert.equal(tg.edits.length, 1)
  const command = tg.message('/start openstore')
  const webhook = tg.hook
  assert.equal((await worker.send(tg.post(command))).status, 200)
  assert.equal((await worker.send(tg.post(command))).status, 200)
  assert.equal(tg.messages.length, 2)
  assert.deepEqual(tg.edits[0].reply_markup, tg.messages[1].reply_markup)
  assert.deepEqual(
    tg.messages[1].reply_markup.inline_keyboard[0].map((button) => button.url),
    ['stock', 'supplier'].map((source) => worker.origin + '/admin#setup?source=' + source),
  )
  const created = await worker.admin('shop', merchant({ firstProduct: local() }))
  assert.equal(created.added, 1)
  const query = tg.callback('stock')
  const response = await worker.send(tg.post(query))
  assert.deepEqual(await response.json(), {
    method: 'answerCallbackQuery',
    callback_query_id: query.callback_query.id,
  })
  assert.match(tg.messages.at(-1).text, /有货 1 款/)
  await worker.tick()
  const result = (await worker.admin('telegram/disconnect', { key: worker.key })).telegram
  assert.equal(result.webhookRemoved, true)
  assert.equal(tg.hook, null)
  assert.equal(await status(), 'idle')
  await error(worker.send(tg.post(tg.message('/start'), webhook)), 403, 'forbidden')
  assert.equal((await worker.dash()).products[0].stock, 1)
  assert.deepEqual(worker.unexpected, [])
  console.log(
    'Telegram with workerd and D1 passed: private pairing, new store, stock, replay and disconnect.',
  )
} catch (error) {
  throw worker.unexpected[0] ?? error
} finally {
  await worker.close()
}
