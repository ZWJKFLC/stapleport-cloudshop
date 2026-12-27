import { DatabaseSync } from 'node:sqlite'
export function database() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  const total = db.prepare('SELECT total_changes() AS count')
  function statement(query, params = []) {
    const result = () => {
      const before = total.get().count
      const stmt = db.prepare(query)
      const rows = stmt.all(...params)
      return { success: true, meta: { changes: total.get().count - before }, results: rows }
    }
    return {
      bind: (...args) => statement(query, args),
      result,
      async first(key) {
        const row = result().results[0]
        return key === undefined ? (row ?? null) : (row?.[key] ?? null)
      },
      async all() {
        return result()
      },
      async run() {
        return result()
      },
    }
  }
  return {
    prepare: statement,
    async batch(statements) {
      db.exec('BEGIN')
      try {
        const out = statements.map((s) => s.result())
        db.exec('COMMIT')
        return out
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close: () => db.close(),
  }
}
