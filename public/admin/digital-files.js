import { api } from './api.js'
import { message, Problem, timestamp } from './values.js'
import {
  badge, banner, button, decision, div, el, empty, field, hint, icon, label, link,
  panel, perform, row, stack, storefront, titleBar,
} from './ui.js'

const MiB = 1024 * 1024
const isSize = (value) => Number.isSafeInteger(value) && value > 0
export const validFileId = (value) => typeof value === 'string' && /^f_[a-f0-9]{32}$/.test(value)

function fileName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 180 || /^[.]+$/.test(name.trim()) ||
    /[\\/\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(name)) throw new Problem('invalid_digital_file')
  return name.trim()
}

function sizeLabel(bytes) {
  if (bytes < 1024) return bytes + ' B'
  const large = bytes >= MiB
  return Number((bytes / (large ? MiB : 1024)).toFixed(2)) + (large ? ' MiB' : ' KiB')
}

function describe(file) {
  return file.name + ' · ' + sizeLabel(file.size) + ' · ' + file.id.slice(-8)
}

function validRecord(file) {
  return validFileId(file?.id) && isSize(file.size) && typeof file.name === 'string' &&
    !!file.name.trim() && typeof file.ready === 'boolean'
}

export async function listFiles() {
  const result = await api('/files')
  const { files, usedBytes, limitBytes, maxBytes, maxFiles, partSize } = result
  if (!Array.isArray(files) || files.some((file) => !validRecord(file)) ||
      new Set(files.map((file) => file.id)).size !== files.length ||
      (maxFiles != null && !isSize(maxFiles)) ||
      !isSize(limitBytes) || !isSize(maxBytes) || !isSize(partSize) ||
      !Number.isSafeInteger(usedBytes) || usedBytes < 0)
    throw new Problem('unavailable')
  return result
}

export function prepareUpload(file, limits) {
  const name = fileName(file?.name)
  const size = file.size
  if (!isSize(size) || !(file instanceof Blob)) throw new Problem('invalid_digital_file')
  if (size > Math.min(64 * MiB, limits.maxBytes)) throw new Problem('file_too_large')
  if (size > limits.limitBytes - limits.usedBytes || limits.files?.length >= limits.maxFiles)
    throw new Problem('file_quota')
  let session
  let next = 0
  let uncertain = false
  let busy = false
  let finished = false
  const pending = {
    name, size,
    get id() { return session?.id },
    get uncertain() { return uncertain },
    async send(report, connected = () => true) {
      if (busy || finished || uncertain) throw new Problem('conflict')
      busy = true
      try {
        if (!session) {
          const result = await api('/files', { name, size })
          if (!validFileId(result.id) || !isSize(result.partSize) || result.parts !== Math.ceil(size / result.partSize))
            throw new Problem('uncertain')
          session = result
        }
        const { id, partSize, parts } = session
        const path = '/files/' + id + '/'
        report(Math.min(next * partSize, size))
        while (next < parts) {
          if (!connected()) throw new Problem('file_incomplete')
          const start = next * partSize
          const end = Math.min(start + partSize, size)
          await api(path + next, file.slice(start, end))
          next++
          report(end)
        }
        if (!connected()) throw new Problem('file_incomplete')
        const result = await api(path + 'finish', {})
        if (!validRecord(result) || !result.ready || result.id !== id || result.size !== size || result.name !== name)
          throw new Problem('uncertain')
        finished = true
        return result
      } catch (error) {
        if (!session && error.code === 'uncertain') uncertain = true
        if (error.code === 'file_incomplete') next = 0
        throw error
      } finally {
        busy = false
      }
    },
  }
  return pending
}

function fileRow(file, remove) {
  const status = file.ready ? file.removable === false ? '使用中' : '已上传' : '未完成'
  const details = [sizeLabel(file.size), file.createdAt && timestamp(file.createdAt), file.id.slice(-8)]
  const action = file.removable !== false && button('删除', null, () => remove(file), 'danger compact')
  if (action) action.setAttribute('aria-label', '删除 ' + file.name + ' ' + file.id.slice(-8))
  return div('record digital-file-row',
    div('tight', label(el('bdi', {}, file.name)), hint(details.filter(Boolean).join(' · '))),
    row(badge(status, !file.ready ? 'amber' : file.removable === false ? 'mint' : ''), action),
  )
}

export function fileManager(ctx, selection) {
  const initial = selection?.item?.fileId || ''
  let selected = initial
  let limits
  let pending
  let busy = false
  let failed = false
  let rejected = false
  const refresh = button('刷新列表', 'refresh', () => refreshList(), 'compact quiet')
  const picker = selection && field(
    selection.required ? '交付文件' : '私有附件（可选）', 'fileId',
    { choices: [[initial, initial ? '核对已选文件' : '请选择文件']], value: initial, required: selection.required },
  )
  const select = picker?.querySelector('select')
  const linked = div('tight')
  const usage = div('digital-usage tight')
  const list = div('records')
  const feedback = el('div', { class: 'digital-status tight', role: 'status', 'aria-live': 'polite' })
  const listingError = el('div', { class: 'digital-status', 'aria-live': 'polite' })
  const local = el('input', {
    type: 'file', name: 'deliveryFile', class: 'visually-hidden', 'aria-label': '选择本地文件', onchange: choose,
  })
  const pick = el('label', { class: 'button compact digital-pick' }, local, icon('upload'), '选择文件')
  const action = selection ? '上传并选用' : '上传文件'
  const upload = button(action, null, () => run(send), 'compact primary')
  const cancel = button('取消选择', null, discard, 'compact quiet')
  const chosen = div('tight')
  const meter = el('progress', { max: 1, value: 0, hidden: true, 'aria-label': '文件上传进度' })
  const progress = el('small', { role: 'status', class: 'muted' })
  const loader = el('small', { class: 'muted', role: 'status' }, '正在核对私有文件…')
  const buttons = row(upload, cancel)
  const guide = hint(selection ? '上传新文件后自动选用。' : '上传后可在商品中重复选用。')
  const uploader = div('digital-upload tight', row(pick, guide, chosen), buttons, meter, progress, feedback)
  const view = el('fieldset', { class: 'digital-files stack', 'aria-label': '私有文件' },
    div('spread', row(icon('lock'), label(selection ? '私有文件' : '上传与管理')), row(
      selection && storefront('管理文件', '#products/files', 'text-link'), refresh,
    )),
    loader,
    listingError,
    usage,
    picker,
    linked,
    uploader,
    !selection && list,
  )
  select?.addEventListener('change', () => {
    selected = select.value
    feedback.replaceChildren()
    draw()
  })

  function current() {
    return limits?.files.find((file) => file.ready && file.id === selected)
  }

  function blocked() {
    return busy || !!pending || rejected || !!(selection && (selection.required || selected) && !current())
  }

  function draw() {
    refresh.disabled = busy
    local.disabled = busy || !limits || !!pending
    pick.hidden = !!pending || !limits
    guide.hidden = pick.hidden || !!feedback.textContent
    uploader.hidden = !limits && !pending && !rejected && !feedback.textContent
    upload.hidden = !pending || pending.uncertain
    upload.disabled = busy || !limits
    upload.textContent = failed ? '重试上传' : action
    cancel.hidden = (!pending && !rejected) || busy
    cancel.textContent = pending?.id || pending?.uncertain ? '放弃本次上传' : rejected && selected ? '保留原选择' : '取消选择'
    buttons.hidden = upload.hidden && cancel.hidden
    chosen.hidden = !pending
    chosen.textContent = pending ? pending.name + ' · ' + sizeLabel(pending.size) : ''
    if (select) {
      select.disabled = busy || !limits || !!pending || rejected
      const match = current()
      if (selected && !match && limits)
        linked.replaceChildren(banner('原文件不可用，请重新选择文件' + (selection.required ? '。' : '，或选「不附文件」。')))
      else if (match) linked.replaceChildren(hint('已选 ' + describe(match)))
      else linked.replaceChildren()
      selection.update()
    }
  }

  function drawList() {
    const { files, usedBytes, limitBytes, maxBytes, maxFiles } = limits
    usage.replaceChildren(
      div('spread', hint('已用 ' + sizeLabel(usedBytes) + ' / ' + sizeLabel(limitBytes)),
        maxFiles && hint(files.length + ' / ' + maxFiles + ' 个文件'),
        hint('单个文件最多 ' + sizeLabel(maxBytes))),
      el('progress', { max: limitBytes, value: usedBytes, 'aria-label': '私有文件已用空间' }),
    )
    if (select) {
      const ready = files.filter((file) => file.ready)
      const placeholder = selection.required ? ready.length ? '选择已上传文件' : '请先上传文件' : '不附文件'
      select.replaceChildren(
        el('option', { value: '' }, placeholder),
        ...ready.map((file) => el('option', { value: file.id }, describe(file))),
      )
      if (selected && !current()) select.append(el('option', { value: selected, disabled: true }, '文件不可用'))
      select.value = selected
    } else {
      list.replaceChildren(...(files.length ? files.map((file) => fileRow(file, remove))
        : [empty('box', '还没有私有文件', '上传后，可在商品编辑器里选用。')]))
    }
  }

  async function refreshList() {
    if (busy) return
    busy = true
    listingError.replaceChildren()
    loader.hidden = !!limits
    draw()
    try {
      limits = await listFiles()
      drawList()
    } catch (error) {
      limits = null
      usage.replaceChildren()
      list.replaceChildren()
      if (select) {
        select.replaceChildren(el('option', { value: selected }, selected ? '已选文件待核对' : '尚未选择文件'))
        select.value = selected
      }
      listingError.replaceChildren(banner(message(error) + ' 请点击「刷新列表」重试。', 'bad'))
    } finally {
      loader.hidden = true
      busy = false
      draw()
    }
  }

  function choose() {
    const file = local.files?.[0]
    local.value = ''
    if (!file || busy || pending || !limits || ctx.demo) return
    feedback.replaceChildren()
    try {
      pending = prepareUpload(file, limits)
      rejected = false
      ctx.markChanged?.(true)
      feedback.replaceChildren(hint(selection ? '上传完成后会选用这个文件，保存商品后才对新订单生效。' : '上传后仍需在商品中选用。'))
    } catch (error) {
      rejected = true
      feedback.replaceChildren(banner(message(error), 'bad'))
    }
    draw()
  }

  function discard() {
    const mayRemain = pending?.id || pending?.uncertain
    pending = null
    failed = false
    rejected = false
    meter.hidden = true
    progress.textContent = ''
    feedback.replaceChildren()
    if (mayRemain) feedback.replaceChildren(hint('未完成的上传仍可能占用空间，可在私有文件列表核对并删除。'))
    if (!selection) ctx.markChanged?.(false)
    draw()
    local.focus()
  }

  function run(task) {
    if (busy || ctx.demo) return
    return perform(view, async () => {
      busy = true
      draw()
      try {
        await task()
      } catch (error) {
        feedback.replaceChildren(banner(message(error), 'bad'))
      } finally {
        busy = false
        draw()
      }
    })
  }

  async function send() {
    if (!pending || pending.uncertain) return
    feedback.replaceChildren()
    meter.hidden = false
    meter.max = pending.size
    meter.value = 0
    progress.textContent = '准备上传'
    try {
      const file = await pending.send((bytes) => {
        meter.value = bytes
        progress.textContent = bytes === pending.size ? '分块已上传，正在核对完整文件'
          : '已上传 ' + sizeLabel(bytes) + ' / ' + sizeLabel(pending.size)
      }, () => view.isConnected)
      pending = null
      failed = false
      meter.hidden = true
      progress.textContent = ''
      if (selection) selected = file.id
      else ctx.markChanged?.(false)
      feedback.replaceChildren(banner(selection ? '已上传并选用。保存商品后才会交付给新买家。' : '文件已上传。', 'good'))
    } catch (error) {
      failed = true
      progress.textContent = '上传未确认'
      const detail = pending.uncertain
        ? '没有收到上传编号，请先核对文件列表中的未完成记录，避免重复占用空间。'
        : pending.id && error.code === 'uncertain' ? '未收到完整回执。重试将继续核对同一次上传。' : message(error)
      feedback.replaceChildren(banner(detail, 'bad'))
      if (error.code === 'unauthorized') return
    }
    busy = false
    await refreshList()
  }

  function remove(file) {
    return run(async () => {
      if (!(await decision('永久删除这个文件？',
        stack(label(describe(file)), '删除后无法恢复。商品或订单仍在使用的文件会保留。'), '确认删除文件')) ||
        !view.isConnected) return
      try {
        await api('/files/' + file.id + '/remove', {})
        if (pending?.id === file.id) discard()
        feedback.replaceChildren(banner('文件已删除。', 'good'))
      } catch (error) {
        feedback.replaceChildren(banner(message(error), 'bad'))
        if (error.code === 'unauthorized') return
      }
      busy = false
      await refreshList()
      feedback.scrollIntoView({ block: 'nearest' })
    })
  }

  refreshList()
  return {
    view, blocked,
    changed: () => !!pending || initial !== selected,
    selectedFile: current,
    writing: () => busy && !!pending,
  }
}

export function filesPage(ctx) {
  const title = titleBar('私有文件', '可供文件下载和付费内容商品选用。', link('返回商品', '#products', 'back'))
  if (ctx.demo) return stack(title, banner(message({ code: 'demo_only' })))
  const manager = fileManager(ctx)
  return div('stack single', title, panel(
    hint('未完成的上传也会占用空间。仅可删除未被商品或订单使用的文件。'), manager.view))
}
