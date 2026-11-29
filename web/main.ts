import './styles.css'
import './dark-theme.css'
import './note-editor.css'
import { errorMessage, Reader, readStorage, request, select, toggle, writeStorage } from './common'
import { MapsView } from './maps'
import { emptyIndex, NotesView } from './notes'
import { profileDialog } from './profile'
import type { MapInfo, NoteIndex, Player } from './types'

const app = select(document, '#app')
const workspace = select(app, '#workspace')
const warning = select(app, '#app-warning')
const mapSection = select(app, '#maps')
const notesSection = select(app, '#notes')
const mapsTab = select(app, '#tab-maps')
const notesTab = select(app, '#tab-notes')
const nickName = select(app, '#nick-name')
const profileButton = select(app, '#nick-show')
const shortcuts = select<HTMLDialogElement>(app, '#shortcuts')
const themeButtons = Array.from(app.querySelectorAll<HTMLButtonElement>('[data-theme-choice]'))

function displayTheme(preference: unknown) {
  const theme = preference === 'dark' ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#171512' : '#211c17')
  for (const button of themeButtons) toggle(button, button.dataset.themeChoice === theme)
}

displayTheme(readStorage('theme'))
for (const button of themeButtons) {
  button.onclick = () => {
    displayTheme(button.dataset.themeChoice)
    writeStorage('theme', button.dataset.themeChoice)
  }
}
window.addEventListener('storage', (event) => {
  if (event.key === 'atlas.theme') displayTheme(readStorage('theme'))
})

app.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof Element)) return
  const action = target.closest('.action-list button:not(:disabled)')
  for (const menu of app.querySelectorAll<HTMLDetailsElement>('.more-actions[open]')) {
    if (!menu.contains(target) || action) {
      const restore = action && menu.contains(action) && document.activeElement === action
      menu.open = false
      if (restore) menu.querySelector('summary')?.focus({ preventScroll: true })
    }
  }
})
app.addEventListener('keydown', (event) => {
  const target = event.target
  if (event.key !== 'Escape' || event.isComposing || !(target instanceof Element) || app.querySelector('dialog[open]')) return
  const menu = target.closest<HTMLDetailsElement>('.more-actions[open]')
  if (!menu) return
  menu.open = false
  menu.querySelector('summary')?.focus({ preventScroll: true })
  event.preventDefault()
}, true)

let player = readStorage<Player>('player')
let players: Player[] = []
let profileVersion = 0
const resolvePlayer = (actor: Player) => players.find(({ id }) => id === actor.id) ?? actor
let maps: MapsView | undefined
let notes: NotesView | undefined
let index = emptyIndex
let section: 'maps' | 'notes' = 'maps'
let polling = false
let renewed = false
let storageProblem = false
const indexReader = new Reader<NoteIndex>('/api/notes')
const mapsReader = new Reader<MapInfo[]>('/api/maps')
const playersReader = new Reader<Player[]>('/api/players')

function remember(profile: Player) {
  player = profile
  writeStorage('player', profile)
  nickName.textContent = profile.name
  profileButton.style.setProperty('--actor-color', profile.color)
}

async function refreshPlayers() {
  const version = profileVersion
  const received = await playersReader.get()
  if (version !== profileVersion || received === players) return
  players = received
  const current = player && resolvePlayer(player)
  if (player && current && (current.name !== player.name || current.color !== player.color)) remember(current)
  maps?.refreshColors()
  notes?.refreshHistory()
}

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
      refreshPlayers(),
      maps.poll(), notes.poll(), notes.refreshHistory(),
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
  if (!player || maps) return
  workspace.hidden = false
  notes = new NotesView(notesSection, refreshIndex, resolvePlayer)
  maps = new MapsView(mapSection, () => player!, resolvePlayer, () => index, (path) => {
    show('notes')
    void notes?.open(path)
  })
  show(readStorage('last-section') === 'notes' ? 'notes' : 'maps')
  void refresh()
  window.setInterval(() => void refresh(), 2000)
}

const showProfile = profileDialog(app, () => player, (profile) => {
  profileVersion++
  players = [...players.filter(({ id }) => id !== profile.id), profile]
  remember(profile)
  begin()
  maps?.refreshColors()
  notes?.refreshHistory()
})
mapsTab.onclick = () => show('maps')
notesTab.onclick = () => show('notes')
profileButton.onclick = showProfile
select(app, '#shortcuts-open').onclick = () => shortcuts.showModal()
select(app, '#shortcuts-close').onclick = () => shortcuts.close()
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
if (player && readStorage('device')) {
  remember(player)
  begin()
} else if (readStorage('device')) {
  player = undefined
  void request<{ profile: Player | null }>('/api/profile', 'GET', undefined).then(({ profile }) => {
    if (profile) {
      remember(profile)
      begin()
    } else showProfile()
  }).catch(showProfile)
} else showProfile()
