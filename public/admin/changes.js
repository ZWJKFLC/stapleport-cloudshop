import { api } from './api.js'
import { message, Problem, timestamp } from './values.js'
import {
  act, badge, banner, code, div, el, empty, fold, hint, label, link, panel, stack, titleBar,
} from './ui.js'

const areas = new Map([
  ['', '全部'],
  ['shop', '店铺'],
  ['catalog', '商品'],
  ['partners', '供货与分销'],
  ['promotion', '营销'],
])

const events = new Map([
  ['login', ['shop', '店主登录后台']],
  ['open', ['shop', '开设店铺']],
  ['settings', ['shop', '修改店铺信息']],
  ['resume', ['shop', '恢复营业']],
  ['pause', ['shop', '暂停营业']],
  ['treasury', ['shop', '更改收款地址']],
  ['payment', ['shop', '更改收款方案']],
  ['bot_link', ['shop', '绑定机器人店主']],
  ['bot_unlink', ['shop', '解绑机器人店主']],
  ['theme', ['shop', '更换店面主题']],
  ['product', ['catalog', '新增商品', 'p']],
  ['publish', ['catalog', '上架商品', 'p']],
  ['unpublish', ['catalog', '下架商品', 'p']],
  ['price', ['catalog', '调整零售价', 'p']],
  ['wholesale', ['catalog', '调整供货价', 'p']],
  ['cost', ['catalog', '调整本店成本', 'p']],
  ['stock_display', ['catalog', '更改前台库存展示', 'p']],
  ['supplier', ['partners', '接入供应商', 's']],
  ['dealer', ['partners', '新增分销商', 'd']],
  ['dealer_enable', ['partners', '启用分销商', 'd']],
  ['dealer_disable', ['partners', '停用分销商', 'd']],
  ['coupon', ['promotion', '新增优惠券']],
  ['coupon_enable', ['promotion', '启用优惠券']],
  ['coupon_disable', ['promotion', '停用优惠券']],
  ['sale', ['promotion', '调整限时活动', 'p']],
  ['loyalty', ['promotion', '修改会员规则']],
  ['referral', ['promotion', '修改推广渠道', 'r']],
])

function filters(selected) {
  return el(
    'nav',
    { class: 'filters-nav change-filters', 'aria-label': '筛选变更类别' },
    [...areas].map(([area, name]) => el('a', {
      href: '#team/changes' + (area ? '?area=' + area : ''),
      'aria-current': area === selected ? 'page' : null,
    }, name)),
  )
}

function changeRow(entry, selected, previous) {
  const [area, name, prefix] = events.get(entry?.event) ?? []
  if (!area || entry.area !== area || (selected && area !== selected)) throw new Problem('unavailable')
  const { id, at, target } = entry
  const date = new Date(at)
  if (
    !Number.isSafeInteger(id) || id < 1 || id >= previous ||
    !Number.isSafeInteger(at) || at < 1 || !Number.isFinite(date.getTime()) ||
    (target !== null && (
      !prefix || typeof target !== 'string' || !/^[psdr]_[a-f0-9]{32}$/.test(target) || target[0] !== prefix
    ))
  ) throw new Problem('unavailable')
  return el(
    'li',
    { class: 'record change-row' },
    badge(areas.get(area)),
    div('tight', label(name), target && code(target)),
    el('time', { class: 'muted', datetime: date.toISOString() },
      timestamp(at) + ':' + String(date.getSeconds()).padStart(2, '0')),
  )
}

export async function changesPage(ctx) {
  const back = link('返回员工权限', '#team', 'back')
  if (ctx.demo) return titleBar('店铺变更记录', '演示店不开放变更记录。', back)
  const selected = ctx.params?.get('area')
  const area = areas.has(selected) ? selected : ''
  const records = el('ol', { class: 'records change-list', 'aria-label': '店铺变更记录' })
  const actions = el('div', { class: 'stack change-actions', 'aria-live': 'polite' })
  let previous = Infinity
  async function load(cursor) {
    const params = new URLSearchParams()
    if (area) params.set('area', area)
    if (cursor) params.set('cursor', cursor)
    try {
      const { entries, next } = await api('/changes' + (params.size ? '?' + params : ''))
      if (
        !Array.isArray(entries) || entries.length > 30 ||
        (next !== null && (
          !entries.length || typeof next !== 'string' || !/^[1-9][0-9]{0,15}$/.test(next) ||
          !Number.isSafeInteger(Number(next)) || (cursor && Number(next) >= Number(cursor))
        ))
      ) throw new Problem('unavailable')
      const rows = entries.map((entry, i) => changeRow(entry, area, i ? entries[i - 1].id : previous))
      records.append(...rows)
      if (entries.length) previous = entries.at(-1).id
      if (!records.childElementCount) {
        actions.replaceChildren(empty('time', '暂无变更记录',
          area ? '此类别暂时没有记录。' : '启用后，店主登录和店铺变更会显示在这里。'))
        return
      }
      actions.replaceChildren(div(
        'spread',
        hint('已显示 ' + records.childElementCount + ' 条'),
        next && act('加载更多', 'down', () => load(next)),
      ))
    } catch (error) {
      actions.replaceChildren(
        banner(message(error), 'bad'),
        div('row end', act('重试', 'refresh', () => load(cursor))),
      )
    }
  }
  await load()
  return stack(
    titleBar('店铺变更记录', '本版起保留最近 1000 条，仅店主可见。', back),
    panel(
      div('spread', filters(area), hint('本地时间 · 从新到旧')),
      fold('记录范围与隐私', div('tight',
        hint('变更与记录在同一事务中保存。批量操作可能产生多条记录。'),
        hint('记录仅保存在本店，不向外发送，不含变更前后的值、IP 地址或密钥。'),
        hint('这里只列出部分操作，无法替代完整审计。员工操作请到「员工权限」查看。'),
      )),
      records,
      actions,
    ),
  )
}
