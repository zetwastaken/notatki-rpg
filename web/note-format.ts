import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type ChangeSpec, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

const lineMarker = /^(?:#{1,6}[ \t]+|(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/u

function inlineParts(state: EditorState, from: number, to: number, marker: string) {
  const parts = []
  const tree = syntaxTree(state)
  const type = marker === '**' ? 'StrongEmphasis' : marker === '*' ? 'Emphasis' : 'TextHighlight'
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) {
    const line = state.doc.line(n)
    const start = Math.max(line.from, from)
    const end = Math.min(line.to, to)
    const text = state.sliceDoc(start, end)
    if (!text.trim() && from !== to) continue
    const left = text.length - text.trimStart().length
    const right = text.trimEnd().length
    const prefix = start === line.from ? lineMarker.exec(text.slice(left))?.[0].length ?? 0 : 0
    const a = start + left + prefix
    const b = start + right
    if (a > b) continue
    const size = marker.length
    let formatted: { from: number; to: number; formatted: true } | undefined
    for (const start of [a - size, a]) {
      if (start < line.from || state.sliceDoc(start, start + size) !== marker) continue
      for (let node = tree.resolveInner(start, 1); node.from === start; ) {
        const end = node.to
        if (node.name === type && (end === b + size || end === b) && state.sliceDoc(end - size, end) === marker) {
          formatted = { from: start + size, to: end - size, formatted: true }
          break
        }
        if (!node.parent) break
        node = node.parent
      }
      if (formatted) break
    }
    if (a === b && a - size >= line.from && state.sliceDoc(a - size, a + size) === marker + marker) {
      formatted = { from: a, to: b, formatted: true }
    }
    parts.push(formatted ?? { from: a, to: b, formatted: false })
  }
  return parts
}

export function toggleInline(view: EditorView, marker: string) {
  const { state } = view
  const length = marker.length
  view.dispatch(state.changeByRange((range) => {
    const parts = inlineParts(state, range.from, range.to, marker)
    if (!parts.length) return { range }
    const remove = parts.every(({ formatted }) => formatted)
    const changes = state.changes(parts.flatMap<ChangeSpec>(({ from, to, formatted }) => {
      if (remove) return [{ from: from - length, to: from }, { from: to, to: to + length }]
      if (formatted) return []
      return from === to ? [{ from, insert: marker + marker }] : [{ from, insert: marker }, { from: to, insert: marker }]
    }))
    const first = parts[0].from
    const last = parts[parts.length - 1].to
    const from = range.empty && !remove ? first + length : changes.mapPos(first, 1)
    const to = range.empty ? from : changes.mapPos(last, -1)
    return { changes, range: range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from) }
  }), { scrollIntoView: true, userEvent: 'input' })
  return true
}

export function toggleLinePrefix(view: EditorView, prefix: string) {
  const { state } = view
  const positions = new Set<number>()
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.empty ? range.to : range.to - 1).number
    for (let i = state.doc.lineAt(range.from).number; i <= last; i++) {
      positions.add(state.doc.line(i).from)
    }
  }
  const starts = [...positions].map((from) => {
    const line = state.doc.lineAt(from)
    const start = from + /^[ \t]*/u.exec(line.text)![0].length
    const text = state.sliceDoc(start, line.to)
    const existing = lineMarker.exec(text)?.[0] ?? ''
    const same = prefix === '- [ ] ' ? /^(?:[-+*]|\d+[.)])\s+\[[ xX]\]\s+$/u.test(existing)
      : existing === prefix
    return { start, existing, same }
  })
  const remove = starts.every(({ same }) => same)
  const changes = state.changes(starts.filter(({ same }) => remove || !same).map(({ start, existing }) =>
    ({ from: start, to: start + existing.length, insert: remove ? '' : prefix })))
  view.dispatch({
    changes,
    selection: EditorSelection.create(state.selection.ranges.map((range) => EditorSelection.range(
      changes.mapPos(range.anchor, 1), changes.mapPos(range.head, 1),
    )), state.selection.mainIndex),
    scrollIntoView: true, userEvent: 'input',
  })
}
