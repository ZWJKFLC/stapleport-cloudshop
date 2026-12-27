import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

for (const site of ['store', 'admin']) {
  test(site + ' stylesheets load their imports before all CSS rules', () => {
    const root = new URL('../public/' + site + '/', import.meta.url)
    const seen = new Set()
    function check(name) {
      if (seen.has(name)) return
      seen.add(name)
      const path = new URL(name, root)
      const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').trim()
      let end = 0
      for (const match of css.matchAll(/@import\s+['"]\.\/([a-z0-9-]+\.css)['"]\s*;/g)) {
        assert.equal(css.slice(end, match.index).trim(), '', name + ' imports must come first')
        assert(existsSync(new URL(match[1], root)), match[1])
        check(match[1])
        end = match.index + match[0].length
      }
      assert(!css.slice(end).includes('@import'), name)
    }
    check('style.css')
    assert.deepEqual([...seen].sort(), readdirSync(root).filter((file) => file.endsWith('.css')).sort())
  })
}
