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
import { notePreview, revealNoteSearch, scrollToFragment, splitFrontmatter } from './markdown'
import { frontmatterEnd, liveMarkdown, obsidianMarkdown } from './live-markdown'
import { noteTools } from './note-tools'
import { noteImages } from './note-images'
import { pdfExport } from './pdf-export'
import { NoteAuthorship, normalizedNote as lf, reconcileText } from './note-authors'
import { wikiCompletion, wikiPicker } from './wiki-completion'
import { activityHeading } from './activity'
import { compactWorkspaceQuery, mobileSidebar } from './sidebar'
import { noteSearch, type SearchTarget } from './note-search'
import { historyDiff } from './note-history-diff'
import type { ShareTarget } from './share-links'
import type { Note, NoteChange, NoteIndex, Player, RestoreSide } from './types'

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
  busy?: 'save' | 'delete' | 'restore' | 'move'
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
const highlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, class: 'md-heading' },
  { tag: [tags.link, tags.url], class: 'md-link' },
  { tag: [tags.comment, tags.meta, tags.processingInstruction], class: 'md-syntax' },
  { tag: tags.monospace, class: 'md-code' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
]))

const historyPlural = new Intl.PluralRules('pl')

function protectNoteScroll(pane: HTMLElement) {
  const compact = matchMedia(compactWorkspaceQuery)
  let start: Touch | undefined
  pane.addEventListener('touchstart', (event) => {
    start = compact.matches && event.touches.length === 1 ? event.touches[0] : undefined
  }, { passive: true })
  // iOS Safari can still refresh at the top despite CSS overscroll containment.
  pane.addEventListener('touchmove', (event) => {
    if (!start || !event.cancelable || event.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1.01) return
    const touch = event.touches[0]
    const dy = touch.clientY - start.clientY
    if (touch.identifier === start.identifier && dy > Math.abs(touch.clientX - start.clientX) && pane.scrollTop <= 1) {
      event.preventDefault()
    }
  }, { passive: false })
}

export class NotesView {
  private readonly list: HTMLElement
  private readonly showList: ReturnType<typeof mobileSidebar>
  private readonly search: ReturnType<typeof noteSearch>
  private readonly title: HTMLElement
  private readonly message: HTMLElement
  private readonly status: HTMLElement
  private readonly preview: HTMLElement
  private readonly writePane: HTMLElement
  private readonly editorHost: HTMLElement
  private readonly modes = new Compartment()
  private readonly tools: ReturnType<typeof noteTools>
  private readonly images: ReturnType<typeof noteImages>
  private readonly authorship: NoteAuthorship
  private editorMode = readStorage('markdownMode') === 'source' ? 'source' : 'live'
  private readonly openWikiPicker: ReturnType<typeof wikiPicker>
  private readonly previewButton: HTMLButtonElement
  private readonly editButton: HTMLButtonElement
  private readonly saveButton: HTMLButtonElement
  private readonly deleteButton: HTMLButtonElement
  private readonly moveButton: HTMLButtonElement
  private readonly moveDialog: HTMLDialogElement
  private readonly historyButton: HTMLButtonElement
  private readonly shareButton: HTMLButtonElement
  private readonly more: HTMLDetailsElement
  private readonly historyDialog: HTMLDialogElement
  private historyReader?: Reader<NoteChange[]>
  private historyKey = ''
  private historyTarget?: string
  private readonly createDialog: HTMLDialogElement
  private readonly states = new Map<string, State>()
  private readonly embedReaders = new Map<string, Reader<Note>>()
  private index = emptyIndex
  private state?: State
  private editor?: EditorView
  private editing = false
  private fragment?: { id: string; shared: boolean }
  private notice = ''
  private previewKey?: { text: string; index: NoteIndex; path: string; shareable: boolean }
  private messageKey?: { path: string; revision?: string; text?: string; draftKey?: string; missingDraft?: boolean }
  private navigation = 0
  private highlightedSearch = false

  constructor(
    private root: HTMLElement, private refreshIndex: () => Promise<void>, private resolvePlayer: (player: Player) => Player,
    private share: (target: ShareTarget) => void,
  ) {
    this.list = select(root, '#notes-list')
    this.showList = mobileSidebar(root, 'notes')
    this.search = noteSearch(root, (path, target) => void this.open(path, '', { target }))
    this.title = select(root, '#note-title')
    this.message = select(root, '#note-message')
    this.status = select(root, '#note-status')
    this.preview = select(root, '#note-preview')
    protectNoteScroll(this.preview)
    this.writePane = select(root, '#note-write')
    this.editorHost = select(root, '#note-editor')
    this.openWikiPicker = wikiPicker(root)
    this.previewButton = select(root, '#note-view')
    this.editButton = select(root, '#note-edit')
    this.saveButton = select(root, '#note-save')
    this.deleteButton = select(root, '#note-delete')
    this.moveButton = select(root, '#note-move-open')
    this.moveDialog = select(root, '#note-move')
    this.historyButton = select(root, '#note-history-open')
    this.shareButton = select(root, '#note-share')
    this.more = select(root, '#note-more')
    this.historyDialog = select(root, '#note-history')
    this.authorship = new NoteAuthorship(root, resolvePlayer, (id) => this.openHistory(id))
    this.createDialog = select(root, '#create-note')
    select(root, '#create-open').addEventListener('click', () => this.create('note'))
    select(root, '#create-folder-open').addEventListener('click', () => this.create('folder'))
    pdfExport(root, () => this.hasPending())
    this.previewButton.addEventListener('click', () => {
      if (this.state) void this.save(this.state)
      this.mode(false)
      this.editButton.focus({ preventScroll: true })
    })
    this.editButton.addEventListener('click', () => this.mode(true))
    this.saveButton.addEventListener('click', () => { if (this.state) void this.save(this.state, true) })
    this.deleteButton.addEventListener('click', () => { if (this.state) void this.remove(this.state) })
    this.moveButton.addEventListener('click', () => this.openMove())
    this.historyButton.addEventListener('click', () => this.openHistory())
    this.shareButton.addEventListener('click', () => {
      if (this.state?.server) this.share({ note: this.state.path })
    })
    select(root, '#note-history-close').addEventListener('click', () => this.historyDialog.close())
    this.historyDialog.addEventListener('cancel', (event) => {
      if (this.state?.busy === 'restore') event.preventDefault()
    })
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
    this.images = noteImages(root, (view) => this.editor === view && Boolean(this.state?.server), (paths) => {
      this.setIndex({ ...this.index, assets: [...new Set([...this.index.assets, ...paths])] })
      void this.refreshIndex().catch(() => {})
    })
    this.tools = noteTools(root, () => this.editor, () => Boolean(this.state?.composing), (view) => {
      if (this.state) this.openWikiPicker(view, this.state.path, () => this.index)
    }, (view) => { if (this.state) this.images.pick(view, this.state.path) })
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
    if (index.notes.join('\n') !== this.index.notes.join('\n')) this.search.refresh()
    this.index = index
    this.renderList(revealFolder)
    this.render()
  }

  hasPending() { return [...this.states.values()].some((state) => state.draft || state.busy) }

  private renderList(revealFolder?: string) {
    const { notes, directories: folders } = this.index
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
        details.open = opened.has(folder) || Boolean(this.state?.path.startsWith(folder + '/'))
          || revealFolder === folder || Boolean(revealFolder?.startsWith(folder + '/'))
        const summary = element('summary', '', folder.split('/').at(-1))
        details.append(summary)
        draw(details, folder)
        if (details.childElementCount === 1) details.append(element('p', 'muted folder-empty', 'Pusty folder.'))
        host.append(details)
      }
    }
    this.list.replaceChildren()
    if (!notes.length && !folders.length) {
      this.list.append(element('p', 'muted', 'Tu pojawią się wspólne notatki.'))
    }
    draw(this.list, '')
    const missingDrafts = [...draftPaths()].filter((path) => !notes.includes(path)).sort(sortPolish)
    if (missingDrafts.length) {
      const local = element('section', 'catalog')
      local.append(element('h3', 'muted', 'Szkice lokalne'))
      for (const path of missingDrafts) {
        local.append(button(noteName(path), () => void this.open(path), 'note-entry'))
      }
      this.list.append(local)
    }
  }

  async open(path: string, fragment = '', { initial, target, shared = false }: {
    initial?: Note; target?: SearchTarget; shared?: boolean
  } = {}) {
    const moved = this.index.redirects?.find(([from]) => from === path)?.[1]
    // Keep an earlier local draft accessible from the catalog.
    if (!initial && moved && (shared || !draftPaths().has(path))) path = moved
    const navigation = ++this.navigation
    this.showList(false)
    this.notice = ''
    this.fragment = fragment ? { id: fragment, shared } : undefined
    this.preview.querySelector('.note-shared-target')?.classList.remove('note-shared-target')
    if (this.highlightedSearch) {
      this.highlightedSearch = false
      this.previewKey = undefined
    }
    if (path === this.state?.path && !initial && !target) {
      this.mode(false)
      return
    }
    if (path !== this.state?.path || initial) {
      if (this.state?.draft && !this.state.composing) void this.save(this.state)
      this.images.clear(this.editor)
      this.editor?.destroy()
      this.editor = undefined
      this.previewKey = undefined
      select(this.root, '#merge-reference').replaceChildren()
    } else this.tools.close()
    this.editing = false
    this.preview.scrollTop = 0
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
    this.editing = Boolean(state.draft && !target && !shared)
    writeStorage('last-note', path)
    this.renderList()
    this.render()
    await this.poll()
    if (target && this.navigation === navigation && this.state === state && !this.editing) {
      const text = state.draft?.text ?? state.server?.text
      if (text !== undefined) {
        const mark = revealNoteSearch(this.preview, this.title, text, target)
        if (mark) {
          this.highlightedSearch = true
          mark.tabIndex = -1
          mark.focus({ preventScroll: true })
          mark.scrollIntoView({ block: 'center', inline: 'nearest' })
        } else {
          this.notice = 'Trafienie zmieniło się. Uruchom wyszukiwanie ponownie.'
          this.renderStatus()
        }
      }
    }
    if (state.draft && !state.conflict && !state.composing) void this.save(state)
  }

  async poll() {
    const state = this.state
    if (!state || state.busy || state.composing) return
    const previous = state.server?.revision
    try {
      const note = await state.reader.get()
      if (this.state !== state || state.busy || state.composing || state.server?.revision !== previous) return
      if (note.path !== state.path) {
        if (state.draft || state.orphan) this.markMissing(state)
        else {
          this.states.delete(state.path)
          this.embedReaders.delete(state.path)
          await this.open(note.path, this.fragment?.id, { initial: note, shared: this.fragment?.shared })
          return
        }
      } else this.accept(state, note)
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

  private openHistory(change?: string) {
    const note = this.state?.server
    if (!note) return
    this.historyReader = new Reader(`/api/notes/history?path=${encodeURIComponent(note.path)}`)
    this.historyKey = ''
    this.historyTarget = change
    select(this.historyDialog, '#note-history-title').textContent = `Historia · ${noteName(note.path)}`
    select(this.historyDialog, '#note-history-status').textContent = ''
    select(this.historyDialog, '#note-history-list').replaceChildren(element('p', 'muted', 'Wczytywanie historii…'))
    this.historyDialog.showModal()
    void this.refreshHistory()
  }

  async refreshHistory() {
    void this.authorship.refresh()
    const reader = this.historyReader
    if (!reader || !this.historyDialog.open) return
    const list = select(this.historyDialog, '#note-history-list')
    try {
      const events = (await reader.get()).map((event) => ({ event, actor: this.resolvePlayer(event.actor) }))
      if (reader !== this.historyReader || !this.historyDialog.open) return
      const state = this.state
      const current = state?.server?.revision
      const blocked = !current || Boolean(state?.draft || state?.busy || state?.composing)
      const key = JSON.stringify([events, current, blocked])
      if (this.historyKey === key) return
      const firstLoad = !this.historyKey
      const target = events.find(({ event }) => event.id === this.historyTarget
        || event.changeIds?.some((id) => id === this.historyTarget))?.event.id
      this.historyKey = key
      const expanded = new Set(Array.from(list.querySelectorAll<HTMLElement>(':scope > details[open]'), (item) => item.dataset.change))
      const path = state?.path ?? ''
      list.replaceChildren(...events.map(({ event, actor }, position) => {
        const card = element('details', 'activity-card')
        card.dataset.change = event.id
        card.style.setProperty('--actor-color', actor.color)
        card.open = expanded.has(event.id) || (firstLoad && (target ? event.id === target : position === 0))
        const summary = element('summary')
        summary.append(activityHeading(event, actor, event.action === 'update' ? '' : undefined))
        if (event.saves && event.saves > 1) {
          summary.append(element('span', 'muted', `${event.saves} ${historyPlural.select(event.saves) === 'few' ? 'zapisy' : 'zapisów'}`))
        }
        card.append(summary)
        if (event.parts) {
          const parts = element('details', 'note-history-parts')
          parts.append(element('summary', '', 'Pokaż zachowane fragmenty'))
          for (const part of [...event.parts].reverse()) parts.append(historyDiff(part, path, this.index))
          card.append(element('p', 'muted', 'Podgląd pokazuje zachowane fragmenty tej edycji.'), parts)
        } else card.append(historyDiff(event, path, this.index))
        card.append(this.historyVersions(event, current, blocked))
        return card
      }))
      if (!events.length) list.append(element('p', 'muted', 'Brak zarejestrowanych zmian.'))
      if (firstLoad && target) {
        const card = Array.from(list.querySelectorAll<HTMLElement>('details')).find((item) => item.dataset.change === target)
        card?.scrollIntoView({ block: 'nearest' })
        card?.querySelector('summary')?.focus({ preventScroll: true })
      }
    } catch (error) {
      if (reader !== this.historyReader) return
      this.historyKey = ''
      list.replaceChildren(element('p', 'muted', errorMessage(error)))
    }
  }

  private historyVersions(event: NoteChange, current: string | undefined, blocked: boolean) {
    const options: RestoreSide[] = event.action === 'create' ? ['after']
      : event.action === 'delete' ? ['before'] : ['before', 'after']
    const actions = element('div', 'note-history-versions')
    const buttons = element('div', 'row wrap')
    actions.append(buttons)
    const missing = options.filter((side) => !event.versions?.[side])
    for (const side of options) {
      const revision = event.versions?.[side]
      if (!revision) continue
      const label = side === 'before' ? 'sprzed zmiany' : 'po zmianie'
      const control = button(revision === current ? `Bieżąca wersja · ${side === 'before' ? 'Przed' : 'Po'}`
        : `Przywróć wersję ${label}`, () => void this.restoreVersion(event.id, side, revision))
      control.disabled = blocked || revision === current
      if (revision === current) control.classList.add('quiet')
      buttons.append(control)
    }
    if (missing.length) {
      const message = missing.length === options.length ? 'Pełna wersja tej notatki jest niedostępna.'
        : missing[0] === 'before' ? 'Pełna wersja sprzed zmiany jest niedostępna.' : 'Pełna wersja po zmianie jest niedostępna.'
      actions.append(element('p', 'muted', message))
    }
    return actions
  }

  private async restoreVersion(changeId: string, side: RestoreSide, targetRevision: string) {
    const state = this.state
    const baseRevision = state?.server?.revision
    if (!state || !baseRevision || state.draft || state.busy || state.composing || baseRevision === targetRevision) return
    const label = side === 'before' ? 'sprzed tej zmiany' : 'po tej zmianie'
    if (!window.confirm(`Przywrócić wersję ${label}? Obecna treść pozostanie w historii.`)) return
    const status = select(this.historyDialog, '#note-history-status')
    const close = select<HTMLButtonElement>(this.historyDialog, '#note-history-close')
    state.busy = 'restore'
    this.renderStatus()
    close.disabled = true
    this.historyDialog.querySelectorAll<HTMLButtonElement>('.note-history-versions button').forEach((control) => { control.disabled = true })
    status.textContent = 'Przywracanie wersji…'
    let restored = false
    try {
      const note = await request<Note>(`/api/notes/restore?path=${encodeURIComponent(state.path)}`, 'POST', {
        changeId, side, baseRevision, targetRevision,
      })
      this.accept(state, note)
      this.notice = status.textContent = 'Przywrócono wersję z historii.'
      restored = true
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.data.current) {
        this.accept(state, error.data.current as Note)
        status.textContent = 'Notatka zmieniła się w międzyczasie. Sprawdź aktualną historię przed przywróceniem.'
      } else status.textContent = errorMessage(error)
    } finally {
      state.busy = undefined
      state.reader.invalidate()
      this.render()
      close.disabled = false
      if (this.historyReader) this.historyReader = new Reader(this.historyReader.url)
      this.historyKey = ''
      this.historyTarget = undefined
      await this.refreshHistory()
      if (restored) this.historyDialog.querySelector<HTMLElement>('.activity-card > summary')?.focus()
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
    if (!editing) this.tools.close()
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
          this.tools.extension,
          this.images.extension(state.path),
          this.authorship.extension(),
          Prec.high(keymap.of([
            { key: 'Mod-s', run: () => { void this.save(state, true); return true } },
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
    protectNoteScroll(this.editor.scrollDOM)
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
    this.editor.dispatch({
      changes: reconcileText(old, desired),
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

  private openMove() {
    const state = this.state
    if (!state?.server || state.busy || state.draft || state.orphan || state.composing) return
    const dialog = this.moveDialog
    const form = select<HTMLFormElement>(dialog, 'form')
    const name = select<HTMLInputElement>(form, '[name="name"]')
    const folder = select<HTMLSelectElement>(form, '[name="folder"]')
    const status = select(form, '.form-error')
    const submit = select<HTMLButtonElement>(form, '[type="submit"]')
    const cancel = select<HTMLButtonElement>(form, '[data-close]')
    const directory = state.path.split('/').slice(0, -1).join('/')
    name.value = noteName(state.path)
    const directories = [...new Set([...this.index.directories, ...(directory ? [directory] : [])])].sort(sortPolish)
    folder.replaceChildren(new Option('Katalog główny', ''), ...directories.map((value) => new Option(value, value)))
    folder.value = directory
    status.textContent = ''
    cancel.onclick = () => dialog.close()
    dialog.oncancel = (event) => { if (state.busy === 'move') event.preventDefault() }
    form.onsubmit = async (event) => {
      event.preventDefault()
      if (state !== this.state || !state.server || state.draft || state.busy || state.orphan || state.composing) return
      state.busy = 'move'
      const body = { name: name.value, folder: folder.value, baseRevision: state.server.revision }
      name.disabled = folder.disabled = submit.disabled = cancel.disabled = true
      status.textContent = ''
      this.renderStatus()
      let result: Note | undefined
      try {
        result = await request<Note>(`/api/notes/move?path=${encodeURIComponent(state.path)}`, 'POST', body)
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.data.current) {
          this.accept(state, error.data.current as Note)
          status.textContent = 'Notatka zmieniła się w międzyczasie. Sprawdź treść i spróbuj ponownie.'
        } else status.textContent = errorMessage(error)
      } finally {
        state.busy = undefined
        name.disabled = folder.disabled = submit.disabled = cancel.disabled = false
        this.render()
      }
      if (!result) return
      dialog.close()
      if (result.path === state.path) return
      this.states.delete(state.path)
      this.embedReaders.delete(state.path)
      await this.open(result.path, '', { initial: result })
      if (this.state?.path === result.path) {
        this.notice = 'Zapisano nową ścieżkę notatki.'
        this.renderStatus()
        this.editButton.focus({ preventScroll: true })
      }
      void this.refreshIndex().catch(() => {})
    }
    dialog.showModal()
    name.select()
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
      this.images.clear(this.editor)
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
    const status = state?.conflict ? 'Konflikt' : state?.busy === 'delete' ? 'Przenoszenie do kosza…'
      : state?.busy === 'restore' ? 'Przywracanie…' : state?.busy === 'move' ? 'Przenoszenie…'
      : state?.busy ? 'Zapisywanie…' : problem
      ?? (this.notice || (state?.draft ? 'Niezapisane' : state?.server ? 'Zapisano' : ''))
    this.status.textContent = status
    this.status.dataset.tone = state?.conflict || problem ? 'warning' : state?.draft || state?.busy ? 'pending' : 'ok'
    select(this.historyDialog, '#note-history-guard').hidden = !state?.draft
    this.saveButton.hidden = !state?.draft
    this.saveButton.disabled = !state?.draft || Boolean(state.busy || state.composing || state.conflict || state.missing)
    this.moveButton.hidden = !state?.server
    this.moveButton.disabled = Boolean(state?.busy || state?.draft || state?.orphan || state?.composing)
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
    const title = state ? noteName(state.path) : 'Notatki graczy'
    if (!this.highlightedSearch || this.title.textContent !== title) this.title.textContent = title
    const ready = Boolean(state?.server || state?.draft)
    this.editButton.disabled = !ready || state?.busy === 'delete'
    this.previewButton.disabled = !ready
    this.editButton.hidden = !ready || this.editing
    this.previewButton.hidden = !ready || !this.editing
    this.more.hidden = !ready
    this.shareButton.hidden = !state?.server
    this.shareButton.disabled = state?.busy === 'delete'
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
    let authorshipPreview: { pane: HTMLElement; text: string } | undefined
    if (state && text !== undefined) {
      if (this.editing) {
        if (!this.editor) this.makeEditor(state, text)
        this.syncEditor(text)
      } else {
        const key = this.previewKey
        const shareable = state.server?.text === text
        if (key?.path !== state.path || key.text !== text || key.index !== this.index || key.shareable !== shareable) {
          const pane = notePreview({ path: state.path, text, revision: '' }, this.index, (path) => this.readLinkedNote(path))
          const heading = pane.querySelector(':scope > h1:first-child, :scope > .tag-row + h1')
          if (heading?.textContent?.trim().normalize('NFC') === noteName(state.path).normalize('NFC')) {
            heading.classList.add('note-title-anchor')
            heading.setAttribute('aria-hidden', 'true')
          }
          if (shareable) {
            for (const heading of pane.querySelectorAll<HTMLElement>(':is(h1,h2,h3,h4,h5,h6)[id]:not(.note-title-anchor)')) {
              const name = heading.textContent!.trim()
              const copy = button('', () => this.share({ note: state.path, heading: heading.id }), 'note-heading-share')
              const label = name ? `Kopiuj link do nagłówka „${name}”` : 'Kopiuj link do nagłówka'
              copy.setAttribute('aria-label', label)
              copy.title = label
              if (name) heading.setAttribute('aria-label', name)
              heading.append(copy)
            }
          }
          this.preview.replaceChildren(pane)
          this.previewKey = { path: state.path, text, index: this.index, shareable }
        }
        const pane = this.preview.querySelector<HTMLElement>(':scope > .prose')
        if (pane) authorshipPreview = { pane, text }
        if (this.fragment) {
          const { id, shared } = this.fragment
          this.fragment = undefined
          const target = scrollToFragment(this.preview, id)
          if (shared && target && !target.classList.contains('note-title-anchor')) {
            target.classList.add('note-shared-target')
            target.tabIndex = -1
            target.focus({ preventScroll: true })
          } else if (shared && !target) {
            this.notice = 'Nagłówek z linku jest już niedostępny.'
            this.renderStatus()
          }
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
    this.authorship.update(state?.server, this.editing ? this.editor : undefined, authorshipPreview)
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
          this.search.clear()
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
        await this.open(note.path, '', { initial: note })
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
