import { element, select } from './common'

export const compactWorkspaceQuery = '(max-width: 820px), (pointer: coarse) and (max-height: 500px)'

export function mobileSidebar(root: HTMLElement, name: 'notes' | 'maps') {
  const panel = select(root, `#${name}-panel`)
  const show = select(root, `#${name}-show`)
  const close = select(root, `#${name}-hide`)
  const work = select(root, '.work-area')
  const narrow = matchMedia(compactWorkspaceQuery)
  const scrim = element('div', 'sidebar-scrim')
  scrim.hidden = true
  panel.after(scrim)
  let open = false

  function setOpen(next: boolean) {
    const restoreFocus = open && (panel.contains(document.activeElement) || document.activeElement === document.body)
    open = next && narrow.matches
    panel.classList.toggle('panel-open', open)
    show.setAttribute('aria-expanded', String(open))
    scrim.hidden = !open
    work.inert = open
    if (open) close.focus({ preventScroll: true })
    else if (restoreFocus && narrow.matches) show.focus({ preventScroll: true })
  }

  show.addEventListener('click', () => setOpen(true))
  close.addEventListener('click', () => setOpen(false))
  scrim.addEventListener('click', () => setOpen(false))
  narrow.addEventListener('change', () => setOpen(false))
  root.addEventListener('keydown', (event) => {
    if (!open || event.defaultPrevented || event.key !== 'Escape' || event.isComposing
      || (event.target as Element).closest('dialog[open]')) return
    event.preventDefault()
    setOpen(false)
  })
  return setOpen
}
