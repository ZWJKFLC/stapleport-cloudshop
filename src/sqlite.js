export function sqlite(storage) {
  const { sql } = storage
  const execute = Symbol()
  const total = () => sql.exec('SELECT total_changes() AS n').one().n

  function prepare(query, values = []) {
    const rows = () => sql.exec(query, ...values).toArray()
    const result = () => {
      const before = total()
      const results = rows()
      return { success: true, results, meta: { changes: total() - before } }
    }
    const run = async () => result()
    return {
      bind: (...args) => prepare(query, args),
      async first(key) {
        const [row] = rows()
        if (!row) return null
        if (key === undefined) return row
        if (!Object.hasOwn(row, key)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${key})`)
        return row[key]
      },
      all: run,
      run,
      [execute]: result,
    }
  }

  return {
    prepare,
    async batch(statements) {
      return storage.transactionSync(() => statements.map((statement) => statement[execute]()))
    },
  }
}
