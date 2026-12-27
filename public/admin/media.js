import { api } from './api.js'
import { imagePreview } from './media-input.js'
import { Problem, refPattern } from './values.js'
import {
  badge,
  button,
  decision,
  div,
  el,
  empty,
  field,
  fieldError,
  form,
  heading,
  hint,
  icon,
  panel,
  perform,
  read,
  row,
  stack,
  storefront,
  submit,
  titleBar,
} from './ui.js'

const path = (target) => target === 'logo' ? 'media' : 'media?target=' + target
const productName = (p) => [p.name, p.variant, !p.active && '未上架'].filter(Boolean).join(' · ')
const dimensions = (item) =>
  item.width + ' × ' + item.height + ' 像素 · PNG · ' + (item.bytes / 1024).toFixed(1) + ' KB'

function imageError(error) {
  if (error?.code === 'image_size') return '请选择不超过 8 MB 的本地图片。'
  if (error?.code === 'image_dimensions') return '图片的宽和高都应在 32 到 4096 像素之间。'
  if (error?.code === 'animated_image') return '请先将动图另存为一张静态图片。'
  return '无法处理这张图片。请选择完整的 PNG、JPEG 或 WebP 静态图片。'
}

function currentImage(item, logo) {
  if (!item) return empty(logo ? 'shop' : 'box', logo ? '尚未设置店标' : '尚未设置封面')
  return el('img', {
    src: '/api/admin/media/' + item.target + '/' + item.version + '.png',
    alt: item.alt,
    width: item.width,
    height: item.height,
    referrerpolicy: 'no-referrer',
    onerror: (event) => event.currentTarget.replaceWith(hint('图片暂时不可用，请刷新后重试。')),
  })
}

function editor(ctx, target, item, product) {
  const logo = target === 'logo'
  const kind = logo ? '店标' : '封面'
  const version = item?.version ?? null
  const style = logo ? 'media-frame media-logo' : 'media-frame'
  const frame = div(style, currentImage(item, logo))
  const detail = el('div', { role: 'status', class: 'tight' })
  const status = !item ? badge('未上传') : item.enabled ? badge('已启用', 'mint') : badge('已停用', 'amber')
  const source = el('input', {
    type: 'file',
    name: 'file',
    class: 'visually-hidden',
    accept: 'image/png,image/jpeg,image/webp',
    onchange: prepare,
  })
  const filename = el('bdi', { class: 'media-name muted' })
  const choose = div('field',
    row(el('label', { class: 'media-picker button' }, source, icon('upload'), '选择本地图片'), filename),
    hint('PNG、JPEG 或 WebP 静态图片，最大 8 MB，每边 32–4096 像素。'),
  )
  const crop = field('画面布局', 'crop', {
    choices: [
      ['center', '居中裁剪'],
      ['start', '保留上方或左侧'],
      ['end', '保留下方或右侧'],
      ['fit', '保留完整画面，空白处透明'],
    ],
    value: logo ? 'fit' : 'center',
    onchange: prepare,
  })
  const alt = field('替代文本', 'alt', {
    required: true,
    maxlength: 120,
    value: item?.alt || '',
    placeholder: logo ? '例如，海盐书店的蓝色海浪标志' : '例如，深蓝色封面的摄影入门手册',
    oninput: update,
  }, '简述画面，供读屏软件和无法显示图片时使用。最多 120 字。')
  const save = submit('')
  const cancel = button('取消选图', 'close', () => {
    source.value = ''
    prepare()
  }, 'quiet')
  const toggle = item && button(item.enabled ? '停用' + kind : '重新启用', item.enabled ? 'pause' : 'run',
    () => perform(view, switchImage))
  const view = form('media-editor', upload,
    div('media-editor',
      stack(
        heading(logo ? '店铺标志' : '商品封面', status),
        frame,
        detail,
      ),
      stack(choose, crop, alt, row(save, cancel, toggle)),
    ),
    hint('选图后只在本机预览。提交时仅发送处理后的图片和替代文本，请勿包含卡密或个人资料。'),
  )
  let candidate
  let busy = false

  function update() {
    const value = read(view, 'alt')
    const editText = item && !candidate
    save.replaceChildren(icon(editText ? 'check' : 'upload'),
      editText ? '保存替代文本' : (item ? '替换' : '上传') + kind)
    save.disabled = busy || !value || (!candidate && (!item || value === item.alt))
    if (candidate) candidate.canvas.setAttribute('aria-label', value || kind + '预览')
    if (toggle) toggle.hidden = busy || !!candidate || value !== item.alt
    cancel.hidden = !candidate
    crop.hidden = !candidate
  }

  function describe() {
    const size = logo ? '正方形 · 最大 256 × 256 像素' : '4∶3 · 最大 640 × 480 像素'
    const note = !logo && !product.active ? '商品上架后才会公开已启用的封面。'
      : item && !item.enabled ? '图片已保留，替换后仍须手动启用。' : ''
    detail.replaceChildren(
      candidate ? badge('本机预览 · 尚未上传', 'mint') : hint(size + ' · 最多 64 KB'),
      ...[candidate || item].filter(Boolean).map((image) => hint(dimensions(image))),
      ...(note ? [hint(note)] : []),
    )
  }

  async function prepare() {
    const input = source.files[0]
    filename.textContent = input?.name || ''
    view.querySelector('[role=alert]').replaceChildren()
    candidate = null
    if (!input) {
      frame.replaceChildren(currentImage(item, logo))
      describe()
      return update()
    }
    busy = true
    view.setAttribute('aria-busy', 'true')
    view.querySelector('fieldset').disabled = true
    detail.replaceChildren(hint('正在本机处理图片…'))
    update()
    try {
      candidate = await imagePreview(input, logo, read(view, 'crop'))
      candidate.canvas.setAttribute('role', 'img')
      frame.replaceChildren(candidate.canvas)
    } catch (error) {
      source.value = ''
      filename.textContent = ''
      frame.replaceChildren(currentImage(item, logo))
      if (view.isConnected) fieldError(view, imageError(error))
    } finally {
      busy = false
      view.removeAttribute('aria-busy')
      view.querySelector('fieldset').disabled = false
      describe()
      update()
    }
  }

  async function write(fields, message) {
    ctx.invalidate()
    try {
      await api('/media', { target, version, ...fields })
    } catch (error) {
      if (error.code === 'invalid_image') return fieldError(view, imageError(error))
      throw error
    }
    await ctx.sync(path(target), message)
  }

  async function upload() {
    if (save.disabled || busy) return
    const alt = read(view, 'alt')
    if (!candidate) return write({ alt }, '替代文本已更新')
    if (item && !(await decision('替换当前' + kind + '？',
      '旧图片会被覆盖，原链接将失效。请先确认已保留需要的原图。', '确认替换'))) return
    await write({ alt, png: candidate.png }, kind + (item ? '已替换' : '已上传'))
  }

  async function switchImage() {
    if (item.enabled && !(await decision('停用' + kind + '？',
      '买家将无法查看这张图片。后台会保留图片和替代文本，可随时重新启用。', '确认停用'))) return
    await write({ enabled: !item.enabled }, kind + (item.enabled ? '已停用' : '已启用'))
  }

  describe()
  update()
  return view
}

export async function media(ctx) {
  const target = ctx.params.get('target') || 'logo'
  const { products, shop } = ctx.data
  const product = products.find((p) => p.id === target)
  if (target !== 'logo' && (!product || !/^p_[a-f0-9]{32}$/.test(target))) throw new Problem('not_found')
  const { items } = await api('/media')
  const current = items.find((item) => item.target === target)
  if (current && !refPattern.test(current.version)) throw new Problem('unavailable')
  const markers = new Map(items.map((item) => [item.target, item.enabled ? '已启用' : '已停用']))
  const option = (id, name) => [id, name + ' · ' + (markers.get(id) || '未上传')]
  const selector = field('图片位置', 'target', {
    value: target,
    choices: [
      option('logo', '店标 · ' + shop.name),
      ...products.map((p) => option(p.id, productName(p))),
    ],
    onchange: (event) => ctx.go(path(event.currentTarget.value)),
  })
  return stack(
    titleBar('店铺图片', '全店共用一张店标，每款商品可设置一张封面。',
      product?.active ? storefront('查看商品', '/p/' + target) : null),
    panel(selector, editor(ctx, target, current, product)),
  )
}
