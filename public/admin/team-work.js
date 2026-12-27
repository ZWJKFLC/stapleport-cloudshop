import { message, required, timestamp } from './values.js'
import { teamApi, ticketFilters, ticketId, ticketQuery } from './team-api.js'
import {
  act, badge, banner, button, code, decision, div, el, empty, field, form, heading, hint, icon,
  label, link, panel, read, row, stack, submit, titleBar,
} from './ui.js'

const productName = (item) => item.name + (item.variant ? ' · ' + item.variant : '') + ' × ' + item.quantity
const expired = (ticket) => ticket.expired || Date.now() >= ticket.accessUntil
const ticketBadge = (ticket) =>
  badge(ticketFilters.get(ticket.ticketStatus), ticket.ticketStatus === 'open' ? 'amber' : '')

export function filterStock(products, query, filter) {
  const term = query.trim().toLowerCase()
  return products.filter((item) => {
    if (filter === 'empty' && item.stock !== 0) return false
    if (filter === 'available' && !(item.stock > 0)) return false
    if (filter === 'unset' && item.stock !== null) return false
    return [item.name, item.group, item.variant].some((s) => s?.toLowerCase().includes(term))
  })
}

function stockRow(product) {
  const count = product.stock === null
    ? badge('未设置')
    : el('strong', { class: product.stock === 0 ? 'warn-text' : 'team-available' }, product.stock)
  return div(
    'record team-item',
    div('tight', label(product.name), hint([product.group, product.variant].filter(Boolean).join(' · ') || '默认规格')),
    div('tight', hint('可用'), count),
    div('tight', hint('占用'), label(product.held)),
    div('tight', hint('已售'), label(product.sold)),
  )
}

export async function stockPage() {
  const products = await teamApi.stock()
  const title = titleBar('商品库存', '按商品和规格查看当前数量。', badge('只读', 'mint'))
  if (!products.length) return stack(title, panel(empty('box', '暂无商品', '店主添加商品后会显示在这里。')))
  const items = div('records')
  const count = el('small', { class: 'muted', role: 'status' })
  const search = el('input', {
    type: 'search', 'aria-label': '搜索商品或规格', placeholder: '搜索商品或规格',
    maxlength: 128, autocomplete: 'off', oninput: render,
  })
  const select = el(
    'select',
    { 'aria-label': '筛选库存', onchange: render },
    el('option', { value: 'all' }, '全部库存'),
    el('option', { value: 'empty' }, '已售罄'),
    el('option', { value: 'available' }, '有库存'),
    el('option', { value: 'unset' }, '未设置数量'),
  )
  function render() {
    const matches = filterStock(products, search.value, select.value)
    count.textContent = matches.length + ' / ' + products.length + ' 项'
    items.replaceChildren(...matches.map(stockRow))
    if (!matches.length) items.append(empty('search', '未找到匹配的商品', '试试其他名称、规格或库存条件。'))
  }
  render()
  return stack(
    title,
    panel(div('filters team-filters', div('search', icon('search'), search), select, count), items),
  )
}

function ticketRow(ticket, query) {
  return el(
    'a',
    { class: 'record team-ticket', href: '#tickets/' + ticketId(ticket.id) + query },
    div('tight', label(productName(ticket)), hint(code(ticket.id))),
    hint(timestamp(ticket.createdAt)),
    row(expired(ticket) && badge('查单已到期'), ticketBadge(ticket)),
    icon('right'),
  )
}

async function listPage(filter, cursor, query) {
  const { tickets, next } = await teamApi.tickets(filter, cursor)
  const nav = el(
    'nav',
    { class: 'filters-nav', 'aria-label': '按工单状态筛选' },
    Array.from(ticketFilters, ([id, name]) =>
      el('a', { href: '#tickets' + ticketQuery(id), 'aria-current': filter === id ? 'page' : null }, name),
    ),
  )
  return stack(
    titleBar('售后工单', '选择工单查看买家留言和回复记录。'),
    panel(
      div('spread', nav, hint('按本地时间显示')),
      tickets.length
        ? div('records', tickets.map((item) => ticketRow(item, query)))
        : empty('support', filter === 'all' ? '暂无售后工单' : '此状态下暂无工单'),
      (cursor || next) && div(
        'row end',
        cursor && link('回到首页', '#tickets' + ticketQuery(filter), 'back', 'button quiet'),
        next && link('下一页', '#tickets' + ticketQuery(filter, next), 'right'),
      ),
    ),
  )
}

function conversation(messages) {
  return div('thread', messages.map((item) => {
    const merchant = item.role === 'merchant'
    return div(
      merchant ? 'msg outgoing' : 'msg',
      hint((merchant ? '商家' : '买家') + ' · ' + timestamp(item.createdAt)),
      el('p', {}, item.body),
    )
  }))
}

function ticketActions(ctx, ticket) {
  const area = stack()
  if (ticket.ticketStatus === 'closed') return hint('工单已关闭。')
  async function save(change) {
    if (!area.isConnected) return
    function review(text) {
      area.replaceChildren(stack(
        banner(text),
        change.body && field('本次回复内容，刷新前可复制', 'draft', { rows: 3, readonly: true, value: change.body }),
        row(button('刷新工单', 'refresh', () => ctx.refresh())),
      ))
    }
    if (!change.close && expired(ticket)) return review('查单期已过，请刷新后关闭工单。')
    try {
      await teamApi.update(ticket.id, ticket.version, change)
    } catch (error) {
      if (ctx.expire(error)) return
      if (error.code === 'ticket_expired') return review('查单期已过，请刷新后关闭工单。')
      if (error.code === 'conflict') return review('工单有新变化。请刷新核对后再处理。')
      if (error.code === 'uncertain' || error.status >= 500) return review(message({ code: 'uncertain' }))
      throw error
    }
    if (area.isConnected) await ctx.refresh(change.close ? '已关闭工单' : '已回复买家')
  }
  const close = act('关闭工单', 'check', async () => {
    if (await decision('关闭工单？', '请确认买家的问题已处理完毕。', '确认关闭')) await save({ close: true })
  }, 'quiet')
  if (expired(ticket)) area.append(div('spread', hint('查单期已过，无法再回复。'), close))
  else area.append(
    form(
      'team-reply',
      async (target) => save({ body: required(read(target, 'body')) }),
      field('回复买家', 'body', {
        required: true, maxlength: 800, rows: 3, placeholder: '填写处理建议，请勿发送钥匙或卡密',
      }),
      div('spread', row(submit('发送回复', 'send'), close), hint('最多 800 字')),
    ),
  )
  return area
}

async function detailPage(ctx, id, query) {
  const ticket = await teamApi.ticket(id)
  const items = ticket.items.length ? ticket.items : [ticket]
  return stack(
    row(link('返回工单列表', '#tickets' + query, 'back', 'text-link')),
    titleBar('工单详情', code(ticket.id), ticketBadge(ticket)),
    panel(
      heading('订单商品', hint('下单于 ' + timestamp(ticket.createdAt))),
      div('tight', items.map((item) => label(productName(item)))),
      hint(expired(ticket) ? '买家查单期已过' : '买家可查单至 ' + timestamp(ticket.accessUntil)),
    ),
    panel(heading('消息记录'), conversation(ticket.messages), ticketActions(ctx, ticket)),
  )
}

export async function supportPage(ctx, hash) {
  const [route, search] = hash.split('?')
  const params = new URLSearchParams(search)
  const filter = params.get('filter') || 'all'
  const cursor = params.get('cursor')
  const query = ticketQuery(filter, cursor)
  if (route.startsWith('#tickets/')) return detailPage(ctx, ticketId(route.slice(9)), query)
  return listPage(filter, cursor, query)
}
