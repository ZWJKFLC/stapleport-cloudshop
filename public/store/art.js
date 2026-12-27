import { box, brand, h } from './ui.js'
import { validMedia } from './model.js'

const palettes = [
  ['#a1ffeb', '#40dfc5', '#16887c', '#0a393d'],
  ['#e3d5ff', '#b091ff', '#7550c8', '#302452'],
  ['#ffe6c6', '#ffaf7d', '#dc684e', '#4f2724'],
  ['#cdf5ff', '#8ccbff', '#327ad7', '#142d58'],
  ['#ffd5f1', '#fb93c6', '#ce5187', '#492541'],
  ['#efffc8', '#c0e990', '#73ad57', '#263d27'],
]

const forms = [
  'M0 -63A63 63 0 1 0 .01 -63M0 -43A43 43 0 1 0 .01 -43',
  'M-52 -52Q0 -70 52 -52Q70 0 52 52Q0 70 -52 52Q-70 0 -52 -52ZM-29 -29H29V29H-29Z',
  'M-52 -42Q-65 -58 -40 -58H40Q65 -58 52 -42L12 56Q0 79 -12 56ZM-21 -27H21L0 26Z',
  'M-60 0Q-60 -30 -35 -50Q-10 -70 29 -46Q61 -23 61 0Q61 23 29 46Q-10 70 -35 50Q-60 30 -60 0ZM-20 0A20 20 0 1 1 20 0A20 20 0 1 1 -20 0',
  'M0 -73L19 -40L56 -47L52 -10L77 13L44 28L41 65L0 51L-41 65L-44 28L-77 13L-52 -10L-56 -47L-19 -40ZM0 -30A30 30 0 1 0 .01 -30',
  'M-64 -5L-34 -60L34 -60L64 -5L34 50H-34ZM-32 -5L-16 -33H16L32 -5L16 22H-16Z',
]

const round = (n) => Math.round(n * 10) / 10
const tau = 2 * Math.PI
const artworks = new Map()

function sculpture(shape, hero) {
  const count = hero ? 195 : 49
  const pieces = []
  for (let i = 0; i < count; i++) {
    const u = i / (count - 1)
    const a = (u - 0.5) * Math.PI
    let x, y, angle, sx, sy, depth
    if (hero) {
      const t = u * tau
      x = (Math.sin(t) + 2 * Math.sin(2 * t)) * 52
      y = (Math.cos(t) - 2 * Math.cos(2 * t) - 0.43) * 34
      depth = 0.5 - 0.5 * Math.sin(3 * t)
      angle =
        (Math.atan2(4 * Math.sin(2 * t) - Math.sin(t), Math.cos(t) + 4 * Math.cos(2 * t)) * 180) / Math.PI
      sy = 0.48 + 0.26 * depth
      sx = sy * (0.24 + 0.64 * Math.abs(Math.cos(3 * t)))
    } else {
      depth = u
      const arc = Math.sin(a)
      const bow = Math.cos(a)
      const poses = [
        [112 * (u - 0.5), -50 * (u - 0.5) + 10 * bow, 40 + 30 * arc, 0.72, 1],
        [-75 * (u - 0.5), 60 * (u - 0.5), 98 * u - 18, 1.07, 0.77],
        [90 * (u - 0.5), -48 * (u - 0.5) + bow * 14, 50 - 82 * u, 1.14, 1],
        [44 * arc, -37 * arc, 120 * u - 30, 0.94, 0.77],
        [10 * arc, 43 * (u - 0.5), 202 * u, 0.9 + bow * 0.35, 0.6 + bow * 0.31],
        [-54 * arc, 28 * arc, 37 + 74 * u, 0.85, 1],
      ]
      ;[x, y, angle, sx, sy] = poses[shape]
    }
    const transform = `translate(${round(x)} ${round(y)}) rotate(${round(angle)}) scale(${sx.toFixed(3)} ${sy.toFixed(3)})`
    pieces.push({
      depth,
      element: `<use href="#layer" transform="${transform}" opacity="${(0.36 + depth * 0.64).toFixed(2)}"/>`,
    })
  }
  return pieces
    .sort((a, b) => a.depth - b.depth)
    .map((item) => item.element)
    .join('')
}

function composition(index) {
  const hero = index === -1
  const shape = hero ? 0 : index % forms.length
  const palette = hero ? 0 : (shape + Math.floor(index / forms.length)) % palettes.length
  const [light, bright, middle, base] = palettes[palette]
  const background = hero
    ? ''
    : `<rect width="480" height="240" fill="#0f1723"/>
    <rect width="480" height="240" fill="url(#wash)"/>
    <rect width="480" height="240" fill="url(#dots)"/>
    <g stroke="${light}" stroke-opacity=".26"><path d="M26 30h10M31 25v10M444 210h10M449 205v10"/></g>`
  const orbit = hero
    ? `<g fill="none" stroke="${bright}">
    <ellipse rx="243" ry="98" transform="rotate(-18)" opacity=".23"/>
    <ellipse rx="222" ry="124" transform="rotate(16)" opacity=".15" stroke-dasharray="2 5"/>
    <ellipse rx="269" ry="70" transform="rotate(-21)" opacity=".18"/>
    </g><g fill="url(#pearl)"><circle cx="-184" cy="82" r="13"/><circle cx="186" cy="-100" r="6"/></g>
    <path d="M-193 -78q0 11-11 11 11 0 11 11 0-11 11-11-11 0-11-11M192 52q0 8-8 8 8 0 8 8 0-8 8-8-8 0-8-8" fill="${light}"/>`
    : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${hero ? '540 304' : '480 240'}">
    <defs>
      <radialGradient id="wash" cx=".48" cy=".58" r=".75">
        <stop stop-color="${middle}" stop-opacity=".82"/>
        <stop offset="1" stop-color="${base}" stop-opacity=".62"/>
      </radialGradient>
      <radialGradient id="pearl" cx=".33" cy=".26" r=".78">
        <stop stop-color="#fff0db"/><stop offset=".4" stop-color="#ffab77"/><stop offset="1" stop-color="#c75246"/>
      </radialGradient>
      <linearGradient id="metal" x1="0" y1="0" x2=".9" y2=".72">
        <stop stop-color="${light}"/><stop offset=".19" stop-color="${bright}"/>
        <stop offset=".42" stop-color="${middle}"/><stop offset=".63" stop-color="${base}"/>
        <stop offset=".84" stop-color="${middle}"/><stop offset="1" stop-color="${light}"/>
      </linearGradient>
      <linearGradient id="edge" x1=".2" y1=".9" x2=".85" y2="0">
        <stop stop-color="${bright}"/><stop offset=".14" stop-color="${light}"/>
        <stop offset=".37" stop-color="${base}"/><stop offset=".69" stop-color="${middle}"/>
        <stop offset=".83" stop-color="${light}"/><stop offset="1" stop-color="${bright}"/>
      </linearGradient>
      <pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse">
        <circle cx="8" cy="8" r=".72" fill="${light}" opacity=".24"/>
      </pattern>
      <path id="layer" fill-rule="evenodd" d="${forms[shape]}" fill="url(#metal)" fill-opacity=".86"
        stroke-width="${hero ? '1.75' : '1.04'}" stroke-linejoin="round" stroke="url(#edge)"/>
    </defs>
    ${background}
    <g transform="translate(${hero ? '274 155' : '240 120'})">
      ${orbit}<g transform="${hero ? 'translate(0 10) rotate(-12) scale(.9)' : 'scale(1.07)'}">${sculpture(shape, hero)}</g>
    </g></svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

export function cover(id, index = 0) {
  const variant = id ? parseInt(id.slice(-6).replaceAll('_', '0'), 36) % (forms.length * palettes.length) : -1
  if (!artworks.has(variant)) artworks.set(variant, composition(variant))
  return h('img', {
    src: artworks.get(variant),
    class: variant < 0 ? 'hero-art' : 'cover',
    decoding: 'async',
    loading: index > 5 ? 'lazy' : 'eager',
    alt: '',
    draggable: 'false',
  })
}

function image(src, alt, logo, index, fallback) {
  return h('img', {
    class: logo ? 'brand-mark shop-logo' : 'cover product-image',
    width: logo ? 256 : 640,
    height: logo ? 256 : 480,
    alt: typeof alt === 'string' ? alt : '',
    draggable: 'false',
    decoding: 'async',
    loading: index > 5 ? 'lazy' : 'eager',
    referrerpolicy: 'no-referrer',
    error: (event) => event.currentTarget.replaceWith(fallback()),
    src,
  })
}

export function shopMark(shop) {
  if (!validMedia(shop?.logo)) return brand()
  return image(shop.logo, shop.logoAlt, true, 0, brand)
}

export function productArt(product, index = 0) {
  const fallback = () => cover(product.id, index)
  if (!validMedia(product.image, product.id)) return box('art-frame', fallback())
  return box('art-frame product-cover', image(product.image, product.imageAlt, false, index, fallback))
}
