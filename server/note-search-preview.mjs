import { md, splitFrontmatter, wikiLinkParts } from '../shared/markdown.mjs'
import { searchRanges, sourceLines } from '../shared/note-search.mjs'

const formats = new Map([
  ['strong_open', 'strong'], ['em_open', 'em'], ['s_open', 's'], ['link_open', 'link'],
])

function inlineRuns(children, env) {
  const formatting = []
  const runs = []
  const add = (text, style) => {
    if (text) runs.push({ text, styles: style ? [...formatting, style] : [...formatting] })
  }
  for (const child of children) {
    const format = formats.get(child.type)
    if (format) formatting.push(format)
    else if (child.nesting === -1 && formats.has(child.type.replace(/_close$/u, '_open'))) formatting.pop()
    else if (child.type === 'softbreak' || child.type === 'hardbreak') add(' ')
    else if (child.type === 'code_inline') add(child.content, 'code')
    else if (child.type === 'highlight') add(child.content, 'highlight')
    else if (child.type === 'callout_title') add(`${child.content} `, 'strong')
    else if (child.type === 'image') add(md.renderer.renderInlineAsText(child.children ?? [], md.options, env))
    else if (child.type === 'wikilink') add(wikiLinkParts(child.content).label, 'link')
    else if (child.type === 'text' || child.type === 'obsidian_tag') add(child.content)
  }
  return runs
}

function* matchingBlocks(tokens, linesWithHits, env) {
  const relevant = (map) => map && linesWithHits.some((line) => map[0] <= line && line < map[1])
  let row
  for (const token of tokens) {
    if (token.type === 'tr_open') row = relevant(token.map) ? { map: token.map, runs: [] } : undefined
    else if (token.type === 'tr_close' && row) {
      yield row
      row = undefined
    } else if (token.type === 'inline' && row) {
      if (row.runs.length) row.runs.push({ text: ' · ', styles: [] })
      row.runs.push(...inlineRuns(token.children ?? [], env))
    } else if (relevant(token.map)) {
      if (token.type === 'inline') yield { map: token.map, runs: inlineRuns(token.children ?? [], env) }
      else if (token.type === 'fence' || token.type === 'code_block') {
        yield { map: token.map, runs: [{ text: token.content.replace(/\n/gu, ' '), styles: ['code'] }] }
      }
    }
  }
}

function formatExcerpt(runs, length, { from, to }) {
  const start = Math.max(0, from - 42)
  const end = Math.min(length, to + 58)
  const clip = []
  if (start) clip.push({ text: '…', styles: [] })
  let offset = 0
  for (const { text, styles } of runs) {
    const limit = offset + text.length
    for (const [left, right, matched] of [[start, from, false], [from, to, true], [to, end, false]]) {
      const begin = Math.max(left, offset)
      const finish = Math.min(right, limit)
      if (begin < finish) clip.push({ text: text.slice(begin - offset, finish - offset), styles, matched })
    }
    offset = limit
    if (offset >= end) break
  }
  if (end < length) clip.push({ text: '…', styles: [] })
  return clip
}

export function formatSearchHits(note, index, needle, hits) {
  const { body, prefix } = splitFrontmatter(note.text)
  const offset = sourceLines(prefix).length - 1
  const candidates = hits.filter(({ line }) => line >= offset)
  if (!candidates.length) return
  const lines = sourceLines(note.text)
  const env = { path: note.path, index }
  const tokens = md.parse(body, env)
  for (const { map, runs } of matchingBlocks(tokens, candidates.map(({ line }) => line - offset), env)) {
    const start = offset + map[0]
    const end = offset + map[1]
    const text = runs.map((run) => run.text).join('')
    const formatted = [...searchRanges(text, needle)]
    const raw = lines.slice(start, end).flatMap((line, index) =>
      [...searchRanges(line, needle)].map(({ from }) => ({ line: start + index, column: from })))
    if (raw.length !== formatted.length) continue
    for (const hit of candidates) {
      if (hit.line < start || hit.line >= end) continue
      const occurrence = raw.findIndex(({ line, column }) => line === hit.line && column === hit.column)
      if (occurrence !== -1) hit.preview = formatExcerpt(runs, text.length, formatted[occurrence])
    }
  }
}
