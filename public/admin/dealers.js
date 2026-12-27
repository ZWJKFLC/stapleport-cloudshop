import { api } from './api.js'
import { idPattern, money, Problem, required, validId } from './values.js'
import {
  act,
  badge,
  banner,
  button,
  code,
  copy,
  copyLine,
  decision,
  div,
  el,
  empty,
  field,
  form,
  heading,
  hint,
  label,
  link,
  panel,
  read,
  row,
  stack,
  submit,
  titleBar,
} from './ui.js'

const dujiao = '独角卡 · Dujiao-Next'
const protocol = (dealer) => dealer.kind === 'dujiao' ? dujiao : 'CloudShop'
const dujiaoGuide = () => div(
  'tight',
  hint('在独角后台填本店 HTTPS 根地址、API Key 和 API Secret。下游轮询查单，无需回调。'),
  hint('供货和预存按 USDT 结算。请在独角核对本地汇率和加价，手动设置每笔 1–10 件。'),
  hint('仅展示已上架、供货价精确到分的自有自动发卡商品。调价后下游需重新绑定。'),
)

function checkCredentials(kind, result) {
  const correct = kind === 'dujiao'
    ? result.kind === 'dujiao' && /^dj_[a-f0-9]{32}$/.test(result.key) && /^djs_[a-f0-9]{64}$/.test(result.secret)
    : result.kind == null && result.id === result.key && /^dealer_[a-f0-9]{64}$/.test(result.secret)
  if (
    !correct || typeof result.key !== 'string' || typeof result.secret !== 'string' ||
    typeof result.id !== 'string' || !/^d_[a-f0-9]{32}$/.test(result.id)
  ) throw new Problem('uncertain')
}

function revealCredentials(name, result) {
  return new Promise((resolve) => {
    const hidden = (text, value) => {
      const secret = el('input', {
        type: 'password',
        readonly: true,
        class: 'mono',
        autocomplete: 'off',
        'aria-label': text,
        value,
      })
      const reveal = button(
        '显示',
        null,
        () => {
          secret.type = secret.type === 'text' ? 'password' : 'text'
          reveal.textContent = secret.type === 'text' ? '隐藏' : '显示'
        },
        'compact',
      )
      const duplicate = button(
        '复制',
        'copy',
        async () => {
          try {
            await navigator.clipboard.writeText(value)
            duplicate.textContent = '已复制'
          } catch {
            secret.type = 'text'
            reveal.textContent = '隐藏'
            secret.select()
          }
        },
        'compact',
      )
      return div('tight', hint(text), div('copy-line', secret, reveal, duplicate))
    }
    const dialog = el(
      'dialog',
      { id: 'credentials', 'aria-label': '分销对接凭据' },
      stack(
        heading('分销对接凭据', badge(protocol(result))),
        row(label(name), code(validId(result.id))),
        banner('凭据仅显示一次。请妥善保存，仅通过安全渠道交给这位分销商。'),
        copyLine('CloudShop 站点根地址', location.origin),
        hidden('API Key', result.key),
        hidden('API Secret', result.secret),
        result.kind === 'dujiao' && dujiaoGuide(),
        button('已保存，关闭凭据', 'check', () => dialog.close(), 'primary'),
      ),
    )
    dialog.addEventListener('cancel', (event) => event.preventDefault())
    dialog.addEventListener(
      'close',
      () => {
        dialog.replaceChildren()
        dialog.remove()
        resolve()
      },
      { once: true },
    )
    document.body.append(dialog)
    dialog.showModal()
  })
}

function dealerRow(ctx, dealer) {
  const toggle = act(
    dealer.active ? '暂停' : '恢复',
    dealer.active ? 'pause' : 'run',
    async () => {
      const action = dealer.active ? '暂停' : '恢复'
      const explain = dealer.active
        ? '将停止接受该分销商的新采购。'
        : '该分销商可再次使用采购余额购买已开放的自有商品。'
      if (
        !(await decision(
          action + '分销授权？',
          stack(label(dealer.name), code(dealer.id), explain),
          '确认' + action,
        ))
      )
        return
      await api('/dealers/' + validId(dealer.id) + '/status', { active: !dealer.active })
      await ctx.sync('dealers', '已' + action + '授权')
    },
    'compact',
  )
  return div(
    'record stack',
    div(
      'spread',
      row(label(dealer.name), badge(protocol(dealer)), badge(dealer.active ? '授权中' : '已暂停', dealer.active ? 'mint' : '')),
      row(
        dealer.kind === 'dujiao' && !ctx.demo &&
          link('预存单', '#dealers?deposit=' + validId(dealer.id), 'wallet', 'button compact'),
        link('对账流水', '#' + route(dealer.id), 'receipt', 'button compact'),
        toggle,
      ),
    ),
    div('tight', hint(code(dealer.id)), label('采购余额 ' + money(dealer.balance))),
  )
}

const route = (id, params = '') => 'dealers?dealer=' + validId(id) + (String(params) ? '&' + params : '')
const ledgerKind = (entry) => (entry.kind === 'deposit' ? '预存入账' : '供货扣款')

function safeSearch(query, kind) {
  const pattern = kind === 'dujiao' ? /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/ : idPattern
  const reserved = /^(?:admin_|shop_|wc_|staff_|dealer_|djs?_|[a-f0-9]{64}$|d_[a-f0-9]{32}$)/i
  if (!pattern.test(query) || reserved.test(query)) {
    throw new Problem('not_found')
  }
  return query
}

function delta(entry) {
  const credit = entry.kind === 'deposit'
  if (
    (!credit && entry.kind !== 'wholesale') ||
    typeof entry.amount !== 'string' ||
    !/^(?:[+-](?:0|[1-9]\d{0,6})(?:\.\d{1,6})?|-10000000(?:\.0{1,6})?)$/.test(entry.amount) ||
    entry.amount[0] !== (credit ? '+' : '-')
  )
    throw new Problem('unavailable')
  return entry.amount
}

function csvText(value) {
  const text = String(value).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
  const prefix = /^\s*(?:[=+\-@＝＋－＠]|\d+(?:e\d+)?\s*$)/i.test(text) ? "'" : ''
  return '"' + prefix + text.replaceAll('"', '""') + '"'
}

export function ledgerCSV(name, rows) {
  const header = '分销商,记账时间 (UTC),类型,变动金额 (USDT),本店订单号,下游参考号'
  const data = rows.map((entry) =>
    [
      csvText(name),
      new Date(entry.at).toISOString(),
      ledgerKind(entry),
      delta(entry).replace(/^\+/, ''),
      csvText(entry.id),
      csvText(entry.reference),
    ].join(','),
  )
  return '\ufeff' + [header, ...data].join('\r\n') + '\r\n'
}

function downloadLedger(name, rows) {
  const data = new Blob([ledgerCSV(name, rows)], { type: 'text/csv;charset=utf-8' })
  const href = URL.createObjectURL(data)
  const download = 'ledger-' + new Date().toISOString().slice(0, 10) + '-' + rows[0].at + '.csv'
  const anchor = el('a', { download, href, hidden: true })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
}

function ledgerNumber(text, value, href) {
  const duplicate = button('', 'copy', () => copy(value), 'quiet compact')
  duplicate.setAttribute('aria-label', '复制' + text)
  duplicate.title = '复制' + text
  return div(
    'ledger-number',
    hint(text),
    href ? el('a', { href, title: '查看预存订单' }, code(value)) : code(value),
    duplicate,
  )
}

const ledgerTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function ledgerEntry(entry) {
  const credit = entry.kind === 'deposit'
  const time = el(
    'time',
    { datetime: new Date(entry.at).toISOString(), class: 'muted' },
    ledgerTime.format(entry.at),
  )
  return div(
    'record ledger-entry',
    div('tight', row(badge(ledgerKind(entry), credit ? 'mint' : '')), time),
    div(
      'tight',
      ledgerNumber('本店订单号', entry.id, credit ? '#orders/' + validId(entry.id) : null),
      ledgerNumber('下游参考号', entry.reference),
    ),
    el('strong', { class: credit ? 'credit' : '' }, money(delta(entry))),
  )
}

const previousPages = new WeakMap()

async function ledgerPage(ctx, dealer) {
  if (!dealer) throw new Problem('not_found')
  const params = new URLSearchParams()
  const query = ctx.params.get('q')
  if (query) params.set('q', safeSearch(query, dealer.kind))
  const first = '#' + route(dealer.id, params)
  const cursor = ctx.params.get('cursor')
  if (cursor) {
    if (!/^[0-9]{1,15}\.[ob]_[a-z0-9_]{1,62}$/.test(cursor)) throw new Problem('bad_request')
    params.set('cursor', cursor)
  }
  const path = '/dealers/' + validId(dealer.id) + '/ledger'
  const { balance, rows, next } = await api(path + (params.size ? '?' + params : ''))
  const search = form(
    'ledger-search',
    (target) => {
      const value = read(target, 'q')
      ctx.go(route(dealer.id, value ? new URLSearchParams({ q: safeSearch(value, dealer.kind) }) : ''))
    },
    div(
      'search-form',
      el('input', {
        type: 'search',
        name: 'q',
        value: query ?? '',
        maxlength: 128,
        spellcheck: 'false',
        'aria-label': '本店订单号或下游参考号',
        placeholder: '完整订单号或参考号',
        autocapitalize: 'off',
      }),
      submit('查找', 'search', ''),
      query && link('清除', '#' + route(dealer.id), null, 'button quiet'),
    ),
  )
  const current = '#' + route(dealer.id, params)
  const pages = previousPages.get(ctx.data) ?? new Map()
  previousPages.set(ctx.data, pages)
  const previous = pages.get(current)
  const following = new URLSearchParams(params)
  if (next) following.set('cursor', next)
  const more = '#' + route(dealer.id, following)
  if (next) pages.set(more, current)
  const controls =
    (cursor || next) &&
    div(
      'row end',
      cursor && previous !== first && link('回到首页', first, null, 'button quiet'),
      previous && link('上一页', previous, 'back'),
      next && link('下一页', more, 'right'),
    )
  const title = row(
    label(dealer.name),
    badge(protocol(dealer)),
    badge(dealer.active ? '授权中' : '已暂停', dealer.active ? 'mint' : ''),
  )
  const exportButton =
    rows.length > 0 && act('导出本页 CSV', 'receipt', () => downloadLedger(dealer.name, rows), 'compact')
  return stack(
    row(link('分销授权', '#dealers', 'back', 'text-link')),
    titleBar('分销对账', '预存按核收面额入账，供货按实际扣款记账。页面显示本地时间，导出使用 UTC。'),
    div(
      'panel ledger-summary spread',
      div('tight', title, hint('采购余额包含全部已记账交易。')),
      div('tight', hint('当前采购余额'), label(money(balance))),
    ),
    panel(
      div('spread', heading('USDT 流水', badge('本页 ' + rows.length + ' 笔')), exportButton),
      search,
      rows.length
        ? div('records', rows.map(ledgerEntry))
        : empty(
            'receipt',
            query ? '未找到对应流水' : '暂无流水',
            query ? '请核对完整订单号或下游参考号。' : '预存核收或供货扣款后显示在这里。',
          ),
      controls,
    ),
  )
}

export function dealersPage(ctx, section) {
  if (section === 'referrals') return import('./referrals.js').then(({ referralsPage }) => referralsPage(ctx))
  const { dealers, products } = ctx.data
  if (ctx.params.has('deposit')) {
    const dealer = dealers.find((item) => item.id === ctx.params.get('deposit'))
    if (dealer?.kind !== 'dujiao' || ctx.demo) throw new Problem('not_found')
    return import('./dujiao-dealer.js').then(({ depositPage }) => depositPage(ctx, dealer))
  }
  if (ctx.params.has('dealer'))
    return ledgerPage(
      ctx,
      dealers.find((item) => item.id === ctx.params.get('dealer')),
    )
  const eligible = products.filter((item) => item.source === 'local' && item.fulfillment !== 'manual' && item.wholesale)
  const guide = dujiaoGuide()
  guide.hidden = true
  const editor = form(
    'dealer',
    async (target) => {
      const name = required(read(target, 'name'))
      const kind = read(target, 'kind')
      if (!['peer', 'dujiao'].includes(kind)) throw new Problem('bad_request')
      if (
        !(await decision(
          '授权新分销商？',
          stack(row(label(name), badge(protocol({ kind }))), hint('对方可查看已开放的自有商品，并从预存余额按供货价采购。')),
          '生成凭据',
        ))
      )
        return
      let result
      try {
        result = await api('/dealer', kind === 'dujiao' ? { name, kind } : { name })
        checkCredentials(kind, result)
      } catch (error) {
        if (error.code !== 'uncertain') throw error
        ctx.invalidate()
        target.replaceWith(
          stack(
            banner('未能取得对接凭据。请核对授权列表，若已创建，请先暂停该授权，再重新申请。'),
            button('核对授权列表', 'refresh', () => ctx.sync('dealers')),
          ),
        )
        return
      }
      if (target.isConnected) await revealCredentials(name, result)
      await ctx.sync('dealers', '分销授权已创建')
    },
    field('分销商名称', 'name', { required: true, maxlength: 48 }),
    field('下游系统', 'kind', {
      value: 'peer',
      choices: [['peer', 'CloudShop'], ['dujiao', dujiao]],
      onchange: (event) => { guide.hidden = event.target.value !== 'dujiao' },
    }),
    guide,
    hint('只为已核实身份的合作方生成凭据，生成后仅显示一次。'),
    submit('生成对接凭据', 'key'),
  )
  return stack(
    titleBar(
      '分销授权', '向下游商店开放自有库存。上游代售商品不参与分销。',
      link('推广渠道', '#dealers/referrals', 'chart', 'button'),
    ),
    div(
      'split',
      stack(
        panel(
          heading('分销商', badge(dealers.length)),
          dealers.length
            ? div(
                'records',
                dealers.map((dealer) => dealerRow(ctx, dealer)),
              )
            : empty('dealers', '尚未授权分销商', '授权后可随时暂停新采购。'),
        ),
        panel(
          heading('已设置供货价', link('管理商品', '#products', 'right', 'text-link')),
          eligible.length
            ? div(
                'records',
                eligible.map((item) =>
                  el(
                    'a',
                    { class: 'record spread', href: '#products/' + validId(item.id) },
                    row(item.name, !item.active && badge('下架'), /\.\d{2}\d*[1-9]/.test(item.wholesale) && badge('独角不可见')),
                    label(money(item.wholesale)),
                  ),
                ),
              )
            : hint('编辑自有商品并填写分销供货价，授权的下游就能采购。'),
        ),
      ),
      stack(
        panel(heading('新增授权'), editor),
        banner('下游的 USDT 预存款确认后按面额计入其采购余额。归集由本店另行处理并承担费用。', 'neutral'),
      ),
    ),
  )
}
