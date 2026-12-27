import { api } from './api.js'
import { adminKey, Problem, required, timestamp } from './values.js'
import { memberInfo, roles, staffKey, ticketId } from './team-api.js'
import {
  act, badge, banner, button, code, control, copy, div, el, empty, field, fieldError,
  form, heading, hint, icon, keyField, label, link, panel, read, row, stack, storefront,
  submit, titleBar,
} from './ui.js'

const actions = new Map([
  ['create', '店主创建账号'],
  ['revoke', '店主撤销账号'],
  ['login', '登录'],
  ['logout', '退出登录'],
  ['reply', '回复工单'],
  ['close', '关闭工单'],
])

const entryUrl = () => new URL('/team', location.origin).href
const entryLink = () => button('复制入口链接', 'copy', () => copy(entryUrl()), 'compact')
const roleTag = (role) => badge(roles.get(role).name, role === 'support' ? 'mint' : '')
const identifier = (id) => el('bdi', { class: 'mono', title: id }, '…' + id.slice(-8))

function takeKey(target) {
  const key = read(target, 'key')
  control(target, 'key').value = ''
  return adminKey(key)
}

function copyInDialog(text, readValue, fallback) {
  const action = button(text, 'copy', async () => {
    try {
      await navigator.clipboard.writeText(readValue())
      action.textContent = '已复制'
    } catch {
      fallback?.()
      action.textContent = '请手动复制'
    }
  }, 'compact')
  return action
}

function showKey(target, member, value) {
  return new Promise((resolve) => {
    const secret = el('input', {
      type: 'password', class: 'mono', 'aria-label': '员工钥匙', autocomplete: 'off',
      readonly: true, value,
    })
    const reveal = button('显示', null, () => {
      const show = secret.type === 'password'
      secret.type = show ? 'text' : 'password'
      reveal.textContent = show ? '隐藏' : '显示'
      if (show) secret.select()
    }, 'compact')
    const duplicate = copyInDialog('复制钥匙', () => secret.value, () => {
      secret.type = 'text'
      reveal.textContent = '隐藏'
      secret.select()
    })
    const dialog = el(
      'dialog',
      { id: 'team-issued', 'aria-label': '保存员工钥匙' },
      stack(
        heading('保存员工钥匙', roleTag(member.role)),
        row(label(member.name), hint(identifier(member.id))),
        banner('钥匙只在这里显示一次。请单独交给这位员工，遗失后需撤销账号再创建。'),
        div('tight', hint('员工入口'), row(code(entryUrl()), copyInDialog('复制入口链接', entryUrl))),
        div('tight', hint('员工钥匙'), div('copy-line', secret, reveal, duplicate)),
        button('已保存，关闭', 'check', () => dialog.close(), 'primary'),
      ),
    )
    dialog.addEventListener('cancel', (event) => event.preventDefault())
    dialog.addEventListener('close', () => {
      secret.value = ''
      dialog.remove()
      resolve()
    }, { once: true })
    target.after(dialog)
    dialog.showModal()
  })
}

function createForm(ctx) {
  const scope = hint(roles.get('support').scope)
  const choose = field('岗位', 'role', {
    choices: Array.from(roles, ([id, item]) => [id, item.name]),
    onchange: (event) => { scope.textContent = roles.get(event.target.value).scope },
  })
  return form(
    'team-create',
    async (target) => {
      const name = required(read(target, 'name'))
      const role = read(target, 'role')
      const key = takeKey(target)
      if (!roles.has(role) || name.length > 32 || /[\x00-\x1f\x7f\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(name))
        return fieldError(target, '请输入 1 至 32 个字符的单行名称，并选择岗位。')
      let result
      try {
        result = await api('/team', { action: 'create', name, role, key })
        if (typeof result.key !== 'string' || !staffKey.test(result.key) ||
            result.member?.role !== role || result.member?.name !== name)
          throw new Problem('uncertain')
        memberInfo(result.member)
      } catch (error) {
        if (error.code === 'team_limit') return fieldError(target, '账号已满，请刷新并撤销闲置账号。')
        if (!['uncertain', 'unavailable'].includes(error.code) && error.status < 500) throw error
        if (target.isConnected) target.replaceWith(stack(
          banner('未能确认创建结果。请先核对员工列表，若已创建却没拿到钥匙，请撤销该账号后再创建。'),
          button('核对员工列表', 'refresh', () => ctx.sync('team')),
        ))
        return
      }
      if (!target.isConnected) return
      await showKey(target, result.member, result.key)
      await ctx.sync('team', '已创建员工账号')
    },
    field('员工名称', 'name', { required: true, maxlength: 32, placeholder: '姓名或方便辨认的称呼' }),
    div('tight', choose, scope),
    keyField(),
    submit('创建员工账号', 'plus'),
    hint('管理钥匙只供店主验证，员工使用各自的员工钥匙。'),
  )
}

function revoke(ctx, member, anchor) {
  const cancel = button('取消', null, () => dialog.close())
  const editor = form(
    'team-revoke',
    async (target) => {
      const key = takeKey(target)
      await api('/team', { action: 'revoke', id: member.id, key })
      dialog.close()
      await ctx.sync('team', '已撤销员工账号')
    },
    heading('撤销员工账号？', roleTag(member.role)),
    row(label(member.name), hint(identifier(member.id))),
    banner('撤销后，员工钥匙和当前登录会立即失效。操作记录仍会保留。'),
    keyField(),
    div('row end', cancel, submit('确认撤销', 'close', 'danger')),
  )
  const dialog = el('dialog', { 'aria-label': '撤销员工账号' }, editor)
  dialog.addEventListener('cancel', (event) => {
    if (editor.hasAttribute('aria-busy')) event.preventDefault()
  })
  dialog.addEventListener('close', () => {
    control(editor, 'key').value = ''
    dialog.remove()
  }, { once: true })
  anchor.after(dialog)
  dialog.showModal()
  cancel.focus()
}

function memberRow(ctx, input) {
  const member = memberInfo(input)
  const role = roles.get(member.role)
  const remove = button('撤销', 'close', () => revoke(ctx, member, remove), 'compact')
  remove.setAttribute('aria-label', '撤销 ' + member.name)
  return div(
    'record team-person',
    div('emblem', icon(role.icon)),
    div(
      'tight',
      row(label(member.name), roleTag(member.role), hint(identifier(member.id))),
      hint(role.scope),
      hint('创建于 ' + timestamp(member.createdAt)),
    ),
    remove,
  )
}

function auditRow(entry) {
  const order = entry.orderId && ticketId(entry.orderId)
  return div(
    'record team-log',
    div('tight', row(label(entry.name), roleTag(entry.role)), hint(identifier(entry.memberId))),
    div(
      'tight',
      label(actions.get(entry.action) ?? '其他操作'),
      order && el(
        'a',
        { class: 'team-order', href: '#orders/' + order, title: order, 'aria-label': '查看订单 ' + order },
        code(order.slice(0, 8) + '…' + order.slice(-8)),
      ),
    ),
    hint(timestamp(entry.createdAt)),
  )
}

async function auditPanel() {
  const records = div('records')
  const more = div('row end')
  async function load(cursor) {
    if (cursor && !/^[1-9][0-9]{0,15}$/.test(cursor)) throw new Problem('unavailable')
    const { entries, next } = await api('/team/log' + (cursor ? '?cursor=' + cursor : ''))
    if (!Array.isArray(entries)) throw new Problem('unavailable')
    records.append(...entries.map(auditRow))
    if (!cursor && !entries.length) records.append(empty('time', '暂无操作记录', '创建员工账号后会显示在这里。'))
    more.replaceChildren()
    if (next) more.append(act('显示更多', 'down', () => load(next), 'compact'))
  }
  const box = panel(heading('操作记录', hint('按本地时间显示')), records, more)
  try {
    await load()
  } catch {
    records.append(banner('暂时无法读取操作记录，请刷新重试。', 'bad'))
    more.append(act('重试', 'refresh', async () => box.replaceWith(await auditPanel()), 'compact'))
  }
  return box
}

export async function teamPage(ctx) {
  if (ctx.demo) return titleBar('员工权限', '演示店不开放员工账号。')
  const [{ members, limit }, audit] = await Promise.all([api('/team'), auditPanel()])
  if (!Array.isArray(members) || !Number.isSafeInteger(limit) || limit < 1) throw new Problem('unavailable')
  return stack(
    titleBar(
      '员工权限',
      '每人一个账号，按岗位分配权限。',
      row(link('店铺变更记录', '#team/changes', 'time', 'button compact'), entryLink(), storefront('员工入口', '/team', 'button compact')),
    ),
    div(
      'split team-layout',
      panel(
        heading('在用账号', badge(members.length + ' / ' + limit)),
        members.length
          ? div('records', members.map((member) => memberRow(ctx, member)))
          : empty('shield', '尚未添加员工', '店主可以独立经营，也可按需添加客服或库存员。'),
      ),
      panel(
        heading('添加员工'),
        members.length < limit
          ? createForm(ctx)
          : banner('在用账号已达上限。请先撤销闲置账号。', 'neutral'),
      ),
      audit,
    ),
  )
}
