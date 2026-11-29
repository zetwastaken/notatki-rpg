import DOMPurify from 'dompurify'
import { CORE_SCHEMA, load } from 'js-yaml'
import { fragmentKey, md, splitFrontmatter } from '../shared/markdown.mjs'
import { foldSearch, searchExcerpt, searchRanges, sourceLines } from '../shared/note-search.mjs'
import { element, noteName } from './common'
import { markText, type SearchHit, type SearchTarget } from './note-search'
import type { Note, NoteIndex } from './types'

export { noteHeadings, splitFrontmatter } from '../shared/markdown.mjs'

function render(note: Note, index: NoteIndex, sourceMap = false) {
  const { body, yaml } = splitFrontmatter(note.text)
  const pane = element('div', 'prose')
  pane.innerHTML = DOMPurify.sanitize(md.render(body, { path: note.path, index, sourceMap }), {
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
  const key = fragmentKey(fragment)
  return Array.from(pane.querySelectorAll<HTMLElement>('[id]')).find((item) => item.id === key)
}

export function scrollToFragment(pane: HTMLElement, fragment: string) {
  const target = fragment ? findFragment(pane, fragment) : undefined
  target?.scrollIntoView({ block: 'start' })
  return target
}

function highlight(container: HTMLElement, needle: string, occurrence = 0, expectedCount?: number) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; offset: number }[] = []
  let text = ''
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest('.embed-slot')) continue
    nodes.push({ node, offset: text.length })
    text += node.data
  }
  const ranges = [...searchRanges(text, needle)]
  const range = ranges[occurrence]
  if (!range || (expectedCount !== undefined && expectedCount !== ranges.length)) return
  let first: HTMLElement | undefined
  for (const { node, offset } of nodes) {
    const from = Math.max(0, range.from - offset)
    const to = Math.min(node.length, range.to - offset)
    if (from >= to) continue
    const mark = element('mark', 'note-search-mark', node.data.slice(from, to))
    node.splitText(to)
    node.splitText(from).replaceWith(mark)
    first ??= mark
  }
  return first
}

function currentSearchHit(lines: string[], needle: string, original: SearchHit) {
  const matches = (line: number) => searchRanges(lines[line] ?? '', needle)
  function sameExcerpt(line: number, range: { from: number; to: number }) {
    const excerpt = searchExcerpt(lines[line], range)
    return excerpt.before === original.before && excerpt.after === original.after
  }
  const exact = [...matches(original.line)].find((range) =>
    range.from === original.column && sameExcerpt(original.line, range))
  if (exact) return { line: original.line, ...exact }
  // The note can change between searching and opening, for example during an Obsidian sync.
  const distance = Math.max(original.line, lines.length - original.line - 1)
  for (let delta = 0; delta <= distance; delta++) {
    for (const line of delta ? [original.line - delta, original.line + delta] : [original.line]) {
      for (const range of matches(line)) {
        if (sameExcerpt(line, range)) return { line, ...range }
      }
    }
  }
}

export function noteSourceBlocks(pane: HTMLElement, text: string) {
  const offset = sourceLines(splitFrontmatter(text).prefix).length - 1
  return [...pane.querySelectorAll<HTMLElement>('[data-note-lines]')].map((block) => {
    const [start, end] = block.dataset.noteLines!.split(':').map((line) => offset + Number(line))
    return { block, start, end }
  })
}

export function revealNoteSearch(preview: HTMLElement, title: HTMLElement, text: string, { query, hit }: SearchTarget) {
  const needle = foldSearch(query)
  const pane = preview.querySelector<HTMLElement>(':scope > .prose')
  if (!pane) return
  if (!hit) {
    preview.scrollTop = 0
    return highlight(title, needle)
  }
  const lines = sourceLines(text)
  const current = currentSearchHit(lines, needle, hit)
  if (!current) return
  const blocks = noteSourceBlocks(pane, text)
  const containing = blocks.filter(({ start, end }) => start <= current.line && end > current.line)
    .reduce<(typeof blocks)[number] | undefined>((best, next) =>
      !best || next.end - next.start <= best.end - best.start ? next : best, undefined)
  if (containing) {
    const { block, start, end } = containing
    const ranges = lines.slice(start, end).flatMap((text, index) =>
      [...searchRanges(text, needle)].map(({ from }) => ({ line: start + index, from })))
    const ordinal = ranges.findIndex(({ line, from }) => line === current.line && from === current.from)
    const inTitle = block.classList.contains('note-title-anchor')
    const mark = highlight(inTitle ? title : block, needle, ordinal, ranges.length)
    if (mark) {
      if (inTitle) preview.scrollTop = 0
      return mark
    }
  }
  const source = element('div', 'note-search-source')
  const excerpt = searchExcerpt(lines[current.line], current)
  const code = element('code')
  const mark = markText(code, excerpt.before, excerpt.term, excerpt.after)
  source.append(element('small', 'muted', `Markdown · wiersz ${current.line + 1}`), code)
  let anchor = containing?.block ?? blocks.find(({ start }) => start > current.line)?.block
  while (anchor?.parentElement && anchor.parentElement !== pane) anchor = anchor.parentElement
  if (anchor) anchor.before(source)
  else pane.append(source)
  return mark
}

export function notePreview(note: Note, index: NoteIndex, fetchNote: (path: string) => Promise<Note>) {
  const pane = render(note, index, true)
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
