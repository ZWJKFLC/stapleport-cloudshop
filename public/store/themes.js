export function applyTheme(theme, doc = document) {
  const name = theme === 'paper' || theme === 'plum' ? theme : 'night'
  doc.documentElement.setAttribute?.('data-theme', name)
  const scheme = doc.querySelector?.('meta[name="color-scheme"]')
  if (scheme) scheme.content = name === 'paper' ? 'light' : 'dark'
}
