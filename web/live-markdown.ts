import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import type { MarkdownConfig } from '@lezer/markdown'
import { splitFrontmatter } from './markdown'

const wikiPattern = /!?\[\[([^\]\r\n]+)\]\]/uy
const highlightPattern = /==(?=\S)([^\n]+?)==/uy

export const obsidianMarkdown: MarkdownConfig = {
  defineNodes: [
    'WikiLink', 'WikiLabel', { name: 'WikiMark', style: tags.processingInstruction },
    'TextHighlight', 'HighlightText', { name: 'HighlightMark', style: tags.processingInstruction },
  ],
  parseInline: [{
    name: 'ObsidianWikiLink',
    before: 'Link',
    parse(cx, next, pos) {
      if ((next !== 91 && next !== 33) || cx.char(pos + 1) !== 91) return -1
      wikiPattern.lastIndex = pos - cx.offset
      const match = wikiPattern.exec(cx.text)
      if (!match) return -1
      const body = pos + (next === 33 ? 3 : 2)
      const end = pos + match[0].length
      const alias = match[1].indexOf('|')
      const label = alias >= 0 && match[1].slice(alias + 1).trim() ? body + alias + 1 : body
      return cx.addElement(cx.elt('WikiLink', pos, end, [
        cx.elt('WikiMark', pos, label), cx.elt('WikiLabel', label, end - 2), cx.elt('WikiMark', end - 2, end),
      ]))
    },
  }, {
    name: 'ObsidianHighlight',
    parse(cx, next, pos) {
      if (next !== 61 || cx.char(pos + 1) !== 61) return -1
      highlightPattern.lastIndex = pos - cx.offset
      const match = highlightPattern.exec(cx.text)
      if (!match) return -1
      const end = pos + match[0].length
      return cx.addElement(cx.elt('TextHighlight', pos, end, [
        cx.elt('HighlightMark', pos, pos + 2), cx.elt('HighlightText', pos + 2, end - 2),
        cx.elt('HighlightMark', end - 2, end),
      ]))
    },
  }],
}

const frontmatterLength = (state: EditorState) => state.doc.line(1).text.replace(/^\uFEFF/u, '').trimEnd() === '---'
  ? splitFrontmatter(state.doc.toString()).prefix.length : 0

export const frontmatterEnd = StateField.define<number>({
  create: frontmatterLength,
  update: (end, transaction) => transaction.docChanged ? frontmatterLength(transaction.state) : end,
})

class ListMarker extends WidgetType {
  constructor(private symbol: string) { super() }
  eq(other: ListMarker) { return this.symbol === other.symbol }
  toDOM() {
    const marker = document.createElement('span')
    marker.textContent = this.symbol
    return marker
  }
}

const inlineStyles: Record<string, string> = {
  WikiLabel: 'md-live-link',
  HighlightText: 'md-live-highlight',
  StrongEmphasis: 'md-live-strong',
  Emphasis: 'md-live-emphasis',
  Strikethrough: 'md-live-strike',
  InlineCode: 'md-live-code',
}
const delimiters = new Set(['WikiMark', 'HighlightMark', 'EmphasisMark', 'StrikethroughMark', 'QuoteMark'])

function renderMarkdown(view: EditorView) {
  const { state } = view
  const ranges: Range<Decoration>[] = []
  const yamlEnd = state.field(frontmatterEnd)
  if (yamlEnd > view.viewport.to) return Decoration.none
  const active = state.selection.ranges.map((range) => ({
    from: state.doc.lineAt(range.from).from,
    to: state.doc.lineAt(range.empty ? range.to : range.to - 1).to,
  }))
  const reveal = (from: number) => {
    const line = state.doc.lineAt(from)
    return active.some((range) => line.from >= range.from && line.from <= range.to)
  }
  const mark = (from: number, to: number, className: string) => {
    if (from < to) ranges.push(Decoration.mark({ class: className }).range(from, to))
  }
  const hide = (from: number, to: number, widget?: WidgetType) => {
    if (from < to && to <= state.doc.lineAt(from).to) {
      if (reveal(from)) mark(from, to, 'md-live-syntax')
      else ranges.push(Decoration.replace({ widget }).range(from, to))
    }
  }
  const lines = new Map<number, Set<string>>()
  const styleLines = (from: number, to: number, className: string) => {
    for (let n = state.doc.lineAt(Math.max(from, view.viewport.from)).number;
      n <= state.doc.lineAt(Math.min(to, view.viewport.to)).number; n++) {
      const start = state.doc.line(n).from
      const classes = lines.get(start) ?? new Set<string>()
      classes.add(className)
      lines.set(start, classes)
    }
  }

  syntaxTree(state).iterate({
    from: Math.max(yamlEnd, view.viewport.from), to: view.viewport.to,
    enter({ name, from, to, node }) {
      if (name === 'Document') return
      if (from < yamlEnd) return false
      const heading = /^(?:ATX|Setext)Heading([1-6])$/u.exec(name)
      if (heading) {
        const setext = name.startsWith('Setext')
        const marker = node.getChild('HeaderMark')
        styleLines(from, setext && marker ? marker.from - 1 : to, 'md-live-h' + heading[1])
      } else if (name === 'HeaderMark') {
        const line = state.doc.lineAt(from)
        const padding = /^[ \t]*/u.exec(state.sliceDoc(to, line.to))![0].length
        hide(from, to + padding)
        return false
      } else if (name === 'HorizontalRule') {
        if (!reveal(from)) styleLines(from, to, 'md-live-rule')
        hide(from, to)
        return false
      } else if (name === 'Blockquote') styleLines(from, to, 'md-live-quote')
      else if (name === 'FencedCode' || name === 'CodeBlock') {
        styleLines(from, to, 'md-live-pre')
        return false
      } else if (name === 'InlineCode') {
        const [open, close] = node.getChildren('CodeMark')
        if (open && close) {
          hide(open.from, open.to)
          hide(close.from, close.to)
          mark(open.to, close.from, 'md-live-code')
        }
        return false
      } else if (name === 'Link') {
        const [open, close] = node.getChildren('LinkMark')
        if (open && close && state.sliceDoc(close.from, close.to + 1) === '](' && to <= state.doc.lineAt(from).to) {
          hide(open.from, open.to)
          mark(open.to, close.from, 'md-live-link')
          hide(close.from, to)
        }
      } else if (name === 'ListMark' && node.nextSibling?.name === 'Task') {
        const task = node.nextSibling.getChild('TaskMarker')
        if (task) hide(from, task.to, new ListMarker(state.sliceDoc(task.from, task.to).toLowerCase() === '[x]' ? '☑' : '☐'))
      } else if (name === 'ListMark' && to - from === 1) hide(from, to, new ListMarker('•'))
      else if (delimiters.has(name)) hide(from, to)
      else if (inlineStyles[name]) mark(from, to, inlineStyles[name])
    },
  })
  for (const [from, classes] of lines) ranges.push(Decoration.line({ class: [...classes].join(' ') }).range(from))
  return Decoration.set(ranges, true)
}

const liveFormatting = ViewPlugin.fromClass(class {
  decorations
  constructor(view: EditorView) { this.decorations = renderMarkdown(view) }
  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.viewportChanged
      || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = renderMarkdown(update.view)
  }
}, { decorations: (plugin) => plugin.decorations })

export const liveMarkdown = [
  liveFormatting, EditorView.editorAttributes.of({ class: 'atlas-live-md' }),
]
