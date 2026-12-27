export function legacyPath(value) {
  if (typeof value !== 'string' || value.length > 1200) return null
  if (/^\/buy\/[1-9]\d{0,19}$/.test(value)) return value
  if (!value.startsWith('/products/')) return null
  try {
    const slug = decodeURIComponent(value.slice(10)).normalize('NFC')
    if (/^[\p{L}\p{N}][\p{L}\p{N}\p{M}._-]{0,95}$/u.test(slug)) return '/products/' + slug
  } catch {}
  return null
}
