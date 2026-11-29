import { markerIcons } from '../shared/map-layers.mjs'
import { button, element, select, toggle } from './common'

const pictures = import.meta.glob<string>('../shared/map-icons/*.png', { eager: true, query: '?url', import: 'default' })
export const iconName = (id: string) => markerIcons[id as keyof typeof markerIcons] ?? markerIcons.classic

export function markerGlyph(id: string) {
  const src = pictures[`../shared/map-icons/${id}.png`]
  if (!src) return element('span', 'marker-classic')
  const glyph = element('img', 'marker-glyph')
  glyph.src = src
  glyph.alt = ''
  glyph.draggable = false
  return glyph
}

export function markerPicker(root: HTMLElement) {
  const dialog = select<HTMLDialogElement>(root, '#map-marker-dialog')
  const options = select(dialog, '#map-marker-options')
  select(dialog, '#map-marker-close').onclick = () => dialog.close()
  return (current: string, choose: (id: string) => void) => {
    options.replaceChildren(...Object.entries(markerIcons).map(([id, name]) => {
      const control = button(name, () => { dialog.close(); choose(id) })
      control.prepend(markerGlyph(id))
      toggle(control, current === id)
      return control
    }))
    dialog.showModal()
    options.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus()
  }
}
