import { syntaxTree } from '@codemirror/language'
import { isolateHistory } from '@codemirror/commands'
import { EditorSelection, type ChangeSpec, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

const lineMarker = /^(?:#{1,6}[ \t]+|>[ \t]*|(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/u
const inlineTypes = {
  '**': 'StrongEmphasis', '*': 'Emphasis', '~~': 'Strikethrough', '==': 'TextHighlight', '`': 'InlineCode',
} as const
export type InlineMark = keyof typeof inlineTypes
type InlinePart = { from: number; to: number; remove?: ChangeSpec[] }

function inlineParts(state: EditorState, from: number, to: number, marker: InlineMark) {
  const parts: InlinePart[] = []
  const tree = syntaxTree(state)
  const type = inlineTypes[marker]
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
    let formatted: InlinePart | undefined
    if (marker === '`') {
      for (let node = tree.resolveInner(a, 1); node.parent; node = node.parent) {
        if (node.name !== type || node.to < b || node.to > line.to) continue
        const [open, close] = node.getChildren('CodeMark')
        if (open && close) {
          const source = state.sliceDoc(open.to, close.from)
          const pad = source.startsWith(' ') && source.endsWith(' ') && source.trim() ? 1 : 0
          formatted = {
            from: Math.max(open.to + pad, a), to: Math.max(open.to + pad, Math.min(close.from - pad, b)),
            remove: [{ from: open.from, to: open.to + pad }, { from: close.from - pad, to: close.to }],
          }
          break
        }
      }
    } else {
      for (const start of [a - size, a]) {
        if (start < line.from || state.sliceDoc(start, start + size) !== marker) continue
        for (let node = tree.resolveInner(start, 1); node.from === start; ) {
          const end = node.to
          if (node.name === type && (end === b + size || end === b) && state.sliceDoc(end - size, end) === marker) {
            formatted = {
              from: start + size, to: end - size,
              remove: [{ from: start, to: start + size }, { from: end - size, to: end }],
            }
            break
          }
          if (!node.parent) break
          node = node.parent
        }
        if (formatted) break
      }
    }
    if (a === b && a - size >= line.from && state.sliceDoc(a - size, a + size) === marker + marker) {
      formatted ??= { from: a, to: b, remove: [{ from: a - size, to: a + size }] }
    }
    parts.push(formatted ?? { from: a, to: b })
  }
  return parts
}

const backticks = (text: string, minimum = 1) => {
  let length = minimum
  for (const match of text.matchAll(/`+/gu)) length = Math.max(length, match[0].length + 1)
  return '`'.repeat(length)
}

export function inlineActive(state: EditorState, marker: InlineMark) {
  const { from, to } = state.selection.main
  if (state.doc.lineAt(to).number - state.doc.lineAt(from).number > 100) return false
  const parts = inlineParts(state, from, to, marker)
  return parts.length > 0 && parts.every((part) => Boolean(part.remove))
}

export function toggleInline(view: EditorView, marker: InlineMark) {
  const { state } = view
  const length = marker.length
  view.dispatch(state.changeByRange((range) => {
    const parts = inlineParts(state, range.from, range.to, marker)
    if (!parts.length) return { range }
    const remove = parts.every((part) => Boolean(part.remove))
    const changes = state.changes(parts.flatMap<ChangeSpec>((part) => {
      const { from, to } = part
      if (remove) return part.remove!
      if (part.remove) return []
      if (from === to) return [{ from, insert: marker + marker }]
      if (marker === '`') {
        const text = state.sliceDoc(from, to)
        const fence = backticks(text)
        const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
        return [{ from, insert: fence + pad }, { from: to, insert: pad + fence }]
      }
      return [{ from, insert: marker }, { from: to, insert: marker }]
    }))
    const first = parts[0].from
    const last = parts[parts.length - 1].to
    const from = range.empty && !remove ? first + length : changes.mapPos(first, 1)
    const to = range.empty ? from : changes.mapPos(last, -1)
    return { changes, range: range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from) }
  }), { scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full') })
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
      : prefix === '1. ' ? /^\d+[.)][ \t]+$/u.test(existing) : existing === prefix
    return { start, existing, same }
  })
  const remove = starts.every(({ same }) => same)
  const changes = state.changes(starts.flatMap(({ start, existing, same }, i) => {
    if (!remove && same) return []
    const insert = prefix === '1. ' ? `${i + 1}. ` : prefix
    return [{ from: start, to: start + existing.length, insert: remove ? '' : insert }]
  }))
  view.dispatch({
    changes,
    selection: EditorSelection.create(state.selection.ranges.map((range) => EditorSelection.range(
      changes.mapPos(range.anchor, 1), changes.mapPos(range.head, 1),
    )), state.selection.mainIndex),
    scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full'),
  })
}

export function insertBlock(view: EditorView, kind: 'rule' | 'code') {
  const { state } = view
  const range = state.selection.main
  const first = state.doc.lineAt(range.from)
  const last = state.doc.lineAt(range.empty ? range.to : range.to - 1)
  if (kind === 'rule') {
    const insert = '\n\n---\n'
    view.dispatch({
      changes: { from: last.to, insert }, selection: { anchor: last.to + insert.length },
      scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full'),
    })
    return
  }
  const fence = backticks(state.sliceDoc(first.from, last.to), 3)
  const opening = fence + '\n'
  const closing = '\n' + fence
  const offset = (pos: number) => Math.min(pos, last.to) + opening.length
  view.dispatch({
    changes: [{ from: first.from, insert: opening }, { from: last.to, insert: closing }],
    selection: { anchor: offset(range.anchor), head: offset(range.head) },
    scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full'),
  })
}
