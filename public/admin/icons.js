const paths = {
  team: 'M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M16 4a3.5 3.5 0 0 1 0 7M18 14a5 5 0 0 1 4 5v1',
  article: 'M4 3h16v18H4zM8 7h8M8 11h8M8 15h5',
  image: 'M3 3h18v18H3zM3 17l5-5 4 4 4-6 5 7M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  shop: 'M3 10v10c0 1 .5 1 1 1h16c1 0 1-.5 1-1V10M2 9l2-6h16l2 6M2 9c0 4 5 4 5 0 0 4 5 4 5 0 0 4 5 4 5 0 0 4 5 4 5 0M9 21v-6h6v6',
  chart: 'M3 3v18h18M7 17v-5m5 5V6m5 11V9',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  box: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  receipt: 'M5 2h14v20l-3.5-2-3.5 2-3.5-2L5 22zM9 7h6M9 11h6M9 15h3',
  support: 'M3 18V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-6 4zM8 9h8M8 13h5',
  supplier: 'M3 7l9 5 9-5-9-5zM3 12l9 5 9-5M3 17l9 5 9-5',
  dealers: 'M9 3h6v5H9zM2 16h6v5H2zM16 16h6v5h-6zM12 8v4M5 16v-4h14v4',
  coupon: 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v3m0 3v2m0 3v3M7 12h4',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  external: 'M13 3h8v8M21 3 10 14M10 5H4v15h15v-6',
  logout: 'M10 3H4v18h6M8 12h13m-5-5 5 5-5 5',
  check: 'M4 12l5 5L20 6',
  checkRing: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
  alert: 'M12 3 2 21h20L12 3zM12 10v4m0 3v.25',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  key: 'M16 3a5 5 0 0 0-4.7 6.7L3 18v3h4v-3h3v-3l4-2.4A5 5 0 1 0 16 3zM17 7h.1',
  shield: 'M12 2q4 3 9 3c0 8-1 13-9 17C4 18 3 13 3 5q5 0 9-3zM8 12l3 3 5-6',
  plus: 'M5 12h14M12 5v14',
  close: 'M6 6l12 12M6 18 18 6',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  refresh: 'M20 10a8 8 0 0 0-14-3l-2 3m0-6v6h6m-6 4a8 8 0 0 0 14 3l2-3m0 6v-6h-6',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  wallet: 'M19 7V3L5 5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16V7H3m18 5h-5v4h5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zm-2 5 6 6',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  edit: 'M4 20h4L21 7l-4-4L4 16zm10-14 4 4M13 20h8',
  send: 'M22 2 2 10l8 4 4 8zM22 2 10 14',
  link: 'M8 11l-2 2a4 4 0 0 0 6 6l2-2M10 7l2-2a4 4 0 0 1 6 6l-2 2M8 16l8-8',
  pause: 'M8 5v14m8-14v14',
  run: 'M6 4v16l14-8z',
  coins: 'M20 7a8 4 0 1 1-16 0 8 4 0 1 1 16 0zM4 7v10c0 5 16 5 16 0V7M4 12c0 5 16 5 16 0',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v.1M11 11h1v6m-1 0h3',
}

export function svg(tag, attributes = {}, ...children) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  element.append(...children)
  return element
}

export function icon(name) {
  return svg(
    'svg',
    {
      class: 'icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      'aria-hidden': 'true',
      width: 20,
      height: 20,
      stroke: 'currentColor',
      'stroke-width': 1.75,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    },
    svg('path', { d: paths[name] ?? paths.info }),
  )
}

export function mark() {
  return svg(
    'svg',
    { viewBox: '0 0 36 36', width: 34, height: 34, 'aria-hidden': 'true', class: 'mark' },
    svg('path', { d: 'M18 1 34 10 18 19 2 10Z', fill: 'currentColor' }),
    svg('path', { d: 'M2 14 16 22v13L2 27Z', fill: 'currentColor', opacity: '.64' }),
    svg('path', { d: 'M34 14 20 22v13L34 27Z', fill: 'currentColor', opacity: '.88' }),
    svg('path', { d: 'M9 6 25 15l3-2L12 4Z', fill: 'var(--bg)', opacity: '.65' }),
  )
}
