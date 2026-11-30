import path from 'node:path'
import { atomicWrite, HttpError, readLimited } from './files.mjs'

const journalLimit = 32 * 1024 * 1024

export function noteMoves(root) {
  const file = path.join(root, '.atlas-note-moves.json')
  let state
  async function load() {
    if (state) return state
    const previous = await readLimited(file, journalLimit).catch((error) => {
      if (error.status !== 404) throw error
    })
    return state = previous ? JSON.parse(previous.bytes) : { redirects: [] }
  }
  async function save(next) {
    const bytes = Buffer.from(JSON.stringify(next) + '\n')
    if (bytes.length > journalLimit) throw new HttpError(413, 'Przeniesienie zmienia zbyt dużo tekstu w jednym kroku.')
    await atomicWrite(file, bytes, { mode: 0o600 })
    state = next
  }
  return { load, save }
}
