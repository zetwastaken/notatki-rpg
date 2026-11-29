import { errorMessage, readStorage, request, select } from './common'
import { initialColor, setupPalette } from './colors'
import type { Player } from './types'

export function profileDialog(root: HTMLElement, current: () => Player | undefined, saved: (profile: Player) => void) {
  const dialog = select<HTMLDialogElement>(root, '#nick-dialog')
  const form = select<HTMLFormElement>(dialog, 'form')
  const name = select<HTMLInputElement>(dialog, '#nick-input')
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
  name.addEventListener('input', updatePreviewName)
  cancel.onclick = () => dialog.close()
  dialog.addEventListener('cancel', (event) => { if (!current()) event.preventDefault() })
  form.onsubmit = async (event) => {
    event.preventDefault()
    problem.textContent = ''
    submit.disabled = true
    try {
      const player = await request<Player>('/api/profile', 'PUT', { name: name.value, color: picker.value })
      saved(player)
      dialog.close()
    } catch (error) { problem.textContent = errorMessage(error) }
    finally { submit.disabled = false }
  }

  return () => {
    if (dialog.open) return
    const player = current()
    name.value = player?.name ?? readStorage<string>('nick') ?? ''
    setColor(player?.color ?? initialColor)
    submit.textContent = player ? 'Zapisz profil' : 'Wejdź'
    cancel.hidden = !player
    problem.textContent = ''
    updatePreviewName()
    dialog.showModal()
  }
}
