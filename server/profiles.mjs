import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { atomicWrite, HttpError, invalid, readLimited, revision, serialQueue } from './files.mjs'

const limit = 1024 * 1024
export const playerColor = /^#[a-f0-9]{6}$/iu
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u
const publicProfile = ({ id, name, color }) => ({ id, name, color })

export async function profilesStore(root) {
  const file = path.join(root, '.atlas-players.json')
  const queue = serialQueue()
  const saved = await readLimited(file, limit).catch((error) => {
    if (error.status !== 404) throw error
    return undefined
  })
  const entries = saved ? JSON.parse(saved.bytes) : []
  if (!Array.isArray(entries) || entries.some(({ tokenHash, id, name, color }) =>
    !/^[a-f0-9]{64}$/u.test(tokenHash) || !uuid.test(id) || typeof name !== 'string' || !playerColor.test(color))) {
    throw new Error('Nieprawidłowy plik profili Atlasu.')
  }
  let profiles = new Map(entries.map((entry) => [entry.tokenHash, entry]))

  function identify(token) {
    if (!token) return null
    if (typeof token !== 'string' || !uuid.test(token)) throw invalid('Nieprawidłowy identyfikator przeglądarki.')
    const profile = profiles.get(revision(token))
    return profile ? publicProfile(profile) : null
  }

  async function save(token, body) {
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const color = body?.color
    if (typeof token !== 'string' || !uuid.test(token)) throw invalid('Brakuje identyfikatora przeglądarki.')
    if (!name || name.length > 32 || /[\x00-\x1f\x7f]/u.test(name)) throw invalid('Podaj nick od 1 do 32 znaków.')
    if (typeof color !== 'string' || !playerColor.test(color)) throw invalid('Wybierz poprawny kolor.')
    const tokenHash = revision(token)
    return queue(file, async () => {
      const previous = profiles.get(tokenHash)
      const entry = { tokenHash, id: previous?.id ?? randomUUID(), name, color: color.toLowerCase() }
      const next = new Map(profiles).set(tokenHash, entry)
      const bytes = JSON.stringify([...next.values()]) + '\n'
      if (Buffer.byteLength(bytes) > limit) throw new HttpError(413, 'Osiągnięto limit profili Atlasu.')
      await atomicWrite(file, bytes, { mode: 0o600 })
      profiles = next
      return publicProfile(entry)
    })
  }

  return { identify, save, list: () => [...profiles.values()].map(publicProfile) }
}
