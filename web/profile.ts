import { button, errorMessage, readStorage, request, select, toggle } from './common'
import type { Player } from './types'

export const initialColor = '#e1ad58'
const palette = [
  [initialColor, 'Bursztyn'], ['#f5cf65', 'Złoto'], ['#f69952', 'Mandarynka'],
  ['#fa786a', 'Koral'], ['#f16381', 'Malina'], ['#e895c7', 'Róż'],
  ['#c998f0', 'Lilia'], ['#a697f3', 'Indygo'], ['#779ef0', 'Chabrowy'],
  ['#81bddd', 'Błękit'], ['#5fdbe3', 'Cyjan'], ['#62c7bb', 'Turkus'],
  ['#7fd4a6', 'Mięta'], ['#93cc66', 'Zieleń'], ['#bed975', 'Limonka'],
  ['#c8a585', 'Miedź'], ['#b6c3d5', 'Stal'], ['#eadfca', 'Krem'],
]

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
  const options = palette.map(([color, label]) => {
    const swatch = button('', () => { picker.value = color; updatePreview() }, 'color-swatch')
    swatch.setAttribute('aria-label', label)
    swatch.title = label
    swatch.dataset.color = color
    swatch.style.setProperty('--swatch-color', color)
    return swatch
  })
  swatches.replaceChildren(...options)

  function updatePreview() {
    preview.style.setProperty('--actor-color', picker.value)
    previewName.textContent = name.value.trim() || 'Twój nick'
    for (const option of options) toggle(option, option.dataset.color === picker.value)
  }
  picker.addEventListener('input', updatePreview)
  name.addEventListener('input', updatePreview)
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
    picker.value = player?.color ?? initialColor
    submit.textContent = player ? 'Zapisz profil' : 'Wejdź'
    cancel.hidden = !player
    problem.textContent = ''
    updatePreview()
    dialog.showModal()
  }
}
