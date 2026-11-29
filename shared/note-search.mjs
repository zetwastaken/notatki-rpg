/** @param {string} text */
export const foldSearch = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[łŁ]/gu, 'L').toUpperCase()

/** @param {string} text */
export const sourceLines = (text) => text.split(/\r\n|\r|\n/u)

/** @param {string} text @param {string} needle */
export function* searchRanges(text, needle) {
  if (!needle) return
  const folded = foldSearch(text)
  let index = folded.indexOf(needle)
  if (index === -1) return
  // A decomposed accent or a case-fold expansion can change the UTF-16 offsets.
  const offsets = folded.length !== text.length || /\p{M}/u.test(text) ? [] : undefined
  if (offsets) {
    for (const part of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
      const range = { from: part.index, to: part.index + part[0].length }
      for (const _ of foldSearch(part[0]).split('')) offsets.push(range)
    }
  }
  let end = 0
  while (index !== -1) {
    const from = offsets?.[index].from ?? index
    const to = offsets?.[index + needle.length - 1].to ?? index + needle.length
    if (from >= end) {
      yield { from, to }
      end = to
    }
    index = folded.indexOf(needle, index + needle.length)
  }
}

/** @param {string} line @param {{from: number, to: number}} range */
export function searchExcerpt(line, { from, to }) {
  const left = Math.max(0, from - 42)
  const right = Math.min(line.length, to + 58)
  return {
    before: (left ? '…' : '') + line.slice(left, from).trimStart(),
    term: line.slice(from, to),
    after: line.slice(to, right).trimEnd() + (right < line.length ? '…' : ''),
  }
}
