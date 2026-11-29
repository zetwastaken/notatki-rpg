import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { atomicWrite, HttpError, invalid, readLimited, revision, serialQueue } from './files.mjs'
import { deviceId } from '../shared/device.mjs'

const limit = 1024 * 1024
export const playerColor = /^#[a-f0-9]{6}$/iu
const publicProfile = ({ id, name, color }) => ({ id, name, color })
const tokenHashPattern = /^[a-f0-9]{64}$/u
const validColor = (color) => typeof color === 'string' && playerColor.test(color)
const validName = (name) => typeof name === 'string' && name.trim().length > 0 && name.length <= 32 && !/[\x00-\x1f\x7f]/u.test(name)
const validPlayer = (player) => player && deviceId.test(player.id) && validName(player.name) && validColor(player.color)
const invalidRegistry = () => new Error('Nieprawidłowy plik profili Atlasu.')

export async function profilesStore(root, choices) {
  const file = path.join(root, '.atlas-players.json')
  const queue = serialQueue()
  const saved = await readLimited(file, limit).catch((error) => {
    if (error.status !== 404) throw error
    return undefined
  })
  const entries = saved ? JSON.parse(saved.bytes) : []
  async function persist(data) {
    const bytes = JSON.stringify(data) + '\n'
    if (Buffer.byteLength(bytes) > limit) throw new HttpError(413, 'Osiągnięto limit profili Atlasu.')
    await atomicWrite(file, bytes, { mode: 0o600 })
  }
  if (entries?.version === 2) return rosterStore(entries, persist)
  if (!Array.isArray(entries) || entries.some((entry) => !validPlayer(entry) || !tokenHashPattern.test(entry.tokenHash))) throw invalidRegistry()
  if (choices !== undefined) {
    const roster = createRoster(entries, choices)
    await persist(roster)
    return rosterStore(roster, persist)
  }
  let profiles = new Map(entries.map((entry) => [entry.tokenHash, entry]))

  function identify(token) {
    if (!token) return null
    if (typeof token !== 'string' || !deviceId.test(token)) throw invalid('Nieprawidłowy identyfikator przeglądarki.')
    const profile = profiles.get(revision(token))
    return profile ? publicProfile(profile) : null
  }

  async function save(token, body) {
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const color = body?.color
    if (typeof token !== 'string' || !deviceId.test(token)) throw invalid('Brakuje identyfikatora przeglądarki.')
    if (!validName(name)) throw invalid('Podaj nick od 1 do 32 znaków.')
    if (!validColor(color)) throw invalid('Wybierz poprawny kolor.')
    const tokenHash = revision(token)
    return queue(file, async () => {
      const previous = profiles.get(tokenHash)
      const entry = { tokenHash, id: previous?.id ?? randomUUID(), name, color: color.toLowerCase() }
      const next = new Map(profiles).set(tokenHash, entry)
      await persist([...next.values()])
      profiles = next
      return publicProfile(entry)
    })
  }

  return { identify, save, list: () => [...profiles.values()].map(publicProfile) }
}

function createRoster(entries, choices) {
  if (!Array.isArray(choices) || !choices.length || choices.some((choice) => !choice || !validName(choice.name)
    || !validColor(choice.color) || (choice.previousNames !== undefined
      && (!Array.isArray(choice.previousNames) || !choice.previousNames.every(validName))))) {
    throw new Error('Nieprawidłowa lista graczy Atlasu.')
  }
  const players = entries.map(publicProfile)
  const devices = new Map(entries.map(({ tokenHash, id }) => [tokenHash, id]))
  const aliases = new Map()
  const usedNames = new Set()
  const normalized = (name) => name.trim().normalize('NFC').toLowerCase()
  const roster = choices.map(({ name, color, previousNames = [] }) => {
    const names = new Set([name, ...previousNames].map(normalized))
    if ([...names].some((label) => usedNames.has(label))) throw new Error('Powtórzona nazwa na liście graczy Atlasu.')
    names.forEach((label) => usedNames.add(label))
    const matches = entries.filter((entry) => names.has(normalized(entry.name)))
    const primary = matches[0] ?? { id: randomUUID(), name, color: color.toLowerCase() }
    if (!matches.length) players.push(primary)
    for (const duplicate of matches.slice(1)) {
      aliases.set(duplicate.id, primary.id)
      devices.set(duplicate.tokenHash, primary.id)
    }
    return [name, primary.id]
  })
  return { version: 2, players, devices: [...devices], roster, aliases: [...aliases] }
}

function rosterStore(data, persist) {
  if (!Array.isArray(data.players) || !data.players.every(validPlayer) || !Array.isArray(data.roster) || !data.roster.length
    || !Array.isArray(data.aliases) || !Array.isArray(data.devices)) throw invalidRegistry()
  let players = new Map(data.players.map((player) => [player.id, player]))
  const validPair = (pair, first) => Array.isArray(pair) && pair.length === 2 && first(pair[0]) && players.has(pair[1])
  if (players.size !== data.players.length || !data.roster.every((pair) => validPair(pair, validName))
    || !data.devices.every((pair) => validPair(pair, (hash) => tokenHashPattern.test(hash)))
    || !data.aliases.every((pair) => validPair(pair, (id) => players.has(id)))) throw invalidRegistry()
  const allowed = new Set(data.roster.map(([, id]) => id))
  const aliases = new Map(data.aliases)
  let devices = new Map(data.devices)
  const write = serialQueue()

  function identify(token) {
    if (!token) return null
    if (typeof token !== 'string' || !deviceId.test(token)) throw invalid('Nieprawidłowy identyfikator przeglądarki.')
    const id = devices.get(revision(token))
    return allowed.has(id) ? publicProfile(players.get(id)) : null
  }

  async function save(token, body) {
    if (typeof token !== 'string' || !deviceId.test(token)) throw invalid('Brakuje identyfikatora przeglądarki.')
    const tokenHash = revision(token)
    const profileId = body?.profileId
    return write('profiles', async () => {
      const current = devices.get(tokenHash)
      if (profileId !== undefined) {
        if (!allowed.has(profileId)) throw invalid('Wybierz profil z listy.')
        if (allowed.has(current) && current !== profileId) throw new HttpError(409, 'Ta przeglądarka ma już przypisany profil.')
        if (current !== profileId) {
          const next = new Map(devices).set(tokenHash, profileId)
          await persist({ ...data, players: [...players.values()], devices: [...next] })
          devices = next
        }
        return publicProfile(players.get(profileId))
      }
      if (!allowed.has(current)) throw invalid('Najpierw wybierz profil z listy.')
      if (!validColor(body?.color)) throw invalid('Wybierz poprawny kolor.')
      const changed = { ...players.get(current), color: body.color.toLowerCase() }
      if (players.get(current).color !== changed.color) {
        const next = new Map(players).set(current, changed)
        await persist({ ...data, players: [...next.values()], devices: [...devices] })
        players = next
      }
      return publicProfile(changed)
    })
  }

  return {
    identify, save,
    choices: () => data.roster.map(([name, id]) => ({ ...publicProfile(players.get(id)), name })),
    list: () => [...allowed].map((id) => {
      const previous = [...aliases].filter(([, primary]) => primary === id).map(([alias]) => alias)
      return { ...publicProfile(players.get(id)), ...(previous.length ? { aliases: previous } : {}) }
    }),
  }
}
