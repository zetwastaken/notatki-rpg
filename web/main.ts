import './styles.css'
import { errorMessage, Reader, readStorage, select, writeStorage } from './common'
import { MapsView } from './maps'
import { emptyIndex, NotesView } from './notes'
import type { MapInfo, NoteIndex } from './types'

const app = select(document, '#app')
const workspace = select(app, '#workspace')
const warning = select(app, '#app-warning')
const mapSection = select(app, '#maps')
const notesSection = select(app, '#notes')
const mapsTab = select(app, '#tab-maps')
const notesTab = select(app, '#tab-notes')
const nickName = select(app, '#nick-name')
const dialog = select<HTMLDialogElement>(app, '#nick-dialog')
const nickForm = select<HTMLFormElement>(dialog, 'form')
const nickInput = select<HTMLInputElement>(dialog, '#nick-input')
const nickSubmit = select(dialog, '#nick-submit')
const nickCancel = select<HTMLButtonElement>(dialog, '#nick-cancel')
const nickError = select(dialog, '#nick-error')

let nick = readStorage<string>('nick') ?? ''
let maps: MapsView | undefined
let notes: NotesView | undefined
let index = emptyIndex
let section: 'maps' | 'notes' = 'maps'
let polling = false
let renewed = false
let storageProblem = false
const indexReader = new Reader<NoteIndex>('/api/notes')
const mapsReader = new Reader<MapInfo[]>('/api/maps')

async function refreshIndex() {
  index = await indexReader.get()
  notes?.setIndex(index)
  if (!renewed) {
    renewed = true
    const previous = readStorage<string>('last-note')
    if (previous && index.notes.includes(previous)) void notes?.open(previous)
  }
}

function show(name: typeof section) {
  section = name
  mapSection.hidden = name !== 'maps'
  notesSection.hidden = name !== 'notes'
  mapsTab.setAttribute('aria-current', name === 'maps' ? 'page' : 'false')
  notesTab.setAttribute('aria-current', name === 'notes' ? 'page' : 'false')
  if (name === 'maps') requestAnimationFrame(() => maps?.resize())
  writeStorage('last-section', name)
}

async function refresh() {
  if (polling || !maps || !notes || document.hidden) return
  polling = true
  try {
    const steps = await Promise.allSettled([
      refreshIndex(),
      mapsReader.get().then((value) => maps?.setMaps(value)),
      maps.poll(), notes.poll(),
    ])
    const problem = steps.slice(0, 2).find((step) => step.status === 'rejected')
    const notice = storageProblem ? 'Pamięć przeglądarki jest niedostępna. Zapisz zmiany przed zamknięciem karty.'
      : problem?.status === 'rejected' ? errorMessage(problem.reason) : ''
    warning.textContent = notice
    warning.hidden = !notice
    if (!problem) {
      notes.retry()
      void maps.flush()
    }
  } finally {
    polling = false
  }
}

function begin() {
  nickName.textContent = nick
  if (maps) return
  workspace.hidden = false
  notes = new NotesView(notesSection, refreshIndex)
  maps = new MapsView(mapSection, () => nick, () => index, (path) => {
    show('notes')
    void notes?.open(path)
  })
  show(readStorage('last-section') === 'notes' ? 'notes' : 'maps')
  void refresh()
  window.setInterval(() => void refresh(), 2000)
}

function askNick() {
  nickInput.value = nick
  nickSubmit.textContent = nick ? 'Zapisz nick' : 'Wejdź'
  nickCancel.hidden = !nick
  nickError.textContent = ''
  dialog.showModal()
}
mapsTab.onclick = () => show('maps')
notesTab.onclick = () => show('notes')
select(app, '#nick-show').onclick = askNick
nickCancel.onclick = () => dialog.close()
dialog.addEventListener('cancel', (event) => { if (!nick) event.preventDefault() })
nickForm.onsubmit = (event) => {
  event.preventDefault()
  const value = nickInput.value.trim()
  if (!value || /[\x00-\x1f\x7f]/u.test(value)) {
    nickError.textContent = 'Podaj nick od 1 do 32 znaków.'
    return
  }
  nick = value
  writeStorage('nick', nick)
  dialog.close()
  begin()
}
for (const name of ['online', 'pageshow', 'focus']) window.addEventListener(name, () => void refresh())
document.addEventListener('visibilitychange', () => void refresh())
window.addEventListener('atlas:storage-error', () => {
  storageProblem = true
  warning.textContent = 'Pamięć przeglądarki jest niedostępna. Zapisz zmiany przed zamknięciem karty.'
  warning.hidden = false
})
window.addEventListener('beforeunload', (event) => {
  if (notes?.hasPending() || maps?.hasPending()) {
    event.preventDefault()
    event.returnValue = ''
  }
})
function updateViewport() {
  const viewport = window.visualViewport
  const height = viewport && Math.abs(viewport.scale - 1) < 0.01 ? viewport.height : undefined
  if (height !== undefined) app.style.setProperty('--visible-height', height + 'px')
  else app.style.removeProperty('--visible-height')
  app.toggleAttribute('data-compact', height !== undefined && height < 300)
}
window.visualViewport?.addEventListener('resize', updateViewport)
window.addEventListener('resize', updateViewport)
updateViewport()
if (nick) begin()
else askNick()
