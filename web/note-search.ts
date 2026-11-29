import { button, element, errorMessage, noteName, Reader, select } from './common'

type PreviewRun = { text: string; styles: string[]; matched?: boolean }
export type SearchHit = { line: number; column: number; before: string; term: string; after: string; preview?: PreviewRun[] }
export type SearchTarget = { query: string; hit?: SearchHit }
type NoteMatch = {
  path: string; titleMatch?: { from: number; to: number }; hits: SearchHit[]; count: number
}
type SearchResponse = { notes: NoteMatch[]; total: number }

export function markText(container: HTMLElement, before: string, term: string, after: string) {
  const mark = element('mark', 'note-search-mark', term)
  container.append(before, mark, after)
  return mark
}

const previewFormats = new Map<string, readonly ['strong' | 'em' | 's' | 'code' | 'span', string]>([
  ['strong', ['strong', '']], ['em', ['em', '']], ['s', ['s', '']], ['code', ['code', '']],
  ['link', ['span', 'note-search-link']], ['highlight', ['span', 'note-search-format-highlight']],
])

function drawPreview(control: HTMLButtonElement, { preview, before, term, after }: SearchHit) {
  if (!preview) return markText(control, before, term, after)
  for (const { text, styles, matched } of preview) {
    let content: Node = matched ? element('mark', 'note-search-mark', text) : document.createTextNode(text)
    for (const style of [...styles].reverse()) {
      const format = previewFormats.get(style)
      if (!format) continue
      const wrapper = element(...format)
      wrapper.append(content)
      content = wrapper
    }
    control.append(content)
  }
}

export function noteSearch(root: HTMLElement, open: (path: string, target: SearchTarget) => void) {
  const input = select<HTMLInputElement>(root, '#note-search')
  const clear = select<HTMLButtonElement>(root, '#note-search-clear')
  const catalog = select(root, '#notes-list')
  const results = select(root, '#note-search-results')
  const status = select(root, '#note-search-status')
  const list = select(root, '#note-search-list')
  let timer: number | undefined
  let pending: AbortController | undefined
  let first: HTMLButtonElement | undefined
  let openFirst = false

  function drawNote(query: string, { path, titleMatch, hits, count }: NoteMatch) {
    const group = element('section', 'note-search-group')
    const name = noteName(path)
    const heading = element('h3')
    const title = button('', () => open(path, { query, hit: titleMatch ? undefined : hits[0] }), 'note-search-name')
    const label = element('span')
    if (titleMatch) markText(label, name.slice(0, titleMatch.from), name.slice(titleMatch.from, titleMatch.to), name.slice(titleMatch.to))
    else label.textContent = name
    title.append(label)
    const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')))
    if (folder) title.append(element('span', 'note-search-folder', folder))
    heading.append(title)
    group.append(heading)
    first ??= title

    function drawHit(hit: SearchHit) {
      const control = button('', () => open(path, { query, hit }), 'note-search-hit')
      drawPreview(control, hit)
      return control
    }
    group.append(...hits.slice(0, 3).map(drawHit))
    if (hits.length > 3) {
      const more = element('details', 'note-search-more')
      more.append(element('summary', 'muted', `Więcej trafień (${hits.length - 3})`), ...hits.slice(3).map(drawHit))
      group.append(more)
    }
    if (count > hits.length) group.append(element('p', 'muted', 'Zawęź frazę, aby zobaczyć dalsze trafienia.'))
    return group
  }

  async function search(query: string) {
    timer = undefined
    const controller = new AbortController()
    pending = controller
    try {
      const { notes, total } = await new Reader<SearchResponse>(`/api/notes/search?q=${encodeURIComponent(query)}`).get(controller.signal)
      if (controller.signal.aborted) return
      status.textContent = total ? `Wyniki w ${total} ${total === 1 ? 'notatce' : 'notatkach'}.` : 'Brak wyników.'
      list.replaceChildren(...notes.map((match) => drawNote(query, match)))
      if (notes.length < total) list.append(element('p', 'muted', 'Zawęź frazę, aby zobaczyć dalsze wyniki.'))
      if (openFirst) first?.click()
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = errorMessage(error)
    } finally {
      if (controller === pending) pending = undefined
    }
  }

  function update() {
    window.clearTimeout(timer)
    timer = undefined
    pending?.abort()
    pending = undefined
    openFirst = false
    first = undefined
    const query = input.value.trim()
    catalog.hidden = Boolean(query)
    results.hidden = !query
    results.scrollTop = 0
    clear.hidden = !input.value
    list.replaceChildren()
    status.textContent = query ? 'Wyszukiwanie…' : ''
    if (query) timer = window.setTimeout(() => void search(query), 220)
  }

  function clearSearch() {
    input.value = ''
    update()
  }

  function reset() {
    clearSearch()
    input.focus()
  }

  input.addEventListener('input', (event) => { if (!(event as InputEvent).isComposing) update() })
  input.addEventListener('compositionend', update)
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || !input.value) return
    if (event.key === 'Escape') {
      event.preventDefault()
      reset()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (first) first.click()
      else if (input.value.trim()) {
        openFirst = true
        if (!pending) {
          window.clearTimeout(timer)
          void search(input.value.trim())
        }
      }
    }
  })
  clear.addEventListener('click', reset)
  return { refresh: update, clear: clearSearch }
}
