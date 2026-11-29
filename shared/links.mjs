/** @param {string} value */
const fold = (value) => value.normalize('NFC').toLowerCase()

/** @param {string} value */
function clean(value) {
  if (/[\\\x00-\x1f\x7f:]/u.test(value)) return undefined
  const parts = []
  for (const part of value.normalize('NFC').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return undefined
      parts.pop()
    } else if (part.startsWith('.') || fold(part) === '_map-overlays') return undefined
    else parts.push(part)
  }
  return parts.join('/')
}

/**
 * Resolve a target against the public index. Locally scoped names take precedence.
 * @param {string} raw
 * @param {string} from
 * @param {string[]} paths
 * @param {{wiki?: boolean, note?: boolean, vaultPrefix?: string}} [options]
 * @returns {{path: string, fragment: string} | undefined}
 */
export function resolveLink(raw, from, paths, { wiki = false, note = true, vaultPrefix } = {}) {
  const hash = raw.indexOf('#')
  let target = (hash < 0 ? raw : raw.slice(0, hash)).trim()
  let fragment = hash < 0 ? '' : raw.slice(hash + 1)
  if (!wiki) {
    try {
      target = decodeURIComponent(target)
      fragment = decodeURIComponent(fragment)
    } catch { return }
  }
  if (!target) return note && fragment && paths.includes(from) ? { path: from, fragment } : undefined
  if (target.startsWith('/') || /^[a-z][a-z0-9+.-]*:/iu.test(target)) return
  if (note && !/\.md$/iu.test(target)) target += '.md'
  const parts = target.split('/')
  const prefix = vaultPrefix?.split('/') ?? []
  const vaultRelative = prefix.length > 0 && parts.length > prefix.length
    && prefix.every((part, i) => fold(part) === fold(parts[i]))
  const candidates = []
  if (vaultRelative) {
    const publicPath = clean(parts.slice(prefix.length).join('/'))
    if (!publicPath) return
    candidates.push(publicPath)
  } else {
    const directory = from.split('/').slice(0, -1).join('/')
    const local = clean(directory ? `${directory}/${target}` : target)
    if (local === undefined) return
    candidates.push(local)
    const root = wiki && !/^\.{1,2}\//u.test(target) ? clean(target) : undefined
    if (root && root !== local) candidates.push(root)
  }
  for (const candidate of candidates) {
    if (paths.includes(candidate)) return { path: candidate, fragment }
    const matches = paths.filter((value) => fold(value) === fold(candidate))
    if (matches.length === 1) return { path: matches[0], fragment }
    if (matches.length > 1) return
  }
  if (wiki && !target.includes('/')) {
    const matches = paths.filter((part) => fold(part.split('/').at(-1) ?? '') === fold(target))
    if (matches.length === 1) return { path: matches[0], fragment }
  }
}
