import { ChangeSet, Compartment, Prec, StateEffect, StateField, Text, type EditorState } from '@codemirror/state'
import { gutter, GutterMarker, ViewPlugin, type EditorView } from '@codemirror/view'
import { button, element, errorMessage, readStorage, Reader, select, toggle, writeStorage } from './common'
import type { AuthorRun, Change, Note, NoteAuthors, Player } from './types'

const date = new Intl.DateTimeFormat('pl', { dateStyle: 'short', timeStyle: 'short' })
type Attribution = { runs: AuthorRun[]; changes: Map<string, Change> }

export function normalizedNote(text: string) {
  return text.replace(/\r\n?/gu, '\n')
}

export function reconcileText(old: string, desired: string) {
  let from = 0
  while (from < old.length && old[from] === desired[from]) from++
  let end = 0
  while (end < old.length - from && end < desired.length - from && old.at(-1 - end) === desired.at(-1 - end)) end++
  return { from, to: old.length - end, insert: desired.slice(from, desired.length - end) }
}

// Carry authorship forward through complete, unchanged lines only.
function mapRuns(runs: AuthorRun[], before: Text, after: Text, changes: ChangeSet) {
  if (!runs.length || changes.empty) return runs
  const mapped: AuthorRun[] = []
  let i = 0
  changes.iterGaps((oldStart, newStart, length) => {
    const offset = newStart - oldStart
    const oldEnd = oldStart + length
    const start = before.lineAt(oldStart)
    const end = before.lineAt(oldEnd)
    const first = start.number + Number(start.from < oldStart || after.lineAt(newStart).from !== newStart)
    const newEnd = newStart + length
    const last = end.number - Number(end.to > oldEnd || after.lineAt(newEnd).to !== newEnd)
    const destination = first <= last ? after.lineAt(before.line(first).from + offset).number : 0
    while (first <= last && i < runs.length && runs[i].from <= last) {
      const run = runs[i]
      if (run.to >= first) {
        mapped.push({ from: Math.max(first, run.from) + destination - first, to: Math.min(last, run.to) + destination - first, change: run.change })
      }
      if (run.to > last) break
      i++
    }
  })
  return mapped
}

const authorSnapshot = StateEffect.define<{ text: string; attribution: Attribution } | null>()
const authorState = StateField.define<Attribution | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(authorSnapshot)) continue
      if (!effect.value) return null
      const { text, attribution } = effect.value
      const shown = transaction.state.doc.toString()
      if (text === shown) return attribution
      const changes = ChangeSet.of(reconcileText(text, shown), text.length)
      return { ...attribution, runs: mapRuns(attribution.runs, Text.of(text.split('\n')), transaction.state.doc, changes) }
    }
    if (!value || !transaction.docChanged) return value
    return { ...value, runs: mapRuns(value.runs, transaction.startState.doc, transaction.state.doc, transaction.changes) }
  },
})

function runAt(runs: AuthorRun[], line: number) {
  let start = 0
  let end = runs.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (runs[mid].to < line) start = mid + 1
    else end = mid
  }
  const match = runs[start]
  return match?.from <= line ? match : undefined
}

class AuthorMarker extends GutterMarker {
  constructor(readonly change: Change, readonly showName: boolean, readonly open: (id: string) => void) { super() }

  eq(other: AuthorMarker) {
    return this.change.id === other.change.id && this.change.actor.name === other.change.actor.name
      && this.change.actor.color === other.change.actor.color && this.showName === other.showName
  }

  toDOM() {
    const { actor, id, at } = this.change
    const control = this.showName
      ? button(actor.name, () => this.open(id), 'note-author-marker note-author-name')
      : element('span', 'note-author-marker')
    control.title = `${actor.name} · ${date.format(new Date(at))}`
    control.style.setProperty('--actor-color', actor.color)
    return control
  }
}

function authorGutter(open: (id: string) => void) {
  const current = (state: EditorState) => state.field(authorState)
  return [
    Prec.high(gutter({
      class: 'cm-note-authors',
      renderEmptyElements: true,
      lineMarker(view, block) {
        const data = current(view.state)
        if (!data) return null
        const line = view.state.doc.lineAt(block.from).number
        const run = runAt(data.runs, line)
        const change = run && data.changes.get(run.change)
        return change && run ? new AuthorMarker(change, line === run.from, open) : null
      },
      lineMarkerChange: ({ state, startState }) => current(state) !== current(startState),
    })),
    ViewPlugin.define((view) => {
      const parent = view.dom.querySelector('.cm-gutters-before')
      const other = parent?.querySelectorAll('.cm-gutter:not(.cm-note-authors)')
      parent?.removeAttribute('aria-hidden')
      other?.forEach((item) => item.setAttribute('aria-hidden', 'true'))
      return {
        destroy() {
          parent?.setAttribute('aria-hidden', 'true')
          other?.forEach((item) => item.removeAttribute('aria-hidden'))
        },
      }
    }),
  ]
}

export class NoteAuthorship {
  private enabled = readStorage('noteAuthors') === true
  private readonly control: HTMLButtonElement
  private readonly summary: HTMLElement
  private readonly compartment = new Compartment()
  private readonly gutter
  private note?: Note
  private editor?: EditorView
  private reader?: Reader<NoteAuthors>
  private data?: NoteAuthors
  private problem = ''
  private loading = false
  private key = ''
  private renderedEditor?: EditorView

  constructor(root: HTMLElement, private resolvePlayer: (player: Player) => Player, private open: (id: string) => void) {
    this.control = select(root, '#note-authors-toggle')
    this.summary = select(root, '#note-authors')
    this.gutter = authorGutter(open)
    this.control.addEventListener('click', () => {
      this.enabled = !this.enabled
      writeStorage('noteAuthors', this.enabled)
      this.render()
      void this.refresh()
    })
  }

  extension() { return [authorState, this.compartment.of([])] }

  update(note?: Note, editor?: EditorView) {
    if (note?.path !== this.note?.path) {
      this.reader = note ? new Reader(`/api/notes/authors?path=${encodeURIComponent(note.path)}`) : undefined
      this.data = undefined
      this.problem = ''
      this.loading = false
    }
    const changed = note?.revision !== this.note?.revision || note?.path !== this.note?.path
    this.note = note
    this.editor = editor
    this.render()
    if (changed) void this.refresh()
  }

  async refresh() {
    const reader = this.reader
    if (!this.enabled || !reader || this.loading) return
    this.loading = true
    try {
      const data = await reader.get()
      if (reader !== this.reader) return
      this.data = data
      this.problem = ''
    } catch (error) {
      if (reader !== this.reader) return
      this.problem = errorMessage(error)
    } finally {
      if (reader === this.reader) {
        this.loading = false
        this.render()
      }
    }
  }

  private render() {
    const { note, editor, data } = this
    const visible = Boolean(note && this.enabled)
    this.control.hidden = !note
    this.summary.hidden = !visible
    toggle(this.control, this.enabled)
    const changes = visible ? (data?.changes ?? []).map((change) => ({
      ...change, actor: this.resolvePlayer(change.actor),
    })) : []
    const runs = visible && data?.revision === note?.revision ? data?.runs ?? [] : []
    const key = JSON.stringify([visible, note?.path, note?.revision, data?.revision, changes, this.problem])
    if (key === this.key && editor === this.renderedEditor) return
    this.key = key
    this.renderedEditor = editor
    if (editor) editor.dispatch({ effects: [
      this.compartment.reconfigure(runs.length ? this.gutter : []),
      authorSnapshot.of(note && runs.length ? {
        text: normalizedNote(note.text), attribution: { runs, changes: new Map(changes.map((item) => [item.id, item])) },
      } : null),
    ] })
    if (!visible) return
    this.summary.replaceChildren()
    if (!changes.length) {
      this.summary.append(element('p', 'muted', this.problem || (data ? 'Brak zapisanych zmian.' : 'Wczytywanie autorów…')))
      return
    }
    const unique = new Map<string, Change>()
    for (const change of changes) {
      if (!unique.has(change.actor.id)) unique.set(change.actor.id, change)
      if (unique.size >= 4) break
    }
    this.summary.append(element('span', 'muted', 'Ostatnie zmiany'))
    for (const change of unique.values()) {
      const item = button(change.actor.name, () => this.open(change.id), 'player-badge')
      item.title = date.format(new Date(change.at))
      item.style.setProperty('--actor-color', change.actor.color)
      this.summary.append(item)
    }
    if (data?.revision === note?.revision && !runs.length) {
      this.summary.append(element('small', 'muted', 'Autorzy wierszy pojawią się po zapisaniu zmian w Atlasie.'))
    }
  }
}
