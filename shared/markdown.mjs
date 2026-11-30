import MarkdownIt from 'markdown-it'
import { resolveLink } from './links.mjs'

const assetUrl = (path) => `/api/assets?path=${encodeURIComponent(path)}`

export const md = new MarkdownIt({ html: false, linkify: false })
export const escape = md.utils.escapeHtml

export function splitFrontmatter(source) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/mu.exec(source)
  if (match?.index === 0) return { prefix: match[0], yaml: match[1], body: source.slice(match[0].length) }
  return { prefix: '', yaml: '', body: source.replace(/^\uFEFF/u, '') }
}

export function wikiLinkParts(raw) {
  const [destination, ...parts] = raw.split('|')
  const display = parts.join('|').trim()
  const label = display || (destination.startsWith('#') ? destination.slice(1) : destination)
  return { destination, display, label }
}

function wikiLink(raw, env, embed) {
  const { path, index } = env
  const { destination, display, label } = wikiLinkParts(raw)
  const options = { wiki: true, vaultPrefix: index.vaultPrefix }
  const target = resolveLink(destination.trim(), path, index.notes, options)
  const attachment = target ? undefined : resolveLink(destination.trim(), path, index.assets, { ...options, note: false })
  if (embed) {
    if (target && !env.portable) return `<span class="embed-slot" data-embed="${escape(target.path)}" data-fragment="${escape(target.fragment)}"></span>`
    if (attachment && /\.(png|jpe?g|webp|gif|avif)$/iu.test(attachment.path)) {
      const size = /^(\d{1,4})(?:x\d{1,4})?$/u.exec(display)
      const width = size ? ` width="${Number(size[1])}"` : ''
      return image(env, attachment.path, size ? attachment.path.split('/').at(-1) : display || destination, width)
    }
  }
  if (env.portable && (target || attachment)) {
    const link = target ? env.portable.note(target) : env.portable.asset(attachment.path)
    return `<a href="${escape(link.href)}">${embed && target ? 'Osadzenie: ' : ''}${escape(label)}</a>${linkHint(link.hint)}`
  }
  if (target) return `<a href="#" data-note="${escape(target.path)}" data-fragment="${escape(target.fragment)}">${escape(label)}</a>`
  if (attachment) return `<a href="${escape(assetUrl(attachment.path))}">${escape(label)}</a>`
  return `<span class="unavailable" title="Plik niedostępny albo nazwa niejednoznaczna">${escape(label)} <small>(niedostępne)</small></span>`
}

function linkHint(hint) {
  return hint ? ` <small class="unavailable">(${escape(hint)})</small>` : ''
}

function image(env, path, alt, width = '') {
  const { src, id } = env.portable ? env.portable.image(path) : { src: assetUrl(path) }
  const anchor = id ? ` id="${escape(id)}"` : ''
  return `<img loading="lazy" src="${escape(src)}" alt="${escape(alt)}"${width}${anchor}>`
}

md.inline.ruler.before('link', 'obsidian', (state, silent) => {
  const start = state.pos
  const tail = state.src.slice(start, state.posMax)
  const wiki = /^(?<embed>!)?\[\[([^\]\r\n]+)\]\]/u.exec(tail)
  const mark = /^==(?=\S)([^\n]+?)==/u.exec(tail)
  const comment = /^%%[\s\S]*?%%/u.exec(tail)
  const tag = /^#([\p{L}\p{N}_/-]*[\p{L}_-][\p{L}\p{N}_/-]*)/u.exec(tail)
  const isTag = start === 0 || /\s|\(/u.test(state.src[start - 1]) ? tag : null
  if (wiki) {
    if (!silent) {
      const token = state.push('wikilink', '', 0)
      token.content = wiki[2]
      token.meta = { embed: Boolean(wiki.groups?.embed) }
    }
    state.pos += wiki[0].length
    return true
  }
  if (comment) {
    state.pos += comment[0].length
    return true
  }
  const styled = mark ?? isTag
  if (styled) {
    if (!silent) {
      const token = state.push(mark ? 'highlight' : 'obsidian_tag', '', 0)
      token.content = mark ? mark[1] : styled[0]
    }
    state.pos += styled[0].length
    return true
  }
  return false
})

md.block.ruler.before('paragraph', 'obsidian_comment', (state, start, end, silent) => {
  const first = state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start]).trim()
  if (!first.startsWith('%%')) return false
  for (let line = start; line < end; line++) {
    const text = line === start ? first.slice(2) : state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]).trim()
    if (/^[\s\S]*%%$/u.test(text)) {
      if (!silent) {
        state.env.commentLines?.push([start, line + 1])
        state.line = line + 1
      }
      return true
    }
    if (text.includes('%%')) return false
  }
  return false
})

md.renderer.rules.wikilink = (tokens, i, _options, env) => wikiLink(tokens[i].content, env, tokens[i].meta.embed)
md.renderer.rules.highlight = (tokens, i) => `<mark>${escape(tokens[i].content)}</mark>`
md.renderer.rules.obsidian_tag = (tokens, i) => `<span class="tag">${escape(tokens[i].content)}</span>`
md.renderer.rules.image = (tokens, i, _options, env) => {
  const token = tokens[i]
  const target = resolveLink(token.attrGet('src') ?? '', env.path, env.index.assets, { note: false, vaultPrefix: env.index.vaultPrefix })
  const alt = md.renderer.renderInlineAsText(token.children ?? [], md.options, env)
  if (env.portable && target && /\.pdf$/iu.test(target.path)) {
    const link = env.portable.asset(target.path)
    return `<a href="${escape(link.href)}">${escape(alt || target.path)}</a>${linkHint(link.hint)}`
  }
  return target
    ? image(env, target.path, alt)
    : `<span class="unavailable">${escape(alt) || 'Obraz'} (niedostępne)</span>`
}
md.renderer.rules.checkbox = (tokens, i, _options, env) => env.portable
  ? `<span class="checkbox">${tokens[i].meta.checked ? '☑' : '☐'}</span> `
  : `<input type="checkbox" aria-label="Zadanie" disabled${tokens[i].meta.checked ? ' checked' : ''}> `
md.renderer.rules.link_close = (tokens, i, options, _env, renderer) =>
  renderer.renderToken(tokens, i, options) + linkHint(tokens[i].meta?.atlasHint)
md.renderer.rules.callout_title = (tokens, i) => `<div class="callout-title">${escape(tokens[i].content)}</div>`

export function slug(text) {
  return text.trim().normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/gu, '-')
}
export const fragmentKey = (fragment) => fragment.startsWith('^') ? 'block-' + fragment.slice(1) : slug(fragment)
const calloutTypes = {
  note: 'Notatka', info: 'Informacja', tip: 'Wskazówka', warning: 'Uwaga',
  danger: 'Niebezpieczeństwo', important: 'Ważne', quote: 'Cytat',
}

md.core.ruler.after('inline', 'public_notes', (state) => {
  const env = state.env
  const tokens = state.tokens
  const quotes = []
  const headingCounts = new Map()
  for (const [i, token] of tokens.entries()) {
    if (env.sourceMap && token.map && token.tag) token.attrSet('data-note-lines', token.map.join(':'))
    if (token.type === 'blockquote_open') {
      const inline = tokens[i + 2]
      const match = inline?.type === 'inline' && /^\[!([\w-]+)\][+-]?[ \t]*([^\n]*)(?:\n|$)/u.exec(inline.content)
      quotes.push(Boolean(match))
      if (match) {
        token.tag = 'aside'
        token.attrSet('class', 'callout')
        token.attrSet('data-tone', match[1].toLowerCase())
        const title = new state.Token('callout_title', '', 0)
        title.content = match[2].trim() || (calloutTypes[match[1].toLowerCase()] ?? match[1])
        inline.children = [title]
        const body = inline.content.slice(match[0].length)
        if (body) md.inline.parse(body, md, env, inline.children)
      }
    } else if (token.type === 'blockquote_close' && quotes.pop()) {
      token.tag = 'aside'
    } else if (token.type === 'heading_open' && tokens[i + 1]?.type === 'inline') {
      const label = tokens[i + 1].children?.map((child) => child.content).join('') ?? tokens[i + 1].content
      const key = slug(label) || 'sekcja'
      const count = (headingCounts.get(key) ?? 0) + 1
      headingCounts.set(key, count)
      token.attrSet('id', count === 1 ? key : `${key}-${count}`)
    } else if (token.type === 'list_item_open') {
      const inline = tokens[i + 2]
      const item = inline?.type === 'inline' && /^\[([ xX])\][ \t]+/u.exec(inline.content)
      if (item) {
        const checkbox = new state.Token('checkbox', '', 0)
        checkbox.meta = { checked: item[1].toLowerCase() === 'x' }
        inline.children = [checkbox]
        md.inline.parse(inline.content.slice(item[0].length), md, env, inline.children)
        token.attrSet('class', 'task')
      }
    }
    if (token.type !== 'inline' || !token.children) continue
    const last = token.children.at(-1)
    const block = last?.type === 'text' && /(?:^|\s)\^([\w-]+)$/u.exec(last.content)
    const parent = tokens[i - 1]
    if (block && last && parent?.type === 'paragraph_open') {
      parent.attrSet('id', `block-${block[1]}`)
      last.content = last.content.slice(0, block.index)
    }
    const links = []
    for (const child of token.children) {
      if (child.type === 'link_open') {
        links.push(child)
        const href = child.attrGet('href') ?? ''
        const options = { vaultPrefix: env.index.vaultPrefix }
        const resolved = resolveLink(href, env.path, env.index.notes, options)
        const asset = resolved ? undefined : resolveLink(href, env.path, env.index.assets, { ...options, note: false })
        if (env.portable && (resolved || asset)) {
          const link = resolved ? env.portable.note(resolved) : env.portable.asset(asset.path)
          child.attrSet('href', link.href)
          child.meta = { atlasHint: link.hint }
        } else if (resolved) {
          child.attrSet('href', '#')
          child.attrSet('data-note', resolved.path)
          child.attrSet('data-fragment', resolved.fragment)
        } else if (asset) {
          child.attrSet('href', assetUrl(asset.path))
        } else if (!/^(?:https?:\/\/|mailto:)/iu.test(href)) {
          child.tag = 'span'
          child.attrs = [['class', 'unavailable'], ['title', 'Plik niedostępny']]
          if (env.portable) child.meta = { atlasHint: 'niedostępne' }
        }
      } else if (child.type === 'link_close') {
        const start = links.pop()
        child.tag = start?.tag ?? child.tag
        child.meta = start?.meta ?? null
      }
    }
  }
})

export function noteHeadings(note, index) {
  const tokens = md.parse(splitFrontmatter(note.text).body, { path: note.path, index })
  return tokens.flatMap((token, i) => {
    const id = token.attrGet('id')
    if (token.type !== 'heading_open' || !id) return []
    const inline = tokens[i + 1]
    const label = inline.children?.map((part) => part.content).join('').trim() || inline.content || id
    const fragment = slug(label) === id && !/[\[\]|\r\n]/u.test(label) ? label : id
    return [{ fragment, label }]
  })
}
