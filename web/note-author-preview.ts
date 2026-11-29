import { element } from './common'
import { noteSourceBlocks } from './markdown'
import type { AuthorRun, Change } from './types'

type BlockAuthors = { first: number; last: number; authors: Map<string, Change> }

function attributedBlocks(pane: HTMLElement, text: string, runs: AuthorRun[], changes: Map<string, Change>) {
  const anchors = new Map<number, HTMLElement>()
  for (const { block, start, end } of noteSourceBlocks(pane, text)) {
    if (block.closest('.note-title-anchor, .embed-slot')) continue
    const target = block.closest<HTMLElement>('pre')
      ?? (block.matches('p, h1, h2, h3, h4, h5, h6, li, tr, hr, .callout, blockquote') ? block : null)
    if (!target) continue
    // Later, nested blocks override their parent for the lines they render.
    for (let line = start + 1; line <= end; line++) anchors.set(line, target)
  }
  const matched = new Map<HTMLElement, BlockAuthors>()
  for (const run of runs) {
    const change = changes.get(run.change)
    if (!change) continue
    for (let line = run.from; line <= run.to; line++) {
      const anchor = anchors.get(line)
      if (!anchor) continue
      let block = matched.get(anchor)
      if (!block) matched.set(anchor, block = { first: line, last: line, authors: new Map() })
      block.last = line
      if (!block.authors.has(change.actor.id)) block.authors.set(change.actor.id, change)
    }
  }
  return matched
}

export function previewAuthors(
  host: HTMLElement, pane: HTMLElement, text: string, runs: AuthorRun[], changes: Map<string, Change>,
  marker: (change: Change, showName: boolean) => HTMLElement,
) {
  const matched = attributedBlocks(pane, text, runs, changes)
  if (!matched.size) return
  const rail = element('div', 'note-preview-authors')
  rail.setAttribute('role', 'group')
  rail.setAttribute('aria-label', 'Autorzy tekstu w podglądzie')
  let prior: { id: string; line: number } | undefined
  const groups = [...matched].map(([anchor, { first, last, authors }]) => {
    const group = element('div', 'note-preview-author-group')
    const single = authors.size === 1
    anchor.classList.add('note-author-anchor')
    anchor.style.setProperty('--note-author-required', `calc(${authors.size} * var(--note-author-label-height))`)
    for (const change of authors.values()) {
      group.append(marker(change, !single || prior?.id !== change.actor.id || prior.line + 1 !== first))
      prior = single ? { id: change.actor.id, line: last } : undefined
    }
    rail.append(group)
    return { anchor, group, single }
  })
  pane.before(rail)
  host.classList.add('has-note-authors')
  let frame = 0
  const observer = new ResizeObserver(schedule)
  observer.observe(pane)
  for (const { anchor } of groups) observer.observe(anchor)
  schedule()

  function schedule() {
    if (!frame) frame = requestAnimationFrame(align)
  }

  function align() {
    frame = 0
    if (!pane.clientWidth) return
    const origin = rail.getBoundingClientRect().top
    const firstMarker = groups[0].group.firstElementChild!
    const labelHeight = Number.parseFloat(getComputedStyle(firstMarker).minHeight)
    const positions = groups.map(({ anchor, group, single }) => {
      const { top, height } = anchor.getBoundingClientRect()
      return { group, top: top - origin, height: single ? height : 0 }
    })
    let bottom = 0
    for (const [i, { group, top, height }] of positions.entries()) {
      const start = Math.max(top, bottom)
      // A list item's box can include the next attributed item in a nested list.
      const nextTop = positions[i + 1]?.top ?? Infinity
      const minHeight = Math.max(labelHeight * group.childElementCount, Math.min(height, nextTop - start))
      group.style.top = `${start}px`
      group.style.minHeight = `${minHeight}px`
      bottom = start + minHeight
    }
    rail.style.minHeight = `${bottom}px`
  }

  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    rail.remove()
    host.classList.remove('has-note-authors')
    for (const { anchor } of groups) {
      anchor.classList.remove('note-author-anchor')
      anchor.style.removeProperty('--note-author-required')
    }
  }
}
