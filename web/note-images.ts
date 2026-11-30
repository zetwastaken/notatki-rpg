import { isolateHistory } from '@codemirror/commands'
import { Prec, StateEffect, StateField } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { noteImageAccept, noteImageLimit, noteImageTooLarge } from '../shared/note-images.mjs'
import { errorMessage, request, select } from './common'

function imageMarkdown(file: File, attachment: string, note: string) {
  const folder = note.split('/').slice(0, -1)
  const target = attachment.split('/')
  while (folder.length && folder[0] === target[0]) {
    folder.shift()
    target.shift()
  }
  const escapePart = (part: string) => encodeURIComponent(part).replace(/[()]/g, (char) => char === '(' ? '%28' : '%29')
  const href = (folder.length ? '../'.repeat(folder.length) : './') + target.map(escapePart).join('/')
  const alt = (file.name.replace(/\.[^.]*$/u, '').replace(/[\r\n]+/gu, ' ').trim().slice(0, 120) || 'Zdjęcie')
    .replace(/[\\[\]`*_~!]/gu, '\\$&')
  return `![${alt}](${href})`
}

export function noteImages(root: HTMLElement, active: (view: EditorView) => boolean,
  added: (paths: string[]) => void) {
  const input = select<HTMLInputElement>(root, '#note-image-input')
  const status = select(root, '#note-image-status')
  input.accept = noteImageAccept
  let picker: EditorView | undefined
  let uploading: EditorView | undefined
  const track = StateEffect.define<number | null>()
  const position = StateField.define<number | null>({
    create: () => null,
    update(value, transaction) {
      for (const effect of transaction.effects) if (effect.is(track)) return effect.value
      return value === null ? null : transaction.changes.mapPos(value, 1)
    },
  })

  async function upload(view: EditorView, files: File[], note: string) {
    if (!active(view) || !files.length) return
    if (uploading === view) return
    if (files.some((file) => file.size > noteImageLimit)) {
      status.textContent = noteImageTooLarge
      return
    }
    uploading = view
    status.textContent = 'Dodawanie zdjęcia…'
    view.dispatch({ effects: track.of(view.state.selection.main.to) })
    const results: { file: File; path: string }[] = []
    const errors = new Set<string>()
    for (const file of files) {
      try {
        const { path } = await request<{ path: string }>('/api/notes/images', 'POST', file)
        results.push({ file, path })
      } catch (error) {
        errors.add(errorMessage(error))
      }
      if (uploading !== view) break
    }
    if (uploading !== view) return
    uploading = undefined
    if (!active(view)) return
    const at = view.state.field(position)!
    const images = results.map(({ file, path }) => imageMarkdown(file, path, note))
    if (images.length) {
      const before = at > 0 && view.state.sliceDoc(at - 1, at) !== '\n' ? '\n' : ''
      const after = view.state.sliceDoc(at, at + 1) === '\n' ? '' : '\n'
      const insert = before + images.join('\n') + after
      added(results.map(({ path }) => path))
      view.dispatch({
        changes: { from: at, insert }, effects: track.of(null), userEvent: 'input',
        annotations: isolateHistory.of('full'), scrollIntoView: view.hasFocus,
      })
    } else view.dispatch({ effects: track.of(null) })
    status.textContent = [...errors].join(' ')
  }

  let pickerPath = ''
  input.addEventListener('change', () => {
    const view = picker
    picker = undefined
    if (view) void upload(view, Array.from(input.files ?? []), pickerPath)
    input.value = ''
  })

  return {
    clear(view: EditorView | undefined) {
      if (uploading === view) uploading = undefined
      if (picker === view) picker = undefined
      status.textContent = ''
    },
    pick(view: EditorView, path: string) {
      if (uploading === view || !active(view)) return
      picker = view
      pickerPath = path
      input.click()
    },
    extension(path: string) {
      return [
        position,
        Prec.highest(EditorView.domEventHandlers({
          paste(event, view) {
            const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'))
            if (!files.length || !active(view)) return false
            event.preventDefault()
            void upload(view, files, path)
            return true
          },
        })),
      ]
    },
  }
}
