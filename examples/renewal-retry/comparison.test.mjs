import test from 'node:test'
import { replay } from './scenario.mjs'

for (const deduplicate of [true, false]) {
  const receiver = deduplicate ? 'order key' : 'always insert'
  const expectedMonths = deduplicate ? 1 : 2
  for (const mode of ['hosted', 'direct', 'delegated']) {
    for (const first of ['B', 'A']) {
      test(`${receiver} / ${mode} / ${first} pays first / ${expectedMonths} month(s) each`, async t => {
        const result = await replay(t, { mode, first, deduplicate, expectedMonths })
        t.diagnostic('ROW ' + JSON.stringify(result))
      })
    }
  }
}
