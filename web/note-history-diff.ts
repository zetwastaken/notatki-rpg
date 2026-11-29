import { diffWordsWithSpace } from 'diff'
import DOMPurify from 'dompurify'
import { md } from '../shared/markdown.mjs'
import { element } from './common'
import type { NoteChange, NoteIndex } from './types'

type Line = NoteChange['lines'][number]
type Block = { before: Line[]; after: Line[] }
type Range = { from: number; to: number }

function blocks(lines: Line[]) {
  const result: Block[] = []
  let current: Block = { before: [], after: [] }
  let offset = 0
  for (const line of lines) {
    const previous = current.after.at(-1) ?? current.before.at(-1)
    const adjacent = !previous || (line.sign === previous.sign
      ? previous.line + 1 === line.line
      : line.sign === '+' && current.before[0].line + offset === line.line)
    if (!adjacent) {
      result.push(current)
      offset += current.after.length - current.before.length
      current = { before: [], after: [] }
    }
    current[line.sign === '+' ? 'after' : 'before'].push(line)
  }
  if (current.before.length || current.after.length) result.push(current)
  return result
}

function snapshot(lines: Line[], sign: Line['sign'], env: { path: string; index: NoteIndex }) {
  const section = element('section', 'note-history-side')
  section.dataset.sign = sign
  const first = lines[0].line
  const last = lines.at(-1)!.line
  const label = sign === '+' ? 'Po' : 'Przed'
  const heading = element('div', 'note-history-side-heading')
  heading.append(element('strong', '', label), element('span', 'muted', first === last ? `Wiersz ${first}` : `Wiersze ${first}–${last}`))
  const body = element('div', 'note-history-text')
  const source = lines.map(({ text }) => text).join('\n')
  body.innerHTML = DOMPurify.sanitize(md.render(source, env), {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 's', 'code', 'pre', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'ul', 'ol', 'li', 'mark', 'table', 'thead', 'tbody', 'tr', 'td', 'th'],
    ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false,
  })
  if (!body.textContent?.trim()) body.textContent = source.trim() || 'Pusty wiersz'
  section.append(heading, body)
  if (lines.some(({ clipped }) => clipped)) section.append(element('div', 'muted note-history-clip', 'Zachowany fragment…'))
  return { section, body, source }
}

function markRanges(body: HTMLElement, ranges: Range[]) {
  if (!ranges.length) return
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; offset: number }[] = []
  let offset = 0
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push({ node, offset })
    offset += node.length
  }
  let last = ranges.length - 1
  for (const { node, offset } of nodes.reverse()) {
    const end = offset + node.length
    while (last >= 0 && ranges[last].from >= end) last--
    for (let i = last; i >= 0 && ranges[i].to > offset; i--) {
      const from = Math.max(0, ranges[i].from - offset)
      const to = Math.min(end, ranges[i].to) - offset
      const words = node.data.slice(from, to)
      if (!words.trim()) continue
      node.splitText(to)
      node.splitText(from).replaceWith(element('mark', 'note-history-change', words))
    }
  }
}

function highlightWords(before: HTMLElement, after: HTMLElement) {
  const left: Range[] = []
  const right: Range[] = []
  let old = 0
  let next = 0
  for (const { value, added, removed } of diffWordsWithSpace(before.textContent ?? '', after.textContent ?? '',
    { timeout: 30, maxEditLength: 700 }) ?? []) {
    if (added) right.push({ from: next, to: next + value.length })
    if (removed) left.push({ from: old, to: old + value.length })
    if (!added) old += value.length
    if (!removed) next += value.length
  }
  markRanges(before, left)
  markRanges(after, right)
}

export function historyDiff(event: NoteChange, path: string, index: NoteIndex) {
  const diff = element('div', 'note-diff')
  const lines = event.truncated ? event.lines.map((line) => line.text.length === 240 && line.clipped === undefined
    ? { ...line, clipped: true } : line) : event.lines
  const partial = lines.some(({ clipped }) => clipped)
  for (const block of blocks(lines)) {
    if (![...block.before, ...block.after].some(({ text }) => text.trim())) continue
    const group = element('div', 'note-history-block')
    const before = block.before.length ? snapshot(block.before, '−', { path, index }) : undefined
    const after = block.after.length ? snapshot(block.after, '+', { path, index }) : undefined
    if (before && after) {
      group.classList.add('note-history-pair')
      group.append(before.section, after.section)
      const blockIsPartial = [...block.before, ...block.after].some(({ clipped }) => clipped)
      if (!blockIsPartial && before.body.textContent === after.body.textContent && before.source !== after.source) {
        if (before.body.innerHTML !== after.body.innerHTML) diff.append(element('p', 'muted', 'Zmiana formatowania'))
        else {
          const source = element('details', 'note-history-parts')
          source.append(element('summary', '', 'Zmiana zapisu Markdown'),
            element('pre', '', before.source), element('pre', '', after.source))
          group.append(source)
        }
      } else if (!blockIsPartial) highlightWords(before.body, after.body)
    } else if (before) group.append(before.section)
    else if (after) group.append(after.section)
    diff.append(group)
  }
  if (event.truncated && !partial) diff.append(element('p', 'muted', event.lines.length
    ? 'Widoczny jest fragment zmiany.' : 'Podgląd tej zmiany jest niedostępny.'))
  else if (!event.lines.length) diff.append(element('p', 'muted', 'Bez zmian w treści.'))
  else if (!diff.childElementCount) diff.append(element('p', 'muted', 'Zmieniono odstępy.'))
  return diff
}
