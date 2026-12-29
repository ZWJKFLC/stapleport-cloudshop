import test from 'node:test'
import { replay } from './scenario.mjs'

for (const mode of ['hosted', 'direct', 'delegated']) {
  for (const first of ['B', 'A']) {
    test(`${mode} / ${first} pays first / one month per order`, async t => {
      await replay(t, { mode, first, deduplicate: true, expectedMonths: 1 })
    })
  }
}
