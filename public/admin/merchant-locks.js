import { api } from './api.js'
import { check, sweepGroup } from './sweep-tx.js'

export const merchantLocked = (item) => item?.merchantLocked !== undefined && item.merchantLocked !== false

export const merchantRoute = (marketId) =>
  'sweep?' + new URLSearchParams({ merchant: '1', ...(marketId && { marketId }) })

export async function checkManualOrders(entries, path) {
  const changed = '订单或归集状态已变化，请刷新后核对自动归集记录。'
  check(!entries.some(merchantLocked), changed)
  if (!entries.some((item) => item.merchantLocked === false)) return
  const { rows } = await api(path)
  check(Array.isArray(rows), changed)
  const current = entries.map(({ id }) => {
    const matches = rows.filter((item) => item?.id === id)
    check(matches.length === 1 && matches[0].merchantLocked === false, changed)
    return matches[0]
  })
  const before = sweepGroup(entries)
  const after = sweepGroup(current)
  check(before.market === after.market && before.hub === after.hub && before.data === after.data &&
    before.entries.every((entry, i) =>
      entry.address === after.entries[i].address && entry.balance === after.entries[i].balance &&
      entry.swept === after.entries[i].swept && entries[i].channel === current[i].channel &&
      entries[i].paymentMode === current[i].paymentMode,
    ), changed)
}
