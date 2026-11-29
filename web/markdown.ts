import MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import DOMPurify from 'dompurify'
import { CORE_SCHEMA, load } from 'js-yaml'
import { resolveLink } from '../shared/links.mjs'
import { assetUrl, element, noteName } from './common'
import type { Note, NoteIndex } from './types'

type Context = { path: string; index: NoteIndex }
type Target = { path: string; fragment: string }
const md = new MarkdownIt({ html: false, linkify: false })
const escape = md.utils.escapeHtml

export function splitFrontmatter(source: string) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/mu.exec(source)
  if (match?.index === 0) return { prefix: match[0], yaml: match[1], body: source.slice(match[0].length) }
  return { prefix: '', yaml: '', body: source.replace(/^\uFEFF/u, '') }
}

function wikiLink(raw: string, { path, index }: Context, embed: boolean) {
  const [destination, ...parts] = raw.split('|')
  const display = parts.join('|').trim()
  const options = { wiki: true, vaultPrefix: index.vaultPrefix }
  const target = resolveLink(destination.trim(), path, index.notes, options)
  const attachment = target ? undefined : resolveLink(destination.trim(), path, index.assets, { ...options, note: false })
  if (embed) {
    if (target) return `<span class="embed-slot" data-embed="${escape(target.path)}" data-fragment="${escape(target.fragment)}"></span>`
    if (attachment && /\.(png|jpe?g|webp|gif|avif)$/iu.test(attachment.path)) {
      const size = /^(\d{1,4})(?:x\d{1,4})?$/u.exec(display)
      const width = size ? ` width="${Number(size[1])}"` : ''
      return `<img loading="lazy" src="${escape(assetUrl(attachment.path))}" alt="${escape(size ? attachment.path.split('/').at(-1)! : display || destination)}"${width}>`
    }
  }
  const label = display || (destination.startsWith('#') ? destination.slice(1) : destination)
  if (target) return `<a href="#" data-note="${escape(target.path)}" data-fragment="${escape(target.fragment)}">${escape(label)}</a>`
  if (attachment) return `<a href="${escape(assetUrl(attachment.path))}">${escape(label)}</a>`
  return `<span class="unavailable" title="Plik niedostępny albo nazwa niejednoznaczna">${escape(label)} <small>(niedostępne)</small></span>`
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
      if (!silent) state.line = line + 1
      return true
    }
    if (text.includes('%%')) return false
  }
  return false
})

md.renderer.rules.wikilink = (tokens, i, _options, env) => wikiLink(tokens[i].content, env, tokens[i].meta.embed)
md.renderer.rules.highlight = (tokens, i) => `<mark>${escape(tokens[i].content)}</mark>`
md.renderer.rules.obsidian_tag = (tokens, i) => `<span class="tag">${escape(tokens[i].content)}</span>`
md.renderer.rules.image = (tokens, i, _options, env: Context) => {
  const token = tokens[i]
  const target = resolveLink(token.attrGet('src') ?? '', env.path, env.index.assets, { note: false, vaultPrefix: env.index.vaultPrefix })
  const alt = escape(md.renderer.renderInlineAsText(token.children ?? [], md.options, env))
  return target
    ? `<img src="${escape(assetUrl(target.path))}" alt="${alt}" loading="lazy">`
    : `<span class="unavailable">${alt || 'Obraz'} (niedostępne)</span>`
}
md.renderer.rules.checkbox = (tokens, i) => `<input type="checkbox" aria-label="Zadanie" disabled${tokens[i].meta.checked ? ' checked' : ''}> `
md.renderer.rules.callout_title = (tokens, i) => `<div class="callout-title">${escape(tokens[i].content)}</div>`

function slug(text: string) {
  return text.trim().normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/gu, '-')
}
const calloutTypes: Record<string, string> = {
  note: 'Notatka', info: 'Informacja', tip: 'Wskazówka', warning: 'Uwaga',
  danger: 'Niebezpieczeństwo', important: 'Ważne', quote: 'Cytat',
}

md.core.ruler.after('inline', 'public_notes', (state) => {
  const env = state.env as Context
  const tokens = state.tokens
  const quotes: boolean[] = []
  const headingCounts = new Map<string, number>()
  for (const [i, token] of tokens.entries()) {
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
    const links: Token[] = []
    for (const child of token.children) {
      if (child.type === 'link_open') {
        links.push(child)
        const href = child.attrGet('href') ?? ''
        const options = { vaultPrefix: env.index.vaultPrefix }
        const resolved = resolveLink(href, env.path, env.index.notes, options)
        const asset = resolved ? undefined : resolveLink(href, env.path, env.index.assets, { ...options, note: false })
        if (resolved) {
          child.attrSet('href', '#')
          child.attrSet('data-note', resolved.path)
          child.attrSet('data-fragment', resolved.fragment)
        } else if (asset) {
          child.attrSet('href', assetUrl(asset.path))
        } else if (!/^(?:https?:\/\/|mailto:)/iu.test(href)) {
          child.tag = 'span'
          child.attrs = [['class', 'unavailable'], ['title', 'Plik niedostępny']]
        }
      } else if (child.type === 'link_close') child.tag = links.pop()?.tag ?? child.tag
    }
  }
})

export function noteHeadings(note: Note, index: NoteIndex) {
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

function render(note: Note, index: NoteIndex) {
  const { body, yaml } = splitFrontmatter(note.text)
  const pane = element('div', 'prose')
  pane.innerHTML = DOMPurify.sanitize(md.render(body, { path: note.path, index }), {
    FORBID_TAGS: ['style', 'form', 'script'],
  })
  if (yaml) {
    try {
      const metadata = load(yaml, { schema: CORE_SCHEMA }) as { tags?: unknown } | null
      const tags = Array.isArray(metadata?.tags) ? metadata.tags : typeof metadata?.tags === 'string' ? [metadata.tags] : []
      const labels = tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 20)
      if (labels.length) {
        const row = element('div', 'tag-row')
        row.append(...labels.map((tag) => element('span', 'tag', tag.startsWith('#') ? tag : '#' + tag)))
        pane.prepend(row)
      }
    } catch { /* Editing keeps YAML byte-for-byte even if it does not parse. */ }
  }
  if (!pane.textContent?.trim() && !pane.querySelector('img, .embed-slot')) {
    pane.append(element('p', 'muted', 'Ta notatka jest pusta.'))
  }
  for (const table of pane.querySelectorAll('table')) {
    const scroll = element('div', 'table-scroll')
    scroll.tabIndex = 0
    scroll.setAttribute('aria-label', 'Tabela')
    table.replaceWith(scroll)
    scroll.append(table)
  }
  return pane
}

function findFragment(pane: HTMLElement, fragment: string) {
  const key = fragment.startsWith('^') ? 'block-' + fragment.slice(1) : slug(fragment)
  return Array.from(pane.querySelectorAll<HTMLElement>('[id]')).find((item) => item.id === key)
}

export function scrollToFragment(pane: HTMLElement, fragment: string) {
  if (fragment) findFragment(pane, fragment)?.scrollIntoView({ block: 'start' })
}

export function notePreview(note: Note, index: NoteIndex, fetchNote: (path: string) => Promise<Note>) {
  const pane = render(note, index)
  let remaining = 12
  async function fill(container: HTMLElement, lineage: string[]) {
    await Promise.all(Array.from(container.querySelectorAll<HTMLElement>('.embed-slot'), async (slot) => {
      const path = slot.dataset.embed
      const unavailable = () => slot.replaceChildren(element('span', 'unavailable', 'Osadzona notatka niedostępna.'))
      if (!path || lineage.includes(path) || lineage.length >= 4 || remaining <= 0) return unavailable()
      remaining--
      try {
        const embedded = render(await fetchNote(path), index)
        const fragment = slot.dataset.fragment
        if (fragment) {
          const selected = findFragment(embedded, fragment)
          if (!selected) return unavailable()
          const items: Element[] = [selected]
          if (/^H[1-6]$/u.test(selected.tagName)) {
            for (let next = selected.nextElementSibling; next; next = next.nextElementSibling) {
              if (/^H[1-6]$/u.test(next.tagName) && next.tagName <= selected.tagName) break
              items.push(next)
            }
          }
          embedded.replaceChildren(...items)
        }
        // Each embed has its own fragment namespace.
        for (const child of embedded.querySelectorAll('[id]')) child.removeAttribute('id')
        const region = element('span', 'embedded-note')
        const title = element('a', 'embedded-title', noteName(path))
        title.href = '#'
        title.dataset.note = path
        title.dataset.fragment = fragment
        region.append(title, embedded)
        slot.replaceChildren(region)
        await fill(embedded, [...lineage, path])
      } catch { unavailable() }
    }))
  }
  void fill(pane, [note.path])
  return pane
}
