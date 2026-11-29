/**
 * @template T
 * @param {{colorBy?: T | null, createdBy?: T, editedBy?: T}} feature
 * @returns {T | null}
 */
export function colorOwner(feature) {
  return feature.colorBy === undefined ? feature.editedBy ?? feature.createdBy ?? null : feature.colorBy
}

/**
 * @template {{color: string}} T
 * @param {'profile' | 'custom' | 'keep' | undefined} choice
 * @param {string} color
 * @param {{color: string, colorBy?: T | null, createdBy?: T, editedBy?: T} | undefined} current
 * @param {T | null | undefined} actor
 * @returns {{color: string, colorBy?: T | null}}
 */
export function nextMapColor(choice, color, current, actor) {
  if (current && (choice === 'keep' || (choice === undefined && current.colorBy !== undefined))) {
    return { color: current.color, colorBy: colorOwner(current) }
  }
  if (choice === 'custom') return { color, colorBy: null }
  if (choice === 'profile') return { color: actor?.color ?? color, colorBy: actor ?? null }
  return { color: actor?.color ?? color }
}
