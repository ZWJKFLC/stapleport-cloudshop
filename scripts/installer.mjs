import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('请核对安装包版本')
const folder = resolve(process.argv[2] || join(root, 'dist/install'))
const script = join(folder, 'cloud-shop.mjs')
if (process.argv.length > 3) throw new Error('用法为 node scripts/installer.mjs [新目录]')
mkdirSync(folder, { recursive: true })
execFileSync(process.execPath, [join(root, 'scripts/standalone.mjs'), script], { stdio: 'inherit' })
const program = readFileSync(script)
const hash = (value, format = 'hex') => createHash('sha256').update(value).digest(format)
const fingerprint = hash(program)

function installView(expected) {
  const item = (id) => document.getElementById(id)
  const box = item('workerText')
  const target = item('bundleState')
  const copy = item('copyWorker')
  const view = item('viewWorker')
  const expose = () => {
    box.hidden = false
    box.focus()
    box.select()
    view.textContent = '收起程序'
  }
  view.onclick = () => {
    if (!box.hidden) {
      box.hidden = true
      view.textContent = '查看程序'
    } else expose()
  }
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(box.value)
      target.textContent = '已复制完整程序。请核对目标 Worker，粘贴完整代码后再部署。'
    } catch {
      expose()
      target.textContent = '已选中程序，请按 Ctrl+C 或 ⌘C 复制。'
    }
  }
  async function verify() {
    const bytes = Uint8Array.from(atob(item('source').content.textContent), (c) => c.charCodeAt(0))
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const actual = Array.from(new Uint8Array(digest), (c) => c.toString(16).padStart(2, '0')).join('')
    if (expected !== actual) throw new Error()
    box.value = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    copy.disabled = view.disabled = false
    target.textContent = '程序完整性已核对。不含你的凭证或库存。'
  }
  verify().catch(() => {
    target.textContent = '无法校验程序，请用新版浏览器打开原始安装包。'
    target.dataset.error = 'true'
  })
}

const template = readFileSync(join(root, 'shop-keys.html'), 'utf8').replace(/\r\n/g, '\n')
const heading = template.indexOf('部署到 Cloudflare</h2>')
const start = template.indexOf('<ol>', heading)
const end = template.indexOf('</article>', start)
const part = template.slice(start, end)
const guide = part.slice(0, part.indexOf('</ol>') + 5)
const deploy = 'https://deploy.workers.cloudflare.com/?url=https://github.com/ZWJKFLC/stapleport-cloudshop'
const deployLink = (suffix, label) =>
  `<a class="ks-install-start" href="${deploy}${suffix}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`
const git = part
  .slice(part.indexOf('<details>'))
  .replace('从公开 GitHub 仓库部署', '从公开分支一键部署')
  .replace('</summary>', '</summary><p>下列按钮使用公开分支的当前版本。固定版本请使用本页内置的 D1 程序或随包源码。</p>' + guide)
  .replace(
    '独立模板仓库地址，复制到下方即可部署。',
    deployLink('/tree/web', '只填收款地址开店') + ' · ' + deployLink('', '接入 Telegram 或自建演示店'),
  )
const login = template.slice(end)
if (heading < 0 || start < 0 || end < start || !git.includes('id="repository"') || !guide.includes('SHOP_KEY') ||
  !['storeDomain', 'openStock', 'openSupplier', 'openTelegram'].every(id => login.includes(`id="${id}"`)))
  throw new Error('向导模板结构有变')
const styles = `
.ks-install-start {text-decoration:none;color:var(--teal);font-weight:650;display:inline-flex;align-items:center;min-height:44px}
.ks-guide .ks-actions {margin-top:10px;gap:6px 12px}
.ks-guide .ks-status {font-size:13px}
#workerText {margin-top:12px;font:12px/1.4 ui-monospace,monospace;white-space:pre;resize:vertical}
.ks-guide li {overflow-wrap:anywhere}
.ks-guide ol code {font-weight:700}
`
const markup = `<p><b>CloudShop ${version}</b> · 支持逐单发码、文件下载、付费内容和 API 交付。文件与正文保存在本店 D1。API 商品需另备接收服务。</p>
<p>下列步骤用于新店。已有 D1 店铺请先备份，在原 Worker 只替换完整程序，保留数据库绑定、密钥和定时任务。</p>
<ol>
  <li>在 <b>Workers &amp; Pages</b> 创建新 Worker，选择 <b>Start with Hello World!</b> 并部署。</li>
  <li>创建独立的 D1 数据库，在 Worker 的 <b>Bindings</b> 中绑定为 <code>DB</code>。</li>
  <li>在 <b>Settings → Variables and Secrets</b> 添加类型为 Secret 的 <code>SHOP_KEY</code>，填入完整的 <code>shop_</code> 密钥并保存。</li>
  <li>用 <b>Edit code</b> 打开新 Worker，粘贴本页提供的完整程序，替换示例代码后部署。</li>
  <li>在 <b>Triggers</b> 添加每分钟执行的 Cron <code>* * * * *</code>，买家离开页面后仍能验款和发货。</li>
</ol>
<div class="ks-actions">
  <button id="copyWorker" disabled>复制开店程序</button>
  <button class="ks-link" id="viewWorker" disabled>查看程序</button>
  <a class="ks-install-start" target="_blank" rel="noreferrer noopener" href="https://dash.cloudflare.com/">打开 Cloudflare ↗</a>
</div>
<template id="source">${program.toString('base64')}</template>
<p id="bundleState" role="status" class="ks-status">正在本机校验程序…</p>
<textarea id="workerText" aria-label="CloudShop Worker 程序" hidden readonly spellcheck="false" rows="7" autocomplete="off"></textarea>
${git}`
let html = (template.slice(0, start) + markup + login)
  .replace('数字商店开店向导', '开一家数字商店')
  .replace(
    '在本机生成密钥，将店铺部署到自己的 Cloudflare 账号，再登录开店。',
    `内置 CloudShop ${version} 手动 D1 版。无需 Git 或 Telegram。生成密钥和复制程序都在本机完成。`,
  )
  .replace('</style>', () => styles + '</style>')
  .replace('</script>', () => `\n;(${installView.toString()})("${fingerprint}")\n</script>`)
for (const tag of ['style', 'script']) {
  const body = html.split('<' + tag + '>')[1].split('</' + tag + '>')[0]
  const policy = new RegExp(tag + "-src 'sha256-[a-zA-Z0-9+/=]+'")
  if (!policy.test(html)) throw new Error('向导的内容安全策略已变更')
  html = html.replace(policy, () => tag + "-src 'sha256-" + hash(body, 'base64') + "'")
}
const filename = join(folder, 'CloudShop.html')
writeFileSync(filename, html, { flag: 'wx' })
writeFileSync(
  join(folder, 'SHA256SUMS'),
  hash(html) + '  CloudShop.html\n' + fingerprint + '  cloud-shop.mjs\n',
  { flag: 'wx' },
)
console.log('开店向导 ' + filename)
