import { button, select, toggle } from './common'
import type { MapColorChoice } from './types'

export const initialColor = '#e1ad58'
const palette = [
  [initialColor, 'Bursztyn'], ['#f5cf65', 'Złoto'], ['#f69952', 'Mandarynka'],
  ['#fa786a', 'Koral'], ['#f16381', 'Malina'], ['#e895c7', 'Róż'],
  ['#c998f0', 'Lilia'], ['#a697f3', 'Indygo'], ['#779ef0', 'Chabrowy'],
  ['#81bddd', 'Błękit'], ['#5fdbe3', 'Cyjan'], ['#62c7bb', 'Turkus'],
  ['#7fd4a6', 'Mięta'], ['#93cc66', 'Zieleń'], ['#bed975', 'Limonka'],
  ['#c8a585', 'Miedź'], ['#b6c3d5', 'Stal'], ['#eadfca', 'Krem'],
]

export function setupPalette(swatches: HTMLElement, picker: HTMLInputElement, onColor: (color: string) => void) {
  const options = palette.map(([color, label]) => {
    const swatch = button('', () => setColor(color), 'color-swatch')
    swatch.setAttribute('aria-label', label)
    swatch.title = label
    swatch.style.setProperty('--swatch-color', color)
    return { swatch, color }
  })
  swatches.replaceChildren(...options.map(({ swatch }) => swatch))

  function update() {
    for (const { swatch, color } of options) toggle(swatch, color === picker.value)
    onColor(picker.value)
  }

  function setColor(color: string) {
    picker.value = color
    update()
  }

  picker.addEventListener('input', update)
  return setColor
}

export type ColorSelection = { choice: MapColorChoice; color: string }

export function mapColorDialog(root: HTMLElement, profileColor: () => string) {
  const dialog = select<HTMLDialogElement>(root, '#map-color-dialog')
  const preview = select(dialog, '#map-color-preview')
  const profile = select<HTMLButtonElement>(dialog, '#map-profile-color')
  let selected: ColorSelection = { choice: 'profile', color: profileColor() }
  let apply: (paint: ColorSelection) => void
  const setColor = setupPalette(select(dialog, '#map-swatches'), select(dialog, '#map-custom-color'), (color) => {
    selected = { choice: 'custom', color }
    preview.style.setProperty('--actor-color', color)
    toggle(profile, false)
  })
  function showSelection(paint: ColorSelection) {
    setColor(paint.color)
    selected = paint
    toggle(profile, paint.choice === 'profile')
  }
  profile.onclick = () => showSelection({ choice: 'profile', color: profileColor() })
  select(dialog, '#map-color-cancel').onclick = () => dialog.close()
  select<HTMLFormElement>(dialog, 'form').onsubmit = (event) => {
    event.preventDefault()
    dialog.close()
    apply(selected)
  }
  return (paint: ColorSelection, onApply: (paint: ColorSelection) => void) => {
    apply = onApply
    showSelection(paint)
    dialog.showModal()
  }
}
