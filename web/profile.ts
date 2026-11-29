import { element, errorMessage, readStorage, request, select } from './common'
import { initialColor, setupPalette } from './colors'
import { compactWorkspaceQuery } from './sidebar'
import type { Player } from './types'

export function profileDialog(
  root: HTMLElement, current: () => Player | undefined, choices: () => Player[] | undefined, saved: (profile: Player) => void,
) {
  const dialog = select<HTMLDialogElement>(root, '#nick-dialog')
  const form = select<HTMLFormElement>(dialog, 'form')
  const name = select<HTMLInputElement>(dialog, '#nick-input')
  const nickField = select(dialog, '#profile-nick-field')
  const roster = select<HTMLFieldSetElement>(dialog, '#profile-roster')
  const options = select(roster, '#profile-choices')
  const colorField = select(dialog, '#profile-color-field')
  const picker = select<HTMLInputElement>(dialog, '#profile-color')
  const preview = select(dialog, '#profile-preview')
  const previewName = select(dialog, '#profile-preview-name')
  const swatches = select(dialog, '#profile-swatches')
  const submit = select<HTMLButtonElement>(dialog, '#nick-submit')
  const cancel = select<HTMLButtonElement>(dialog, '#nick-cancel')
  const problem = select(dialog, '#nick-error')
  const setColor = setupPalette(swatches, picker, (color) => {
    preview.style.setProperty('--actor-color', color)
  })

  function updatePreviewName() {
    previewName.textContent = name.value.trim() || 'Twój nick'
  }
  function drawChoices(players: Player[]) {
    options.replaceChildren(...players.map(({ id, name, color }) => {
      const option = element('label', 'profile-option')
      const radio = element('input')
      radio.type = 'radio'
      radio.name = 'profileId'
      radio.value = id
      const dot = element('span', 'profile-dot')
      dot.setAttribute('aria-hidden', 'true')
      dot.style.setProperty('--actor-color', color)
      option.append(radio, dot, element('span', '', name))
      return option
    }))
  }
  options.addEventListener('change', () => { submit.disabled = false })
  name.addEventListener('input', updatePreviewName)
  cancel.onclick = () => dialog.close()
  dialog.addEventListener('cancel', (event) => { if (!current()) event.preventDefault() })
  form.onsubmit = async (event) => {
    event.preventDefault()
    problem.textContent = ''
    submit.disabled = true
    const profileId = new FormData(form).get('profileId')
    const payload = profileId ? { profileId } : choices() ? { color: picker.value } : { name: name.value, color: picker.value }
    roster.disabled = true
    try {
      const player = await request<Player>('/api/profile', 'PUT', payload)
      saved(player)
      dialog.close()
    } catch (error) { problem.textContent = errorMessage(error) }
    finally { submit.disabled = false; roster.disabled = false }
  }

  return () => {
    if (dialog.open) return
    const player = current()
    const available = choices()
    const selecting = Boolean(available && !player)
    roster.hidden = !selecting
    nickField.hidden = Boolean(available)
    name.required = !available
    colorField.hidden = selecting
    preview.hidden = selecting
    drawChoices(selecting ? available! : [])
    name.value = player?.name ?? readStorage<string>('nick') ?? ''
    setColor(player?.color ?? initialColor)
    submit.textContent = player ? (available ? 'Zapisz kolor' : 'Zapisz profil') : 'Wejdź'
    submit.disabled = selecting
    cancel.hidden = !player
    cancel.autofocus = Boolean(player) && matchMedia(compactWorkspaceQuery).matches
    problem.textContent = ''
    updatePreviewName()
    dialog.showModal()
    if (selecting) options.querySelector('input')?.focus()
  }
}
