import DOMPurify from 'dompurify'
import { CORE_SCHEMA, load } from 'js-yaml'
import { fragmentKey, md, splitFrontmatter } from '../shared/markdown.mjs'
import { element, noteName } from './common'
import type { Note, NoteIndex } from './types'

export { noteHeadings, splitFrontmatter } from '../shared/markdown.mjs'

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
  const key = fragmentKey(fragment)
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
