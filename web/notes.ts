import { basicSetup } from 'codemirror'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorView, keymap } from '@codemirror/view'
import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import {
  ApiError, button, element, errorMessage, noteName, noteUrl, readStorage, Reader, request,
  select, sortPolish, storedKeys, uuid, writeStorage,
} from './common'
import { notePreview, scrollToFragment, splitFrontmatter } from './markdown'
import { frontmatterEnd, liveMarkdown, obsidianMarkdown } from './live-markdown'
import { toggleInline, toggleLinePrefix } from './note-format'
import { wikiCompletion, wikiPicker } from './wiki-completion'
import { activityHeading } from './activity'
import { mobileSidebar } from './sidebar'
import type { Note, NoteChange, NoteIndex, Player } from './types'

export const emptyIndex: NoteIndex = { notes: [], directories: [], assets: [], templates: [] }
type Draft = { text: string; baseRevision: string; mergeSource?: string }
type State = {
  path: string
  reader: Reader<Note>
  server?: Note
  draft?: Draft
  orphan?: { key: string; draft: Draft }
  conflict?: Note
  timer?: number
  busy?: 'save' | 'delete'
  composing: boolean
  missing?: boolean
  problem?: string
  mutationProblem?: string
  saveRejected?: boolean
}

const tabId = (() => {
  try {
    const value = sessionStorage.getItem('atlas.tab') ?? uuid()
    sessionStorage.setItem('atlas.tab', value)
    return value
  } catch { return uuid() }
})()
const draftPrefix = (path: string) => `draft.${encodeURIComponent(path)}.`
const draftKey = (path: string) => draftPrefix(path) + tabId
function draftPaths() {
  return new Set(storedKeys('draft.').flatMap((key) => {
    try { return [decodeURIComponent(key.slice('draft.'.length, key.lastIndexOf('.')))] }
    catch { return [] }
  }))
}
const lf = (text: string) => text.replace(/\r\n?/gu, '\n')
const highlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, class: 'md-heading' },
  { tag: [tags.link, tags.url], class: 'md-link' },
  { tag: [tags.comment, tags.meta, tags.processingInstruction], class: 'md-syntax' },
  { tag: tags.monospace, class: 'md-code' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
]))

export class NotesView {
  private readonly list: HTMLElement
  private readonly showList: ReturnType<typeof mobileSidebar>
  private readonly search: HTMLInputElement
  private readonly title: HTMLElement
  private readonly message: HTMLElement
  private readonly status: HTMLElement
  private readonly preview: HTMLElement
  private readonly writePane: HTMLElement
  private readonly editorHost: HTMLElement
  private readonly modes = new Compartment()
  private editorMode = readStorage('markdownMode') === 'source' ? 'source' : 'live'
  private readonly openWikiPicker: ReturnType<typeof wikiPicker>
  private readonly previewButton: HTMLButtonElement
  private readonly editButton: HTMLButtonElement
  private readonly saveButton: HTMLButtonElement
  private readonly deleteButton: HTMLButtonElement
  private readonly historyButton: HTMLButtonElement
  private readonly more: HTMLDetailsElement
  private readonly historyDialog: HTMLDialogElement
  private historyReader?: Reader<NoteChange[]>
  private historyKey = ''
  private readonly createDialog: HTMLDialogElement
  private readonly states = new Map<string, State>()
  private readonly embedReaders = new Map<string, Reader<Note>>()
  private index = emptyIndex
  private state?: State
  private editor?: EditorView
  private editing = false
  private fragment = ''
  private notice = ''
  private previewKey?: { text: string; index: NoteIndex; path: string }
  private messageKey?: { path: string; revision?: string; text?: string; draftKey?: string; missingDraft?: boolean }

  constructor(private root: HTMLElement, private refreshIndex: () => Promise<void>, private resolvePlayer: (player: Player) => Player) {
    this.list = select(root, '#notes-list')
    this.showList = mobileSidebar(root, 'notes')
    this.search = select(root, '#note-search')
    this.title = select(root, '#note-title')
    this.message = select(root, '#note-message')
    this.status = select(root, '#note-status')
    this.preview = select(root, '#note-preview')
    this.writePane = select(root, '#note-write')
    this.editorHost = select(root, '#note-editor')
    this.openWikiPicker = wikiPicker(root)
    this.previewButton = select(root, '#note-view')
    this.editButton = select(root, '#note-edit')
    this.saveButton = select(root, '#note-save')
    this.deleteButton = select(root, '#note-delete')
    this.historyButton = select(root, '#note-history-open')
    this.more = select(root, '#note-more')
    this.historyDialog = select(root, '#note-history')
    this.createDialog = select(root, '#create-note')
    this.search.addEventListener('input', () => this.renderList())
    select(root, '#create-open').addEventListener('click', () => this.create('note'))
    select(root, '#create-folder-open').addEventListener('click', () => this.create('folder'))
    this.previewButton.addEventListener('click', () => {
      if (this.state) void this.save(this.state)
      this.mode(false)
      this.editButton.focus({ preventScroll: true })
    })
    this.editButton.addEventListener('click', () => this.mode(true))
    this.saveButton.addEventListener('click', () => { if (this.state) void this.save(this.state, true) })
    this.deleteButton.addEventListener('click', () => { if (this.state) void this.remove(this.state) })
    this.historyButton.addEventListener('click', () => this.openHistory())
    select(root, '#note-history-close').addEventListener('click', () => this.historyDialog.close())
    const modeButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-editor-mode]')]
    const showMode = () => modeButtons.forEach((control) =>
      control.setAttribute('aria-pressed', String(control.dataset.editorMode === this.editorMode)))
    for (const control of modeButtons) {
      control.addEventListener('mousedown', (event) => event.preventDefault())
      control.addEventListener('click', () => {
        this.editorMode = control.dataset.editorMode === 'source' ? 'source' : 'live'
        writeStorage('markdownMode', this.editorMode)
        this.editor?.dispatch({ effects: this.modes.reconfigure(this.editorMode === 'live' ? liveMarkdown : []) })
        showMode()
      })
    }
    showMode()
    const toolbar = select(root, '#markdown-tools')
    const tools = [
      { label: 'Link', shortcut: 'K', run: (view: EditorView) => this.link(view) },
      { label: 'Pogrubienie', icon: 'B', shortcut: 'B', run: (view: EditorView) => toggleInline(view, '**') },
      { label: 'Kursywa', icon: '𝑰', shortcut: 'I', run: (view: EditorView) => toggleInline(view, '*') },
      { label: 'Wyróżnij', run: (view: EditorView) => toggleInline(view, '==') },
      { label: 'Nagłówek', icon: 'H₂', run: (view: EditorView) => toggleLinePrefix(view, '## ') },
      { label: 'Lista', icon: '•', run: (view: EditorView) => toggleLinePrefix(view, '- ') },
      { label: 'Zadanie', icon: '☐', run: (view: EditorView) => toggleLinePrefix(view, '- [ ] ') },
    ]
    for (const { label, icon, shortcut, run } of tools) {
      const control = button(icon ?? label, () => {
        if (!this.editor || this.state?.composing) return
        this.editor.focus()
        run(this.editor)
      })
      if (icon) control.setAttribute('aria-label', label)
      control.title = shortcut ? `${label} (Ctrl/⌘+${shortcut})` : label
      if (shortcut) control.setAttribute('aria-keyshortcuts', `Control+${shortcut} Meta+${shortcut}`)
      // Keep the editor selection and soft keyboard during toolbar clicks.
      control.addEventListener('mousedown', (event) => event.preventDefault())
      toolbar.append(control)
    }
    this.preview.addEventListener('click', (event) => {
      const link = (event.target as Element).closest<HTMLElement>('a[data-note]')
      if (!link?.dataset.note) return
      event.preventDefault()
      void this.open(link.dataset.note, link.dataset.fragment)
    })
    this.render()
  }

  setIndex(index: NoteIndex, revealFolder?: string) {
    if (this.index === index) return
    this.index = index
    this.renderList(revealFolder)
    this.render()
  }

  hasPending() { return [...this.states.values()].some((state) => state.draft || state.busy) }

  private renderList(revealFolder?: string) {
    const filter = this.search.value.trim().normalize('NFC').toLowerCase()
    const notes = this.index.notes.filter((path) => noteName(path).toLowerCase().includes(filter))
    const folders = filter
      ? this.index.directories.filter((dir) => notes.some((path) => path.startsWith(dir + '/')))
      : this.index.directories
    const groups = new Map<string, string[]>()
    for (const path of notes) {
      const parent = path.split('/').slice(0, -1).join('/')
      const siblings = groups.get(parent) ?? []
      siblings.push(path)
      groups.set(parent, siblings)
    }
    const opened = new Set(Array.from(this.list.querySelectorAll<HTMLDetailsElement>('details[open]'), (item) => item.dataset.folder))
    const draw = (host: HTMLElement, dir: string) => {
      for (const path of (groups.get(dir) ?? []).sort(sortPolish)) {
        const control = button(noteName(path), () => void this.open(path), 'note-entry')
        if (path === this.state?.path) control.setAttribute('aria-current', 'page')
        host.append(control)
      }
      for (const folder of folders.filter((path) => path.split('/').slice(0, -1).join('/') === dir).sort(sortPolish)) {
        const details = element('details', 'folder')
        details.dataset.folder = folder
        details.open = Boolean(filter) || opened.has(folder) || Boolean(this.state?.path.startsWith(folder + '/'))
          || revealFolder === folder || Boolean(revealFolder?.startsWith(folder + '/'))
        const summary = element('summary', '', folder.split('/').at(-1))
        details.append(summary)
        draw(details, folder)
        if (details.childElementCount === 1) details.append(element('p', 'muted folder-empty', 'Pusty folder.'))
        host.append(details)
      }
    }
    this.list.replaceChildren()
    if (!notes.length && (filter || !folders.length)) {
      this.list.append(element('p', 'muted', filter ? 'Brak pasujących notatek.' : 'Tu pojawią się wspólne notatki.'))
    }
    draw(this.list, '')
    const missingDrafts = [...draftPaths()].filter((path) => !this.index.notes.includes(path)
      && noteName(path).toLowerCase().includes(filter)).sort(sortPolish)
    if (missingDrafts.length) {
      const local = element('section', 'catalog')
      local.append(element('h3', 'muted', 'Szkice lokalne'))
      for (const path of missingDrafts) {
        local.append(button(noteName(path), () => void this.open(path), 'note-entry'))
      }
      this.list.append(local)
    }
  }

  async open(path: string, fragment = '', initial?: Note) {
    this.showList(false)
    this.notice = ''
    this.fragment = fragment
    if (path === this.state?.path && !initial) {
      this.mode(false)
      return
    }
    if (this.state?.draft && !this.state.composing) void this.save(this.state)
    this.editor?.destroy()
    this.editor = undefined
    this.editing = false
    this.previewKey = undefined
    this.preview.scrollTop = 0
    select(this.root, '#merge-reference').replaceChildren()
    let state = this.states.get(path)
    if (!state) {
      const draft = readStorage<Draft>(draftKey(path))
      const orphanKey = !draft ? storedKeys(draftPrefix(path)).find((key) => key !== draftKey(path)) : undefined
      const orphan = orphanKey ? readStorage<Draft>(orphanKey) : undefined
      state = {
        path, reader: new Reader(noteUrl(path)), draft, composing: false,
        orphan: orphan && orphanKey ? { key: orphanKey, draft: orphan } : undefined,
      }
      this.states.set(path, state)
    }
    if (initial) state.server = initial
    this.state = state
    this.editing = Boolean(state.draft)
    writeStorage('last-note', path)
    this.renderList()
    this.render()
    await this.poll()
    if (state.draft && !state.conflict && !state.composing) void this.save(state)
  }

  async poll() {
    const state = this.state
    if (!state || state.busy || state.composing) return
    const previous = state.server?.revision
    try {
      const note = await state.reader.get()
      if (state.busy || state.composing || state.server?.revision !== previous) return
      this.accept(state, note)
    } catch (error) {
      if (state.busy || state.composing || state.server?.revision !== previous) return
      if (error instanceof ApiError && error.status === 404) this.markMissing(state)
      else state.problem = errorMessage(error)
    }
    if (this.state === state) this.render()
  }

  retry() {
    for (const state of this.states.values()) if (state.draft && !state.timer) void this.save(state)
  }

  private openHistory() {
    const note = this.state?.server
    if (!note) return
    this.historyReader = new Reader(`/api/notes/history?path=${encodeURIComponent(note.path)}`)
    this.historyKey = ''
    select(this.historyDialog, '#note-history-title').textContent = `Historia · ${noteName(note.path)}`
    select(this.historyDialog, '#note-history-list').replaceChildren(element('p', 'muted', 'Wczytywanie historii…'))
    this.historyDialog.showModal()
    void this.refreshHistory()
  }

  async refreshHistory() {
    const reader = this.historyReader
    if (!reader || !this.historyDialog.open) return
    const list = select(this.historyDialog, '#note-history-list')
    try {
      const events = (await reader.get()).map((event) => ({ event, actor: this.resolvePlayer(event.actor) }))
      if (reader !== this.historyReader) return
      const key = JSON.stringify(events)
      if (this.historyKey === key) return
      const firstLoad = !this.historyKey
      this.historyKey = key
      const expanded = new Set(Array.from(list.querySelectorAll<HTMLElement>('details[open]'), (item) => item.dataset.change))
      list.replaceChildren(...events.map(({ event, actor }, index) => {
        const card = element('details', 'activity-card')
        card.dataset.change = event.id
        card.style.setProperty('--actor-color', actor.color)
        card.open = expanded.has(event.id) || (firstLoad && index === 0)
        const summary = element('summary')
        summary.append(activityHeading(event, actor))
        if (event.added || event.removed) summary.append(element('span', 'muted', `+${event.added ?? 0} / −${event.removed ?? 0}`))
        card.append(summary)
        const diff = element('div', 'note-diff')
        for (const line of event.lines) {
          const row = element('div', 'activity-line')
          row.append(element('span', 'diff-position', `${line.sign} ${line.line}`), element('code', '', line.text))
          diff.append(row)
        }
        if (event.truncated) diff.append(element('p', 'muted', event.lines.length
          ? 'Podgląd pokazuje fragment większej zmiany.' : 'Zmiana jest zbyt obszerna, aby pokazać różnice.'))
        else if (!event.lines.length) diff.append(element('p', 'muted', 'Bez zmian w treści.'))
        card.append(diff)
        return card
      }))
      if (!events.length) list.append(element('p', 'muted', 'Brak zarejestrowanych zmian.'))
    } catch (error) {
      if (reader !== this.historyReader) return
      this.historyKey = ''
      list.replaceChildren(element('p', 'muted', errorMessage(error)))
    }
  }

  private accept(state: State, note: Note) {
    if (state.composing) return
    const wasMissing = state.missing
    state.server = note
    state.missing = false
    state.problem = undefined
    if (state.draft && (wasMissing || note.revision !== state.draft.baseRevision)) {
      if (state.draft.text === note.text) this.setDraft(state)
      else state.conflict = note
    } else if (!state.draft || !state.conflict || state.conflict.revision !== note.revision) state.conflict = undefined
  }

  private markMissing(state: State) {
    state.server = undefined
    state.conflict = undefined
    state.missing = true
    state.mutationProblem = undefined
    state.problem = 'Ta notatka nie jest już dostępna.'
  }

  private mode(editing: boolean) {
    if (!this.state) return
    this.editing = editing
    this.render()
    if (editing) this.editor?.focus()
  }

  private makeEditor(state: State, text: string) {
    this.editor = new EditorView({
      parent: this.editorHost,
      state: EditorState.create({
        doc: lf(text),
        extensions: [
          basicSetup, markdown({ base: markdownLanguage, extensions: obsidianMarkdown }), frontmatterEnd,
          highlighting, EditorView.lineWrapping, EditorView.theme({}, { dark: true }),
          this.modes.of(this.editorMode === 'live' ? liveMarkdown : []),
          wikiCompletion(state.path, () => this.index, (path) => this.readLinkedNote(path)),
          Prec.high(keymap.of([
            { key: 'Mod-s', run: () => { void this.save(state, true); return true } },
            { key: 'Mod-k', run: (view) => this.link(view) },
            { key: 'Mod-b', run: (view) => state.composing || toggleInline(view, '**') },
            { key: 'Mod-i', run: (view) => state.composing || toggleInline(view, '*') },
          ])),
          EditorView.contentAttributes.of({ 'aria-label': 'Treść notatki', spellcheck: 'true', autocapitalize: 'sentences' }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.some((item) => item.annotation(Transaction.remote))) return
            const previous = state.draft?.text ?? state.server?.text ?? ''
            const doc = update.state.doc.toString()
            const rawYaml = splitFrontmatter(previous).prefix
            const newYaml = splitFrontmatter(doc).prefix
            const eol = previous.includes('\r\n') ? '\r\n' : '\n'
            const next = rawYaml && lf(rawYaml) === newYaml
              ? rawYaml + doc.slice(newYaml.length).replaceAll('\n', eol)
              : doc.replaceAll('\n', eol)
            if (state.draft || state.server) {
              this.setDraft(state, { ...state.draft, text: next, baseRevision: state.draft?.baseRevision ?? state.server!.revision })
              this.schedule(state)
              this.renderStatus()
            }
          }),
        ],
      }),
    })
    this.editor.contentDOM.addEventListener('compositionstart', () => {
      state.composing = true
      window.clearTimeout(state.timer)
      state.timer = undefined
      this.renderStatus()
    })
    this.editor.contentDOM.addEventListener('compositionend', () => {
      state.composing = false
      if (state.server && state.draft && !state.busy) this.accept(state, state.server)
      this.schedule(state)
      this.render()
    })
  }

  private link(view: EditorView) {
    if (this.state && !this.state.composing) this.openWikiPicker(view, this.state.path, () => this.index)
    return true
  }

  private readLinkedNote(path: string) {
    const reader = this.embedReaders.get(path) ?? new Reader<Note>(noteUrl(path))
    this.embedReaders.set(path, reader)
    return reader.get()
  }

  private syncEditor(text: string) {
    if (!this.editor || this.state?.composing) return
    const old = this.editor.state.doc.toString()
    const desired = lf(text)
    if (old === desired) return
    let from = 0
    while (from < old.length && old[from] === desired[from]) from++
    let end = 0
    while (end < old.length - from && end < desired.length - from && old.at(-1 - end) === desired.at(-1 - end)) end++
    this.editor.dispatch({
      changes: { from, to: old.length - end, insert: desired.slice(from, desired.length - end) },
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    })
  }

  private setDraft(state: State, draft?: Draft) {
    state.draft = draft
    if (!draft) state.conflict = undefined
    state.mutationProblem = undefined
    state.saveRejected = false
    writeStorage(draftKey(state.path), draft)
  }

  private schedule(state: State) {
    window.clearTimeout(state.timer)
    state.timer = undefined
    if (!state.draft || state.draft.mergeSource !== undefined || state.conflict || state.composing || state.missing) return
    state.timer = window.setTimeout(() => {
      state.timer = undefined
      void this.save(state)
    }, 900)
  }

  private async save(state: State, manual = false) {
    if (!state.draft || state.busy || state.conflict || state.composing || state.missing) return
    if (!manual && (state.draft.mergeSource !== undefined || state.saveRejected)) return
    const draft = state.draft
    state.busy = 'save'
    state.mutationProblem = undefined
    if (this.state === state) this.renderStatus()
    try {
      const note = await request<Note>(noteUrl(state.path), 'PUT', { text: draft.text, baseRevision: draft.baseRevision })
      state.server = note
      state.reader.invalidate()
      if (state.draft?.text === draft.text) this.setDraft(state)
      else if (state.draft) {
        this.setDraft(state, { text: state.draft.text, baseRevision: note.revision })
        this.schedule(state)
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.data.current) {
        this.accept(state, error.data.current as Note)
      } else if (error instanceof ApiError && error.status === 404) {
        this.markMissing(state)
      } else if (state.draft?.text === draft.text) {
        state.mutationProblem = errorMessage(error)
        state.saveRejected = error instanceof ApiError && error.status < 500 && ![409, 429].includes(error.status)
      }
    } finally {
      state.busy = undefined
      if (this.state === state) this.render()
    }
  }

  private async remove(state: State) {
    if (!state.server || state.busy || state.draft || state.orphan || state.composing) return
    if (!window.confirm(`Przenieść „${noteName(state.path)}” do kosza? Notatka zniknie z katalogu dla wszystkich graczy.`)) return
    const baseRevision = state.server.revision
    state.busy = 'delete'
    state.mutationProblem = undefined
    if (this.state === state) this.editing = false
    this.render()
    try {
      await request(noteUrl(state.path), 'DELETE', { baseRevision })
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        if (error instanceof ApiError && error.status === 409 && error.data.current) {
          this.accept(state, error.data.current as Note)
          state.reader.invalidate()
          state.mutationProblem = 'Notatka została zmieniona. Sprawdź jej treść przed usunięciem.'
        } else state.mutationProblem = errorMessage(error)
      }
    } finally {
      state.busy = undefined
    }
    if (state.mutationProblem) {
      if (this.state === state) this.render()
      return
    }
    this.states.delete(state.path)
    this.embedReaders.delete(state.path)
    if (this.state === state) {
      this.editor?.destroy()
      this.editor = undefined
      this.state = undefined
      this.editing = false
      this.notice = 'Notatka została przeniesiona do kosza.'
      writeStorage('last-note', undefined)
    }
    this.setIndex({ ...this.index, notes: this.index.notes.filter((path) => path !== state.path) })
    void this.refreshIndex().catch(() => {})
  }

  private renderStatus() {
    const state = this.state
    const problem = state?.mutationProblem ?? state?.problem
    const status = state?.conflict ? 'Konflikt' : state?.busy === 'delete' ? 'Przenoszenie do kosza…' : state?.busy ? 'Zapisywanie…' : problem
      ?? (state?.draft ? 'Niezapisane' : state?.server ? 'Zapisano' : this.notice)
    this.status.textContent = status
    this.status.dataset.tone = state?.conflict || problem ? 'warning' : state?.draft || state?.busy ? 'pending' : 'ok'
    this.saveButton.hidden = !state?.draft
    this.saveButton.disabled = !state?.draft || Boolean(state.busy || state.composing || state.conflict || state.missing)
    this.deleteButton.hidden = !state?.server
    this.deleteButton.disabled = Boolean(state?.busy || state?.draft || state?.orphan || state?.composing)
    this.historyButton.hidden = !state?.server
    this.historyButton.disabled = state?.busy === 'delete'
  }

  private downloadDraft(state: State) {
    if (!state.draft) return
    const blob = new Blob([state.draft.text], { type: 'text/markdown;charset=utf-8' })
    const download = URL.createObjectURL(blob)
    const link = element('a')
    link.href = download
    link.download = noteName(state.path) + ' – szkic.md'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(download), 3000)
  }

  private renderConflict(state: State, remote: Note) {
    const actions = element('div', 'row wrap')
    const discard = button('Użyj wersji z serwera', () => {
      if (!window.confirm('Odrzucić lokalny szkic tej notatki?')) return
      state.server = remote
      this.setDraft(state)
      this.render()
    })
    const merge = button('Scal ręcznie', () => {
      const local = state.draft?.text ?? ''
      this.downloadDraft(state)
      state.server = remote
      this.setDraft(state, { text: local, baseRevision: remote.revision, mergeSource: remote.text })
      state.conflict = undefined
      this.mode(true)
    }, 'accent')
    actions.append(merge, discard)
    const columns = element('div', 'conflict-columns')
    for (const [label, text] of [['Szkic lokalny', state.draft?.text ?? ''], ['Wersja z serwera', remote.text]]) {
      const section = element('section')
      section.append(element('h3', '', label), element('pre', 'conflict-text', text))
      columns.append(section)
    }
    this.message.replaceChildren(element('strong', '', 'Ta notatka ma nowszą wersję.'), columns, actions)
  }

  private renderMessage(state?: State) {
    const previous = this.messageKey
    const key = state?.conflict ? { path: state.path, revision: state.conflict.revision, text: state.draft?.text }
      : state?.orphan && !state.draft ? { path: state.path, draftKey: state.orphan.key }
        : state?.missing && state.draft ? { path: state.path, missingDraft: true } : undefined
    if (previous?.path === key?.path && previous?.revision === key?.revision
      && previous?.text === key?.text && previous?.draftKey === key?.draftKey && previous?.missingDraft === key?.missingDraft) return
    this.messageKey = key
    this.message.replaceChildren()
    this.message.hidden = !key
    if (state?.conflict) this.renderConflict(state, state.conflict)
    else if (state?.orphan && !state.draft) {
      this.message.append(element('span', '', 'Ta notatka ma szkic zapisany na tym urządzeniu.'), button('Odzyskaj szkic', () => {
        const orphan = state.orphan!
        this.setDraft(state, orphan.draft)
        writeStorage(orphan.key, undefined)
        state.orphan = undefined
        if (state.server) this.accept(state, state.server)
        this.mode(true)
      }))
    } else if (state?.missing && state.draft) {
      const actions = element('div', 'row wrap')
      actions.append(button('Pobierz szkic', () => this.downloadDraft(state)), button('Odrzuć szkic', () => {
        if (!window.confirm('Odrzucić lokalny szkic tej notatki?')) return
        this.setDraft(state)
        this.renderList()
        this.render()
      }))
      this.message.append(element('span', '', 'Kopia robocza jest nadal zapisana na tym urządzeniu.'), actions)
    }
  }

  private render() {
    const state = this.state
    this.renderStatus()
    this.title.textContent = state ? noteName(state.path) : 'Notatki graczy'
    const ready = Boolean(state?.server || state?.draft)
    this.editButton.disabled = !ready || state?.busy === 'delete'
    this.previewButton.disabled = !ready
    this.editButton.hidden = !ready || this.editing
    this.previewButton.hidden = !ready || !this.editing
    this.more.hidden = !ready
    this.writePane.hidden = !this.editing || !ready
    this.preview.hidden = this.editing && ready
    this.renderMessage(state)
    const reference = select(this.root, '#merge-reference')
    const mergeSource = state?.draft?.mergeSource
    if (mergeSource === undefined) reference.replaceChildren()
    else if (reference.querySelector('pre')?.textContent !== mergeSource) {
      const mergePanel = element('details', 'merge-reference')
      mergePanel.open = true
      mergePanel.append(element('summary', '', 'Wersja z serwera do porównania'), element('pre', 'conflict-text', mergeSource))
      reference.replaceChildren(mergePanel)
    }
    const text = state?.draft?.text ?? state?.server?.text
    if (state && text !== undefined) {
      if (this.editing) {
        if (!this.editor) this.makeEditor(state, text)
        this.syncEditor(text)
      } else {
        const key = this.previewKey
        if (key?.path !== state.path || key.text !== text || key.index !== this.index) {
          const pane = notePreview({ path: state.path, text, revision: '' }, this.index, (path) => this.readLinkedNote(path))
          const heading = pane.querySelector(':scope > h1:first-child, :scope > .tag-row + h1')
          if (heading?.textContent?.trim().normalize('NFC') === noteName(state.path).normalize('NFC')) {
            heading.classList.add('note-title-anchor')
            heading.setAttribute('aria-hidden', 'true')
          }
          this.preview.replaceChildren(pane)
          this.previewKey = { path: state.path, text, index: this.index }
        }
        if (this.fragment) {
          scrollToFragment(this.preview, this.fragment)
          this.fragment = ''
        }
      }
    } else {
      const placeholder = element('div', 'empty-note')
      placeholder.append(
        element('h2', '', state ? (state.problem ?? 'Wczytywanie notatki…') : 'Atlas wyprawy'),
        element('p', 'muted', state ? '' : 'Wybierz notatkę z katalogu lub utwórz nową.'),
      )
      if (!state) placeholder.append(button('Otwórz katalog', () => this.showList(true), 'only-mobile'))
      this.preview.replaceChildren(placeholder)
      this.previewKey = undefined
    }
  }

  private create(kind: 'note' | 'folder') {
    const isFolder = kind === 'folder'
    const form = select<HTMLFormElement>(this.createDialog, 'form')
    const folder = select<HTMLSelectElement>(form, '[name="folder"]')
    const template = select<HTMLSelectElement>(form, '[name="template"]')
    const name = select<HTMLInputElement>(form, '[name="name"]')
    const problem = select<HTMLElement>(form, '.form-error')
    const submit = select<HTMLButtonElement>(form, 'button[type="submit"]')
    select(form, '#create-title').textContent = isFolder ? 'Nowy folder' : 'Nowa notatka'
    select(form, '[data-parent-label]').textContent = isFolder ? 'Folder nadrzędny' : 'Folder'
    folder.replaceChildren(new Option('Katalog graczy', ''), ...[...this.index.directories].sort(sortPolish).map((path) => new Option(path, path)))
    template.replaceChildren(new Option('Pusta notatka', ''), ...this.index.templates.map(({ id, title }) => new Option(title, id)))
    select(form, '[data-template]').hidden = isFolder || !this.index.templates.length
    problem.textContent = ''
    name.value = ''
    name.maxLength = isFolder ? 120 : 123
    form.onsubmit = async (event) => {
      event.preventDefault()
      submit.disabled = true
      problem.textContent = ''
      try {
        const payload = { name: name.value, folder: folder.value }
        if (isFolder) {
          const created = await request<{ path: string }>('/api/notes/folders', 'POST', payload)
          this.createDialog.close()
          this.search.value = ''
          const directories = [...new Set([...this.index.directories, created.path])]
          this.setIndex({ ...this.index, directories }, created.path)
          this.showList(true)
          void this.refreshIndex().catch(() => {})
          return
        }
        const note = await request<Note>('/api/notes', 'POST', {
          ...payload, templateId: template.value || undefined,
        })
        this.createDialog.close()
        await this.open(note.path, '', note)
        this.mode(true)
        await this.refreshIndex()
      } catch (error) { problem.textContent = errorMessage(error) }
      finally { submit.disabled = false }
    }
    select(form, '[data-close]').onclick = () => this.createDialog.close()
    this.createDialog.showModal()
    name.focus()
  }
}
