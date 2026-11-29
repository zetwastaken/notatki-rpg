import { ChangeSet, Compartment, Prec, StateEffect, StateField, Text, type EditorState } from '@codemirror/state'
import { gutter, GutterMarker, ViewPlugin, type EditorView } from '@codemirror/view'
import { button, element, errorMessage, readStorage, Reader, select, toggle, writeStorage } from './common'
import { previewAuthors } from './note-author-preview'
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
const authorState = StateField.define<(Attribution & { savedDoc: Text; savedRuns: AuthorRun[] }) | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(authorSnapshot)) continue
      if (!effect.value) return null
      const { text, attribution } = effect.value
      const savedDoc = Text.of(text.split('\n'))
      const snapshot = { ...attribution, savedDoc, savedRuns: attribution.runs }
      const shown = transaction.state.doc.toString()
      if (text === shown) return snapshot
      const changes = ChangeSet.of(reconcileText(text, shown), text.length)
      return { ...snapshot, runs: mapRuns(attribution.runs, savedDoc, transaction.newDoc, changes) }
    }
    if (!value || !transaction.docChanged) return value
    if (transaction.newDoc.eq(value.savedDoc)) return { ...value, runs: value.savedRuns }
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

function authorMarker(change: Change, showName: boolean, open: (id: string) => void) {
  const { actor, id, at } = change
  const control = showName
    ? button(actor.name, () => open(id), 'note-author-marker note-author-name')
    : element('span', 'note-author-marker')
  if (!showName) control.setAttribute('aria-hidden', 'true')
  control.title = `${actor.name} · ${date.format(new Date(at))}`
  control.style.setProperty('--actor-color', actor.color)
  return control
}

class AuthorMarker extends GutterMarker {
  constructor(readonly change: Change, readonly showName: boolean, readonly open: (id: string) => void) { super() }

  eq(other: AuthorMarker) {
    return this.change.id === other.change.id && this.change.actor.name === other.change.actor.name
      && this.change.actor.color === other.change.actor.color && this.showName === other.showName
  }

  toDOM() {
    return authorMarker(this.change, this.showName, this.open)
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
        if (!change || !run) return null
        const prior = line === run.from ? runAt(data.runs, line - 1) : run
        const previous = prior && data.changes.get(prior.change)
        return new AuthorMarker(change, change.actor.id !== previous?.actor.id, open)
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
  private readonly status: HTMLElement
  private readonly previewHost: HTMLElement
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
  private renderedPane?: HTMLElement
  private preview?: { pane: HTMLElement; text: string }
  private clearPreview?: () => void

  constructor(root: HTMLElement, private resolvePlayer: (player: Player) => Player, private open: (id: string) => void) {
    this.control = select(root, '#note-authors-toggle')
    this.status = select(root, '#note-author-status')
    this.previewHost = select(root, '#note-preview')
    this.gutter = authorGutter(open)
    this.control.addEventListener('click', () => {
      this.enabled = !this.enabled
      writeStorage('noteAuthors', this.enabled)
      this.render()
      void this.refresh()
    })
  }

  extension() { return [authorState, this.compartment.of([])] }

  update(note?: Note, editor?: EditorView, preview?: { pane: HTMLElement; text: string }) {
    if (note?.path !== this.note?.path) {
      this.reader = note ? new Reader(`/api/notes/authors?path=${encodeURIComponent(note.path)}`) : undefined
      this.data = undefined
      this.problem = ''
      this.loading = false
    }
    const changed = note?.revision !== this.note?.revision || note?.path !== this.note?.path
    this.note = note
    this.editor = editor
    this.preview = preview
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
    const { note, editor, data, preview } = this
    const visible = Boolean(note && this.enabled)
    this.control.hidden = !note
    toggle(this.control, this.enabled)
    const changes = visible ? (data?.changes ?? []).map((change) => ({
      ...change, actor: this.resolvePlayer(change.actor),
    })) : []
    const runs = visible && data?.revision === note?.revision ? data?.runs ?? [] : []
    const key = JSON.stringify([visible, note?.path, note?.revision, data?.revision, changes, this.problem])
    if (key === this.key && editor === this.renderedEditor && preview?.pane === this.renderedPane) return
    this.key = key
    this.renderedEditor = editor
    this.renderedPane = preview?.pane
    const byId = new Map(changes.map((item) => [item.id, item]))
    if (editor) editor.dispatch({ effects: [
      this.compartment.reconfigure(runs.length ? this.gutter : []),
      authorSnapshot.of(note && runs.length ? {
        text: normalizedNote(note.text), attribution: { runs, changes: byId },
      } : null),
    ] })
    this.clearPreview?.()
    this.clearPreview = undefined
    if (preview && note && runs.length) {
      const before = normalizedNote(note.text)
      const after = normalizedNote(preview.text)
      const mapped = before === after ? runs : mapRuns(runs, Text.of(before.split('\n')), Text.of(after.split('\n')),
        ChangeSet.of(reconcileText(before, after), before.length))
      this.clearPreview = previewAuthors(this.previewHost, preview.pane, preview.text, mapped, byId,
        (change, showName) => authorMarker(change, showName, this.open))
    }
    this.status.textContent = !visible || runs.length ? '' : this.problem || (data?.revision === note?.revision
      ? 'Brak zapisanych autorów wierszy.' : 'Wczytywanie autorów…')
  }
}
