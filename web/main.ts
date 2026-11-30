import './styles.css'
import './dark-theme.css'
import './note-editor.css'
import { errorMessage, Reader, readStorage, request, select, storedDeviceToken, toggle, writeStorage } from './common'
import { MapsView } from './maps'
import { emptyIndex, NotesView } from './notes'
import { profileDialog } from './profile'
import { readShareTarget, shareLinks } from './share-links'
import { compactWorkspaceQuery } from './sidebar'
import type { MapInfo, NoteIndex, Player } from './types'

const campaignBackground = import.meta.glob<string>('./assets/campaign-background.jpg', {
  eager: true, query: '?url', import: 'default',
})['./assets/campaign-background.jpg']
if (campaignBackground) {
  document.documentElement.dataset.campaignBackground = ''
  document.documentElement.style.setProperty('--campaign-background', `url(${JSON.stringify(campaignBackground)})`)
}

const app = select(document, '#app')
const workspace = select(app, '#workspace')
const warning = select(app, '#app-warning')
const mapSection = select(app, '#maps')
const notesSection = select(app, '#notes')
const mapsTab = select(app, '#tab-maps')
const notesTab = select(app, '#tab-notes')
const nickName = select(app, '#nick-name')
const profileButton = select<HTMLButtonElement>(app, '#nick-show')
const profileDialogElement = select<HTMLDialogElement>(app, '#nick-dialog')
const shortcuts = select<HTMLDialogElement>(app, '#shortcuts')
const themeButtons = Array.from(app.querySelectorAll<HTMLButtonElement>('[data-theme-choice]'))
const share = shareLinks(app)
const compactWorkspace = window.matchMedia(compactWorkspaceQuery)
const masthead = select(app, '.masthead')
const mapActions = select(mapSection, '.map-actions')
const mapHeading = select(mapSection, '.work-heading')
const mapFooter = select(mapSection, '.map-footer')

function updateLayout() {
  const mobile = compactWorkspace.matches && !workspace.hidden
  const focus = document.activeElement
  if (mobile) {
    if (workspace.nextElementSibling !== masthead) workspace.after(masthead)
    if (mapActions.parentElement !== mapFooter) mapFooter.prepend(mapActions)
  } else {
    if (app.firstElementChild !== masthead) app.prepend(masthead)
    if (mapActions.parentElement !== mapHeading) mapHeading.append(mapActions)
  }
  app.toggleAttribute('data-mobile-workspace', mobile)
  if (focus instanceof HTMLElement && document.activeElement !== focus
    && (masthead.contains(focus) || mapActions.contains(focus))) focus.focus({ preventScroll: true })
}

compactWorkspace.addEventListener('change', updateLayout)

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

let player: Player | undefined
let players: Player[] = []
let profileChoices: Player[] | undefined = readStorage<boolean>('profile-roster') ? [] : undefined
let profileVersion = 0
let restoringProfile = false
let profileLookupFailed = false
const resolvePlayer = (actor: Player) => players.find(({ id, aliases }) => id === actor.id || aliases?.includes(actor.id)) ?? actor
let maps: MapsView | undefined
let notes: NotesView | undefined
let index = emptyIndex
let section: 'maps' | 'notes' = 'maps'
let polling = false
let renewed = false
let sharedNote: { note: string; heading?: string } | undefined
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
  if (player && current && (current.id !== player.id || current.name !== player.name || current.color !== player.color)) remember(current)
  maps?.refreshColors()
  notes?.refreshHistory()
}

async function refreshIndex() {
  index = await indexReader.get()
  notes?.setIndex(index)
  if (!renewed) {
    renewed = true
    const previous = readStorage<string>('last-note')
    if (previous && (index.notes.includes(previous) || index.redirects?.some(([from]) => from === previous))) {
      void notes?.open(previous)
    }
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
      refreshIndex().finally(() => {
        const target = sharedNote
        sharedNote = undefined
        if (target && section === 'notes') void notes?.open(target.note, target.heading, { shared: true })
      }),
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
  updateLayout()
  notes = new NotesView(notesSection, refreshIndex, resolvePlayer, share)
  maps = new MapsView(mapSection, () => player!, resolvePlayer, () => index, (path) => {
    show('notes')
    void notes?.open(path)
  }, share, () => show('maps'))
  const target = readShareTarget(window.location.search)
  if (target) {
    if ('note' in target) {
      renewed = true
      sharedNote = target
      show('notes')
    } else {
      maps.openShared(target)
      show('maps')
    }
  } else show(readStorage('last-section') === 'notes' ? 'notes' : 'maps')
  void refresh()
  window.setInterval(() => void refresh(), 2000)
}

function useProfile(profile: Player) {
  players = [...players.filter(({ id }) => id !== profile.id), { ...players.find(({ id }) => id === profile.id), ...profile }]
  remember(profile)
  begin()
  maps?.refreshColors()
  notes?.refreshHistory()
}

const showProfile = profileDialog(app, () => player, () => profileChoices, (profile) => {
  profileVersion++
  useProfile(profile)
})

async function restoreProfile() {
  if (player || restoringProfile) return
  const version = profileVersion
  const cached = storedDeviceToken() ? readStorage<Player>('player') : undefined
  restoringProfile = true
  profileButton.disabled = true
  try {
    const { profile, choices } = await request<{ profile: Player | null; choices?: Player[] }>('/api/profile', 'GET', undefined)
    if (version !== profileVersion) return
    profileChoices = choices
    writeStorage('profile-roster', Boolean(choices))
    if (profileLookupFailed && !storageProblem) warning.hidden = true
    profileLookupFailed = false
    if (profile) {
      profileDialogElement.close()
      useProfile(profile)
    } else {
      writeStorage('player', undefined)
      showProfile()
    }
  } catch {
    if (version !== profileVersion) return
    if (cached) useProfile(cached)
    else {
      profileLookupFailed = true
      warning.textContent = 'Nie udało się wczytać profilu. Otwórz „Profil gracza”, aby spróbować ponownie.'
      warning.hidden = false
    }
  } finally {
    restoringProfile = false
    profileButton.disabled = false
  }
}

mapsTab.onclick = () => show('maps')
notesTab.onclick = () => show('notes')
profileButton.onclick = () => player ? showProfile() : void restoreProfile()
for (const id of ['#shortcuts-open', '#mobile-shortcuts-open']) select(app, id).onclick = () => shortcuts.showModal()
select(app, '#shortcuts-close').onclick = () => shortcuts.close()
for (const name of ['online', 'pageshow', 'focus']) window.addEventListener(name, () => void refresh())
window.addEventListener('online', () => { if (profileLookupFailed) void restoreProfile() })
window.addEventListener('storage', (event) => {
  if (event.key === 'atlas.player' && event.newValue) {
    if (player) void refresh()
    else void restoreProfile()
  }
})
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
  const field = document.activeElement?.matches('input:not([type="checkbox"], [type="color"], [type="radio"]), textarea, [contenteditable="true"]')
  app.toggleAttribute('data-keyboard', Boolean(field && height !== undefined && window.innerHeight - height > 100))
  app.toggleAttribute('data-compact', height !== undefined && height < 300)
}
window.visualViewport?.addEventListener('resize', updateViewport)
window.addEventListener('resize', updateViewport)
app.addEventListener('focusin', updateViewport)
app.addEventListener('focusout', () => requestAnimationFrame(updateViewport))
updateViewport()
void restoreProfile()
