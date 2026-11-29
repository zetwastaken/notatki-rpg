import { autocompletion, insertCompletionText, pickedCompletion, type Completion } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { resolveLink } from '../shared/links.mjs'
import { button, element, noteName, select, sortPolish } from './common'
import { frontmatterEnd } from './live-markdown'
import { noteHeadings } from './markdown'
import type { Note, NoteIndex } from './types'

const fold = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ł', 'l')
const invalidTarget = /[#[\]|]/u
const catalogCache = new WeakMap<NoteIndex, Array<{ path: string; label: string; folder: string; nameKey: string; pathKey: string }>>()

function resolve(target: string, from: string, index: NoteIndex) {
  return resolveLink(target, from, index.notes, { wiki: true, vaultPrefix: index.vaultPrefix })
}

function linkTarget(path: string, from: string, index: NoteIndex) {
  const relative = path.replace(/\.md$/iu, '')
  const depth = from.split('/').length - 1
  return [noteName(path), relative, index.vaultPrefix && `${index.vaultPrefix}/${relative}`,
    (depth ? '../'.repeat(depth) : './') + relative,
    (depth ? '../'.repeat(depth) : './') + path,
  ].find((candidate): candidate is string => Boolean(candidate && !invalidTarget.test(candidate)
    && resolve(candidate, from, index)?.path === path))
}

function searchNotes(query: string, from: string, index: NoteIndex) {
  let entries = catalogCache.get(index)
  if (!entries) {
    entries = index.notes.map((path) => {
      const label = noteName(path)
      const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      return { path, label, folder, nameKey: fold(label), pathKey: fold(path) }
    })
    catalogCache.set(index, entries)
  }
  const key = fold(query.trim())
  const rank = ({ nameKey, pathKey }: typeof entries[number]) => {
    if (nameKey === key) return 0
    if (nameKey.startsWith(key)) return 1
    if (nameKey.includes(key)) return 2
    return pathKey.includes(key) ? 3 : 4
  }
  const matches = entries.map((entry) => ({ entry, rank: rank(entry) })).filter((match) => match.rank < 4)
  matches.sort((a, b) => a.rank - b.rank || sortPolish(a.entry.label, b.entry.label) || sortPolish(a.entry.folder, b.entry.folder))
  const results = []
  for (const { entry } of matches) {
    const target = linkTarget(entry.path, from, index)
    if (target) results.push({ label: entry.label, folder: entry.folder || 'Katalog graczy', target })
    if (results.length === 8) break
  }
  return results
}

function wikiQuery(state: EditorState, pos: number) {
  if (pos < state.field(frontmatterEnd)) return
  const line = state.doc.lineAt(pos)
  const match = /\[\[([^\[\]|]*)$/u.exec(line.text.slice(0, pos - line.from))
  if (!match) return
  const from = line.from + match.index
  const escapes = /\\+$/u.exec(line.text.slice(0, match.index))?.[0].length ?? 0
  if (escapes % 2) return
  for (let node = syntaxTree(state).resolveInner(from, 1); node.parent; node = node.parent) {
    if (['FencedCode', 'CodeBlock', 'InlineCode', 'URL', 'LinkReference'].includes(node.name)) return
  }
  return { from, text: match[1] }
}

function applyLink(view: EditorView, completion: Completion, target: string) {
  const { state } = view
  const cursor = state.selection.main.head
  const query = wikiQuery(state, cursor)
  if (!query) return
  const rest = state.sliceDoc(cursor, state.doc.lineAt(cursor).to)
  const closed = /^([^\[\]]*)\]\]/u.exec(rest)
  const alias = closed?.[1].match(/\|.*$/u)?.[0] ?? ''
  const trailing = closed?.[0] ?? /^\]/u.exec(rest)?.[0] ?? ''
  const insert = `[[${target}${alias}]]`
  view.dispatch({
    ...insertCompletionText(state, insert, query.from, cursor + trailing.length),
    annotations: pickedCompletion.of(completion),
  })
}

export function wikiCompletion(path: string, getIndex: () => NoteIndex, getNote: (path: string) => Promise<Note>) {
  const option = (label: string, detail: string, target: string): Completion => ({
    label, detail, apply: (view, completion) => applyLink(view, completion, target),
  })
  return autocompletion({
    icons: false,
    maxRenderedOptions: 8,
    aboveCursor: true,
    interactionDelay: 0,
    override: [async (context) => {
      const query = wikiQuery(context.state, context.pos)
      if (!query) return null
      const index = getIndex()
      const hash = query.text.indexOf('#')
      if (hash < 0) return {
        from: query.from, filter: false,
        options: searchNotes(query.text, path, index).map(({ label, folder, target }) => option(label, folder, target)),
      }
      const destination = query.text.slice(0, hash)
      const target = destination ? resolve(destination, path, index)?.path : path
      if (!target) return null
      const section = fold(query.text.slice(hash + 1).trim())
      try {
        const note = target === path
          ? { path, text: context.state.doc.toString(), revision: '' } : await getNote(target)
        if (context.aborted) return null
        return {
          from: query.from, filter: false,
          options: noteHeadings(note, index)
            .filter(({ fragment, label }) => fold(label).includes(section) || fold(fragment).includes(section))
            .slice(0, 8).map(({ fragment, label }) => option(label, noteName(target), `${destination}#${fragment}`)),
        }
      } catch { return null }
    }],
  })
}

export function wikiPicker(root: HTMLElement) {
  const dialog = select<HTMLDialogElement>(root, '#wiki-picker')
  const input = select<HTMLInputElement>(dialog, 'input')
  const results = select(dialog, '#wiki-results')
  let editor: EditorView | undefined
  let choose: (() => void) | undefined
  let render: (() => void) | undefined
  const restoreEditor = () => {
    if (dialog.open) return
    editor?.focus()
    editor = undefined
    choose = undefined
    render = undefined
  }
  const close = () => {
    dialog.close()
    restoreEditor()
  }
  select(dialog, '[data-close]').addEventListener('click', close)
  input.addEventListener('input', () => render?.())
  dialog.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Enter' && event.target === input && choose) {
      event.preventDefault()
      choose()
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = [...results.querySelectorAll('button')]
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowUp' && i === 0 ? input : items[i + (event.key === 'ArrowDown' ? 1 : -1)]
    if (next && (i >= 0 || event.target === input)) {
      event.preventDefault()
      next.focus()
    }
  })
  dialog.addEventListener('close', restoreEditor)
  return (view: EditorView, path: string, getIndex: () => NoteIndex) => {
    editor = view
    const range = view.state.selection.main
    const selected = view.state.sliceDoc(range.from, range.to).trim()
    input.value = selected.length < 70 && !/[\r\n]/u.test(selected) && searchNotes(selected, path, getIndex()).length
      ? selected : ''
    render = () => {
      const matches = searchNotes(input.value, path, getIndex())
      const selectTarget = (target: string) => {
        const { from, to } = view.state.selection.main
        const text = view.state.sliceDoc(from, to)
        const alias = text.trim()
        const useAlias = Boolean(alias && !/[\r\n\[\]|]/u.test(alias))
        const link = `[[${target}${useAlias ? `|${alias}` : ''}]]`
        const leading = useAlias ? text.slice(0, text.length - text.trimStart().length) : ''
        const trailing = useAlias ? text.slice(text.trimEnd().length) : ''
        const insert = leading + link + trailing
        const start = text && !useAlias ? to : from
        const separator = text && !useAlias && !/\s$/u.test(text) ? ' ' : ''
        view.dispatch({
          changes: { from: start, to, insert: separator + insert },
          selection: { anchor: start + separator.length + insert.length },
          scrollIntoView: true, userEvent: 'input',
        })
        close()
      }
      choose = matches[0] ? () => selectTarget(matches[0].target) : undefined
      results.replaceChildren(...matches.map(({ label, folder, target }) => {
        const item = button('', () => selectTarget(target), 'wiki-result')
        item.append(element('strong', '', label), element('small', 'muted', folder))
        return item
      }))
      if (!matches.length) results.append(element('p', 'muted', 'Brak pasujących notatek.'))
    }
    render()
    dialog.showModal()
    input.select()
  }
}
