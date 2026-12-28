import { HUB, SweepError, address, asHash, check, sweepGroup } from './sweep-tx.js'
import { previewSweep } from './sweep-wallet.js'
import { chainTag } from './sweep-markets.js'

const KEY = 'cloudshop.sweep.bsc.pending.v1'
const conflict = '本机有另一笔归集待确认。请先核对钱包记录，刷新后查看。'
const storageError = '无法读取或保存本机归集记录，请先核对钱包历史并检查浏览器存储。'
let busy = false

export function pendingSweep(storage) {
  try {
    const raw = storage.getItem(KEY)
    if (raw == null) return null
    check(raw.length <= 16384)
    const item = JSON.parse(raw)
    check(Number.isSafeInteger(item.at) && /^[0-9a-f-]{36}$/.test(item.key))
    const { entries, market, hub } = sweepGroup(item.entries)
    check(!Object.hasOwn(item, 'marketId') || item.marketId === market.id)
    check(hub === HUB ? !Object.hasOwn(item, 'selfHub') : item.selfHub === hub)
    return {
      key: item.key,
      at: item.at,
      from: address(item.from),
      marketId: market.id,
      ...(hub !== HUB && { selfHub: hub }),
      entries,
      hash: item.hash === null ? null : asHash(item.hash),
    }
  } catch {
    throw new SweepError(storageError)
  }
}

const matches = (stored, item) => stored && stored.key === item.key && stored.marketId === item.marketId &&
  stored.selfHub === item.selfHub

function save(storage, item) {
  try {
    storage.setItem(KEY, JSON.stringify(item))
    const stored = pendingSweep(storage)
    check(matches(stored, item) && stored.hash === item.hash)
  } catch {
    throw new SweepError(storageError)
  }
}

async function exclusive(locks, action) {
  check(!busy, conflict)
  busy = true
  try {
    if (!locks?.request) return await action()
    return await locks.request(KEY, { ifAvailable: true }, async (lock) => {
      check(lock, conflict)
      return action()
    })
  } finally {
    busy = false
  }
}

function clear(storage, item) {
  const stored = pendingSweep(storage)
  check(matches(stored, item) && stored.hash === item.hash, conflict)
  try {
    storage.removeItem(KEY)
    check(!pendingSweep(storage))
  } catch {
    throw new SweepError(storageError)
  }
}

export function forgetSweep(storage, item, locks = globalThis.navigator?.locks) {
  return exclusive(locks, () => clear(storage, item))
}

async function confirmPlan(preview, approve, active) {
  const { provider } = preview
  const events = ['chainChanged', 'accountsChanged', 'disconnect']
  const listen = typeof provider.on === 'function' && typeof provider.removeListener === 'function'
  let drift = false
  const mark = () => {
    drift = true
  }
  const verify = () => check(!drift && active(), '页面或钱包已变动，请重新预览。')
  try {
    verify()
    if (listen) for (const event of events) provider.on(event, mark)
    if ((await approve(preview)) !== true) return null
    verify()
    const result = await previewSweep(provider, preview.group.entries, preview)
    verify()
    return result
  } finally {
    if (listen) for (const event of events) provider.removeListener(event, mark)
  }
}

export function sendSweep(preview, { storage, approve, active, locks = globalThis.navigator?.locks }) {
  return exclusive(locks, async () => {
    check(!pendingSweep(storage), conflict)
    const verified = await confirmPlan(preview, approve, active)
    if (!verified) return null
    check(!pendingSweep(storage), conflict)
    const { provider, group, from } = verified
    const item = {
      key: crypto.randomUUID(),
      at: Date.now(),
      from,
      marketId: group.market.id,
      ...(group.hub !== HUB && { selfHub: group.hub }),
      entries: group.entries,
      hash: null,
    }
    save(storage, item)
    let hash
    try {
      const transaction = { ...verified.transaction, chainId: chainTag(group.market) }
      hash = await provider.request({ method: 'eth_sendTransaction', params: [transaction] })
    } catch (error) {
      if (error?.code === 4001) {
        clear(storage, item)
        throw new SweepError('已在钱包中取消交易。')
      }
      return item
    }
    try {
      item.hash = asHash(hash)
      check(matches(pendingSweep(storage), item), conflict)
      save(storage, item)
    } catch {
      return { ...item, unrecorded: true }
    }
    return item
  })
}
