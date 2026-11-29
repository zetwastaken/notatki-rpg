import { randomUUID } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { diffLines } from 'diff'
import { atomicWrite, HttpError, readLimited, revision } from './files.mjs'

export const historyLimit = 40
const lineLimit = 60
const lineLength = 240
const fileLimit = 6 * 1024 * 1024

function noteDiff(result) {
  if (!result) return { lines: [], truncated: true }
  let oldLine = 1
  let newLine = 1
  let added = 0
  let removed = 0
  let truncated = false
  const lines = []
  for (const part of result) {
    if (part.added || part.removed) {
      if (part.added) added += part.count
      else removed += part.count
      const available = lineLimit - lines.length
      const excerpt = available > 0 ? part.value.split(/\r?\n/u, available) : []
      const first = part.added ? newLine : oldLine
      for (let offset = 0; offset < Math.min(part.count, excerpt.length); offset++) {
        const text = excerpt[offset]
        lines.push({ sign: part.added ? '+' : '−', line: first + offset, text: text.slice(0, lineLength) })
        if (text.length > lineLength) truncated = true
      }
      if (part.count > available) truncated = true
    }
    if (!part.added) oldLine += part.count
    if (!part.removed) newLine += part.count
  }
  return { lines, added, removed, truncated }
}

function traceAuthors(result, previous, id, retained) {
  const runs = []
  const append = (from, to, change) => {
    const last = runs.at(-1)
    if (last?.change === change && last.to + 1 === from) last.to = to
    else runs.push({ from, to, change })
  }
  let oldLine = 1
  let newLine = 1
  let i = 0
  for (const part of result ?? []) {
    if (part.added) append(newLine, newLine + part.count - 1, id)
    else if (!part.removed) {
      const end = oldLine + part.count - 1
      while (i < previous.length && previous[i].from <= end) {
        const run = previous[i]
        if (run.to >= oldLine && retained.has(run.change)) {
          append(Math.max(run.from, oldLine) + newLine - oldLine, Math.min(run.to, end) + newLine - oldLine, run.change)
        }
        if (run.to > end) break
        i++
      }
    }
    if (!part.added) oldLine += part.count
    if (!part.removed) newLine += part.count
  }
  return runs.slice(0, 20_000)
}

export function noteHistory(root) {
  const folder = path.join(root, '.atlas-history')
  const filename = (name) => path.join(folder, revision(name) + '.json')

  async function checkFolder() {
    const stat = await lstat(folder).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (stat && !stat.isDirectory()) throw new HttpError(500, 'Historia notatek jest niedostępna.')
    return Boolean(stat)
  }

  async function read(name) {
    if (!await checkFolder()) return { entries: [] }
    const result = await readLimited(filename(name), fileLimit).catch((error) => {
      if (error.status !== 404) throw error
    })
    if (!result) return { entries: [] }
    const log = JSON.parse(result.bytes)
    if (!Array.isArray(log.entries)) throw new HttpError(500, 'Historia notatki jest uszkodzona.')
    return log
  }

  function visible(log, currentRevision) {
    return log.pending?.revision === currentRevision ? [log.pending.event, ...log.entries].slice(0, historyLimit) : log.entries
  }

  function attribution(log, currentRevision) {
    const saved = log.pending?.revision === currentRevision ? log.pending.authorship : log.authorship
    return saved?.revision === currentRevision && Array.isArray(saved.runs) ? saved : undefined
  }

  async function save(name, log) {
    await atomicWrite(filename(name), JSON.stringify(log) + '\n', { mode: 0o600 })
  }

  async function record(name, before, after, action, actor, commit) {
    if (!actor) return commit()
    await mkdir(folder).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    const log = await read(name)
    const previous = visible(log, before?.revision ?? null)
    const priorAuthorship = attribution(log, before?.revision ?? null)
    const normalize = (text) => (text ?? '').replace(/\r\n?/gu, '\n')
    const result = diffLines(normalize(before?.text), normalize(after?.text), {
      timeout: 100, maxEditLength: 4000, ignoreNewlineAtEof: true,
    })
    const event = {
      id: randomUUID(), at: new Date().toISOString(), action, actor,
      ...noteDiff(result),
    }
    const entries = [event, ...previous].slice(0, historyLimit)
    const authorship = after && {
      revision: after.revision,
      runs: traceAuthors(result, priorAuthorship?.runs ?? [], event.id, new Set(entries.map(({ id }) => id))),
    }
    // A staged entry is visible only when the Markdown change reached disk.
    const baseline = { entries: previous, authorship: priorAuthorship }
    const staged = { ...baseline, pending: { revision: after?.revision ?? null, event, authorship } }
    await save(name, staged)
    try {
      await commit()
    } catch (error) {
      await save(name, baseline).catch(() => {})
      throw error
    }
    await save(name, { entries, authorship }).catch((error) => console.error('Historia oczekuje na ponowny zapis.', error.code))
  }

  return {
    record,
    list: async (name, currentRevision) => visible(await read(name), currentRevision),
    authors: async (name, currentRevision) => {
      const log = await read(name)
      const events = visible(log, currentRevision)
      const created = events.findIndex(({ action }) => action === 'create')
      return {
        revision: currentRevision,
        runs: attribution(log, currentRevision)?.runs ?? [],
        changes: (created < 0 ? events : events.slice(0, created + 1))
          .map(({ id, at, actor, action }) => ({ id, at, actor, action })),
      }
    },
  }
}
