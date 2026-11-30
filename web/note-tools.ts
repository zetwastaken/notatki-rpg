import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { Prec, StateEffect, StateField, type EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin, keymap, showTooltip, type Tooltip } from '@codemirror/view'
import { button, element, select, toggle } from './common'
import { inlineActive, insertBlock, toggleInline, toggleLinePrefix, type InlineMark } from './note-format'

type Action = {
  label: string
  icon: string
  run: (view: EditorView) => void
  marker?: InlineMark
  shortcut?: string
}

const inline: Action[] = [
  { label: 'Pogrubienie', icon: 'B', marker: '**', shortcut: 'B', run: (view) => toggleInline(view, '**') },
  { label: 'Kursywa', icon: '𝑰', marker: '*', shortcut: 'I', run: (view) => toggleInline(view, '*') },
  { label: 'Przekreślenie', icon: 'S̶', marker: '~~', run: (view) => toggleInline(view, '~~') },
  { label: 'Wyróżnij', icon: '▰', marker: '==', run: (view) => toggleInline(view, '==') },
  { label: 'Kod w tekście', icon: '‹/›', marker: '`', run: (view) => toggleInline(view, '`') },
]
const blocks: Action[] = [
  { label: 'Nagłówek 1', icon: 'H₁', run: (view) => toggleLinePrefix(view, '# ') },
  { label: 'Nagłówek 2', icon: 'H₂', run: (view) => toggleLinePrefix(view, '## ') },
  { label: 'Nagłówek 3', icon: 'H₃', run: (view) => toggleLinePrefix(view, '### ') },
  { label: 'Lista punktowana', icon: '•', run: (view) => toggleLinePrefix(view, '- ') },
  { label: 'Lista numerowana', icon: '1.', run: (view) => toggleLinePrefix(view, '1. ') },
  { label: 'Lista zadań', icon: '☐', run: (view) => toggleLinePrefix(view, '- [ ] ') },
  { label: 'Cytat', icon: '❝', run: (view) => toggleLinePrefix(view, '> ') },
  { label: 'Blok kodu', icon: '‹/›', run: (view) => insertBlock(view, 'code') },
  { label: 'Linia pozioma', icon: '—', run: (view) => insertBlock(view, 'rule') },
]

function withIcon(control: HTMLButtonElement, icon: string) {
  const glyph = element('span', 'note-tool-icon', icon)
  glyph.setAttribute('aria-hidden', 'true')
  control.prepend(glyph)
  return control
}

export function noteTools(root: HTMLElement, editor: () => EditorView | undefined,
  composing: () => boolean, insertLink: (view: EditorView) => void, insertImage: (view: EditorView) => void) {
  const host = select(root, '.markdown-tools')
  const toolbar = select(host, '#markdown-tools')
  const panels = select(host, '.note-tool-panels')
  const dismissSelection = StateEffect.define<null>()
  const pointerHasHover = window.matchMedia('(hover: hover) and (pointer: fine)')
  const link: Action = { label: 'Link', icon: '↗', shortcut: 'K', run: insertLink }
  let opened: { trigger: HTMLButtonElement; panel: HTMLElement; refresh: (state: EditorState) => void } | undefined

  const close = (restoreFocus = false) => {
    if (!opened) return false
    const { trigger, panel } = opened
    opened = undefined
    if (restoreFocus && panel.contains(document.activeElement)) trigger.focus({ preventScroll: true })
    panel.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    return true
  }

  const run = (action: Action, view = editor()) => {
    if (!view || composing()) return
    view.focus()
    action.run(view)
    close()
  }

  function actionButtons(host: HTMLElement, actions: Action[], showLabels: boolean, view?: EditorView) {
    const controls = actions.map((action) => {
      const control = withIcon(button(showLabels ? action.label : '', () => run(action, view)), action.icon)
      if (!showLabels) control.setAttribute('aria-label', action.label)
      control.title = action.shortcut ? `${action.label} (Ctrl/⌘+${action.shortcut})` : action.label
      if (action.shortcut) control.setAttribute('aria-keyshortcuts', `Control+${action.shortcut} Meta+${action.shortcut}`)
      host.append(control)
      return { control, marker: action.marker }
    })
    return (state: EditorState) => {
      for (const { control, marker } of controls) {
        if (marker) toggle(control, inlineActive(state, marker))
      }
    }
  }

  function menu(id: string, label: string, icon: string, actions: Action[]) {
    const panel = element('div', 'note-tool-menu')
    panel.id = id
    panel.hidden = true
    panel.setAttribute('role', 'group')
    panel.setAttribute('aria-label', label === 'Wstaw' ? 'Elementy Markdown' : 'Formatowanie tekstu')
    const refresh = actionButtons(panel, actions, true)
    const trigger = withIcon(element('button', 'note-tool-trigger', label), icon)
    trigger.type = 'button'
    trigger.setAttribute('aria-expanded', 'false')
    trigger.setAttribute('aria-controls', panel.id)
    trigger.addEventListener('click', (event) => {
      const alreadyOpen = opened?.trigger === trigger
      close(true)
      const view = editor()
      if (alreadyOpen || !view || composing()) return
      opened = { trigger, panel, refresh }
      refresh(view.state)
      panel.hidden = false
      trigger.setAttribute('aria-expanded', 'true')
      if (event.detail === 0) panel.querySelector('button')?.focus({ preventScroll: true })
    })
    toolbar.append(trigger)
    panels.append(panel)
    return trigger
  }

  const format = menu('note-format-options', 'Formatuj', 'Aa', inline)
  menu('note-insert-options', 'Wstaw', '+', [
    { label: 'Zdjęcie', icon: '▧', run: insertImage }, ...blocks,
  ])
  actionButtons(toolbar, [link], true)
  const historyTool = (label: string, icon: string, command: typeof undo) => {
    const control = withIcon(button('', () => {
      if (control.getAttribute('aria-disabled') === 'false') run({ label, icon, run: command })
    }), icon)
    control.className = 'note-history-tool'
    control.setAttribute('aria-label', label)
    control.title = label
    control.setAttribute('aria-disabled', 'true')
    toolbar.append(control)
    return control
  }
  const back = historyTool('Cofnij', '↶', undo)
  const forward = historyTool('Ponów', '↷', redo)
  host.addEventListener('mousedown', (event) => {
    if ((event.target as Element).closest('button')) event.preventDefault()
  })
  document.addEventListener('pointerdown', (event) => {
    if (opened && !host.contains(event.target as Node)) close()
  })
  host.addEventListener('focusout', (event) => {
    if (opened && event.relatedTarget instanceof Node && !host.contains(event.relatedTarget)) close()
  })
  host.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && close(true)) event.preventDefault()
  })

  const controls = Array.from(toolbar.querySelectorAll('button'))
  const tabTo = (current: HTMLButtonElement) => {
    controls.forEach((control) => { control.tabIndex = control === current ? 0 : -1 })
  }
  tabTo(format)
  toolbar.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLButtonElement) tabTo(event.target)
  })
  toolbar.addEventListener('keydown', (event) => {
    const i = controls.indexOf(event.target as HTMLButtonElement)
    if (i < 0) return
    const move = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: controls.length - 1 }[event.key]
    if (move === undefined) return
    event.preventDefault()
    close()
    controls[(move + controls.length) % controls.length].focus({ preventScroll: true })
  })

  const createSelectionTools: Tooltip['create'] = (view) => {
    const dom = element('div', 'note-selection-tools')
    dom.setAttribute('role', 'group')
    dom.setAttribute('aria-label', 'Formatowanie zaznaczenia')
    const refresh = actionButtons(dom, [...inline, link], false, view)
    dom.querySelectorAll('button').forEach((control) => { control.tabIndex = -1 })
    dom.addEventListener('mousedown', (event) => event.preventDefault())
    refresh(view.state)
    return { dom, offset: { x: 0, y: 7 }, update: ({ state }) => refresh(state) }
  }

  const selectionTooltip = (state: EditorState): Tooltip | null => {
    const { from, to } = state.selection.main
    if (from === to || !pointerHasHover.matches) return null
    return { pos: from, end: to, above: true, create: createSelectionTools }
  }

  const selectionTools = StateField.define<Tooltip | null>({
    create: selectionTooltip,
    update(tooltip, transaction) {
      if (transaction.effects.some((effect) => effect.is(dismissSelection))) return null
      if (!transaction.startState.selection.eq(transaction.state.selection)) return selectionTooltip(transaction.state)
      return tooltip
    },
    provide: (field) => showTooltip.from(field),
  })

  const refresh = (state: EditorState) => {
    format.classList.toggle('has-selection', !state.selection.main.empty)
    back.setAttribute('aria-disabled', String(!undoDepth(state)))
    forward.setAttribute('aria-disabled', String(!redoDepth(state)))
    opened?.refresh(state)
  }

  const extension = [
    selectionTools,
    ViewPlugin.define((view) => {
      refresh(view.state)
      return {
        update({ state, docChanged, selectionSet, focusChanged }) {
          if (docChanged || selectionSet || focusChanged) refresh(state)
        },
        destroy() { close() },
      }
    }),
    Prec.high(keymap.of([
      { key: 'Alt-F10', run: () => { format.focus({ preventScroll: true }); return true } },
      { key: 'Escape', run: (view) => {
        if (close(true)) return true
        if (!view.state.field(selectionTools)) return false
        view.dispatch({ effects: dismissSelection.of(null) })
        return true
      } },
      ...[...inline, link].flatMap((action) => action.shortcut ? [{
        key: 'Mod-' + action.shortcut.toLowerCase(), run: (view: EditorView) => { run(action, view); return true },
      }] : []),
    ])),
  ]
  return { close, extension }
}
