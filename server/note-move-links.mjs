import path from 'node:path'
import { parser } from '@lezer/markdown'
import { resolveLink } from '../shared/links.mjs'
import { md, splitFrontmatter } from '../shared/markdown.mjs'
import { invalid } from './files.mjs'

const wikiLink = /!?\[\[([^\]\r\n]+)\]\]/uy
const comment = /%%[\s\S]*?%%/uy
const markdown = parser.configure({
  defineNodes: ['WikiLink', 'ObsidianComment'],
  parseInline: [{
    name: 'WikiLink',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 && next !== 33) return -1
      wikiLink.lastIndex = pos - cx.offset
      const match = wikiLink.exec(cx.text)
      return match ? cx.addElement(cx.elt('WikiLink', pos, pos + match[0].length)) : -1
    },
  }, {
    name: 'ObsidianComment',
    parse(cx, next, pos) {
      if (next !== 37) return -1
      comment.lastIndex = pos - cx.offset
      const match = comment.exec(cx.text)
      return match ? cx.addElement(cx.elt('ObsidianComment', pos, pos + match[0].length)) : -1
    },
  }],
})

function relativeTarget(from, to) {
  const relative = path.posix.relative(path.posix.dirname(from), to)
  return relative.startsWith('../') ? relative : './' + relative
}

const encodePath = (value) => value.split('/').map((part) =>
  encodeURIComponent(part).replace(/[()]/gu, (char) => char === '(' ? '%28' : '%29')).join('/')

export function rewriteMoveLinks(text, from, before, after, oldPath, newPath) {
  if (!text.includes('[')) return text
  const prefix = splitFrontmatter(text).prefix || (text.startsWith('\uFEFF') ? '\uFEFF' : '')
  const body = text.slice(prefix.length)
  const nextFrom = from === oldPath ? newPath : from
  const changes = []
  const commentRanges = []
  if (body.includes('%%')) {
    const context = { path: from, index: before, commentLines: [] }
    md.parse(body, context)
    const lineStarts = [0, ...[...body.matchAll(/\r\n|\r|\n/gu)].map((match) => match.index + match[0].length)]
    for (const [first, last] of context.commentLines) {
      commentRanges.push([lineStarts[first], lineStarts[last] ?? body.length])
    }
  }

  function destination(raw, wiki, image) {
    const resolve = (from, index) => {
      const options = { wiki, vaultPrefix: index.vaultPrefix }
      return (!image && resolveLink(raw, from, index.notes, options))
        || resolveLink(raw, from, index.assets, { ...options, note: false })
    }
    const target = resolve(from, before)
    if (!target) return
    const relocated = target.path === oldPath
    const next = relocated ? newPath : target.path
    if (!relocated && resolve(nextFrom, after)?.path === next) return
    return next
  }

  markdown.parse(body).iterate({ enter(node) {
    const wiki = node.name === 'WikiLink'
    if (!wiki && node.name !== 'URL') return
    if (commentRanges.some(([from, to]) => node.from >= from && node.from < to)) return
    const raw = body.slice(node.from, node.to)
    if (wiki) {
      const start = raw.startsWith('!') ? 3 : 2
      const parts = /^([^|]*)([\s\S]*)$/u.exec(raw.slice(start, -2))
      const [, target, label] = parts
      if (target.trim().startsWith('#')) return
      const next = destination(target.trim(), true, false)
      if (!next) return
      const anchor = target.indexOf('#')
      const fragment = anchor < 0 ? '' : target.slice(anchor).trimEnd()
      const note = after.notes.includes(next)
      const relative = relativeTarget(nextFrom, note ? next.replace(/\.md$/iu, '') : next)
      let insert
      if (/[#\]]/u.test(relative)) {
        if (start === 3 && note) throw invalid('Ścieżka osadzanej notatki nie może zawierać znaków # ani ].')
        const caption = (label.slice(1).trim() || path.posix.basename(next)).replace(/[\\\[\]]/gu, '\\$&')
        const href = encodePath(relativeTarget(nextFrom, next)) + (fragment ? '#' + encodeURIComponent(fragment.slice(1)) : '')
        insert = `${start === 3 ? '!' : ''}[${caption}](${href})`
      } else {
        const name = relative.slice(relative.lastIndexOf('/') + 1)
        const paths = note ? after.notes : after.assets
        const options = { wiki: true, note, vaultPrefix: after.vaultPrefix }
        const explicit = after.vaultPrefix ? after.vaultPrefix + '/' + next : ''
        const target = explicit && !/[#\]|]/u.test(explicit) && resolveLink(explicit, nextFrom, paths, options)?.path === next
          ? explicit : resolveLink(name, nextFrom, paths, options)?.path === next ? name : relative
        insert = raw.slice(0, start) + target + fragment + label + ']]'
      }
      changes.push({ from: node.from, to: node.to, insert })
    } else {
      const parent = node.node.parent?.name
      if (!['Link', 'Image', 'LinkReference'].includes(parent)) return
      const angle = raw.startsWith('<') && raw.endsWith('>')
      const href = angle ? raw.slice(1, -1) : raw
      if (href.startsWith('#')) return
      const next = destination(md.normalizeLink(md.utils.unescapeAll(href)), false, parent === 'Image')
      if (!next) return
      const anchor = href.indexOf('#')
      const fragment = anchor < 0 ? '' : href.slice(anchor)
      const updated = encodePath(relativeTarget(nextFrom, next)) + fragment
      changes.push({ from: node.from, to: node.to, insert: angle ? '<' + updated + '>' : updated })
    }
  } })
  let offset = 0
  const updated = [prefix]
  for (const change of changes) {
    updated.push(body.slice(offset, change.from), change.insert)
    offset = change.to
  }
  return updated.join('') + body.slice(offset)
}
