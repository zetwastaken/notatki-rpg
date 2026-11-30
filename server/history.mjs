import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { diffArrays, diffLines } from 'diff'
import { atomicWrite, HttpError, NOTE_LIMIT, readLimited, revision } from './files.mjs'

export const historyLimit = 40
const lineLimit = 60
const lineLength = 240
const fileLimit = 6 * 1024 * 1024
const versionBudget = 2 * 1024 * 1024
const editGap = 2 * 60_000
const normalize = (text) => (text ?? '').replace(/\r\n?/gu, '\n')
const compareLines = (before, after) => diffLines(before, after, {
  timeout: 100, maxEditLength: 4000, ignoreNewlineAtEof: true,
})

function noteDiff(result, maxLength = lineLength) {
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
      const excerpt = Array.isArray(part.value) ? part.value.slice(0, Math.max(0, available))
        : available > 0 ? part.value.split(/\r?\n/u, available).map((text) => ({ text })) : []
      const first = part.added ? newLine : oldLine
      for (let offset = 0; offset < Math.min(part.count, excerpt.length); offset++) {
        const { text, clipped } = excerpt[offset]
        const cut = clipped || text.length > maxLength
        lines.push({ sign: part.added ? '+' : '−', line: first + offset, text: text.slice(0, maxLength),
          ...(cut ? { clipped: true } : {}) })
        if (cut) truncated = true
      }
      if (part.count > available) truncated = true
    }
    if (!part.added) oldLine += part.count
    if (!part.removed) newLine += part.count
  }
  return { lines, added, removed, truncated }
}

function canGroup(newer, older, actorId) {
  if (newer?.action !== 'update' || older?.action !== 'update' || newer.separate || actorId(newer.actor.id) !== actorId(older.actor.id)) return false
  const gap = Date.parse(newer.startedAt ?? newer.at) - Date.parse(older.at)
  return gap >= 0 && gap <= editGap && (!newer.beforeRevision || !older.revision || newer.beforeRevision === older.revision)
}

function rewind(rows, event) {
  if (!rows) return
  const added = new Map()
  const removed = new Map()
  for (const { sign, line, text, clipped } of event.lines) {
    (sign === '+' ? added : removed).set(line, { text, clipped: clipped ?? (event.truncated && text.length === lineLength) })
  }
  if (added.size !== (event.added ?? 0) || removed.size !== (event.removed ?? 0)) return
  for (const [line, expected] of added) {
    const actual = rows[line - 1]
    if (!actual || (actual.text !== expected.text
      && !(actual.clipped && expected.text.startsWith(actual.text))
      && !(expected.clipped && actual.text.startsWith(expected.text)))) return
  }
  const unchanged = rows.filter((_line, index) => !added.has(index + 1))
  const old = []
  let next = 0
  for (let line = 1; line <= unchanged.length + removed.size; line++) {
    old.push(removed.has(line) ? removed.get(line) : unchanged[next++])
  }
  if (next === unchanged.length && old.every(Boolean)) return old
}

const toRows = (text) => text ? text.replace(/\n$/u, '').split('\n').map((line) => ({ text: line })) : []
const compareRows = (before, after) => diffArrays(before, after, {
  timeout: 100, maxEditLength: 4000,
  // Equal prefixes do not establish that two clipped lines had the same ending.
  comparator: (a, b) => a === b || (!a.clipped && !b.clipped && a.text === b.text),
})
const unpack = (base) => JSON.parse(inflateRawSync(Buffer.from(base, 'base64'), { maxOutputLength: fileLimit }))
const publicChange = ({ beforeRevision: _before, revision: _after, separate: _separate, ...event }) => event

function versionFromRows(rows, hash) {
  if (!rows || rows.some(({ clipped }) => clipped)) return
  // Legacy diffs normalized line endings and could omit a final newline.
  const text = rows.map(({ text }) => text).join('\n')
  for (const ending of ['\n', '\r\n', '\r']) {
    const content = ending === '\n' ? text : text.replaceAll('\n', ending)
    for (const candidate of [content, content + ending]) {
      if (Buffer.byteLength(candidate) <= NOTE_LIMIT && revision(candidate) === hash) return candidate
    }
  }
}

function readVersion(stored, hash) {
  const compressed = Object.hasOwn(stored, hash) && stored[hash]
  if (typeof compressed !== 'string') return
  try {
    const bytes = inflateRawSync(Buffer.from(compressed, 'base64'), { maxOutputLength: NOTE_LIMIT })
    if (revision(bytes) === hash) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch { /* A corrupt version must not be restored. */ }
}

function retainedVersions(entries, stored) {
  const versions = {}
  for (const event of entries) {
    for (const hash of [event.beforeRevision, event.revision]) {
      if (hash && Object.hasOwn(stored, hash)) versions[hash] = stored[hash]
    }
  }
  return versions
}

function groupedHistory(entries, note, authored, session, actorId, stored, selection) {
  let rows = authored || entries[0]?.revision === note.revision ? toRows(normalize(note.text)) : undefined
  let revision = note.revision
  const known = new Map([[note.revision, note.text]])
  function textFor(hash) {
    if (!hash) return
    if (!known.has(hash)) known.set(hash, readVersion(stored, hash))
    return known.get(hash)
  }
  function available(hash, lines) {
    if (!hash) return
    if (textFor(hash) !== undefined) return hash
    const recovered = versionFromRows(lines, hash)
    if (recovered !== undefined) {
      known.set(hash, recovered)
      return hash
    }
  }
  const result = []
  for (let i = 0; i < entries.length;) {
    const group = [entries[i++]]
    while (canGroup(group.at(-1), entries[i], actorId)) group.push(entries[i++])
    const newest = group[0]
    const oldest = group.at(-1)
    const after = available(newest.revision, newest.revision === revision ? rows : undefined)
    if (after) {
      rows = toRows(normalize(textFor(after)))
      revision = after
    }
    const final = rows
    for (const event of group) {
      const exactBefore = textFor(event.beforeRevision)
      if (exactBefore !== undefined) rows = toRows(normalize(exactBefore))
      else if (session?.id === event.id && session.revision === (event.revision ?? revision)) rows = toRows(unpack(session.base).text)
      else rows = ['update', 'restore'].includes(event.action) && (!revision || !event.revision || revision === event.revision)
        ? rewind(rows, event) : undefined
      revision = event.beforeRevision
    }
    const before = available(oldest.beforeRevision, rows)
    const versions = before || after ? { before, after } : undefined
    if (selection) {
      if (oldest.id !== selection.changeId) continue
      const hash = versions?.[selection.side]
      return hash === selection.targetRevision ? textFor(hash) : undefined
    }
    const comparison = final && rows && compareRows(rows, final)
    if (group.length === 1) {
      const event = publicChange(group[0])
      result.push({ ...event, ...(comparison ? noteDiff(comparison, 640) : {}), ...(versions && { versions }) })
      continue
    }
    const { actor, at, action } = newest
    result.push({
      id: oldest.id, at, actor, action, startedAt: oldest.startedAt ?? oldest.at,
      saves: group.reduce((count, event) => count + (event.saves ?? 1), 0),
      changeIds: group.map(({ id }) => id),
      ...(comparison ? noteDiff(comparison, 640) : { lines: [], truncated: false, parts: group.map(publicChange) }),
      ...(versions && { versions }),
    })
  }
  return selection ? undefined : result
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

export function noteHistory(root, actorId = (id) => id) {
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
    return log.pending?.revision === currentRevision
      ? [log.pending.event, ...log.entries.slice(log.pending.replaceHead ? 1 : 0)].slice(0, historyLimit) : log.entries
  }

  function attribution(log, currentRevision) {
    const saved = log.pending?.revision === currentRevision ? log.pending.authorship : log.authorship
    return saved?.revision === currentRevision && Array.isArray(saved.runs) ? saved : undefined
  }

  function openSession(log, currentRevision) {
    return log.pending && log.pending.revision === currentRevision ? log.pending.session : log.session
  }

  async function save(name, log) {
    const { versions = {}, ...metadata } = log
    let remaining = Math.min(versionBudget, fileLimit - Buffer.byteLength(JSON.stringify(metadata)) - 20)
    const retained = {}
    for (const [hash, compressed] of Object.entries(versions)) {
      if (typeof compressed !== 'string') continue
      const size = hash.length + compressed.length + 6
      if (size > remaining) continue
      retained[hash] = compressed
      remaining -= size
    }
    const bytes = Buffer.from(JSON.stringify({ ...metadata, versions: retained }) + '\n')
    if (bytes.length > fileLimit) throw new HttpError(507, 'Historia notatki osiągnęła limit rozmiaru.')
    await atomicWrite(filename(name), bytes, { mode: 0o600 })
  }

  async function record(name, before, after, action, actor, commit) {
    if (!actor) return commit()
    await mkdir(folder).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    const log = await read(name)
    const previous = visible(log, before?.revision ?? null)
    const priorAuthorship = attribution(log, before?.revision ?? null)
    const priorSession = openSession(log, before?.revision)
    const oldText = normalize(before?.text)
    const newText = normalize(after?.text)
    const result = compareLines(oldText, newText)
    const event = {
      id: randomUUID(), at: new Date().toISOString(), action, actor,
      beforeRevision: before?.revision, revision: after?.revision,
      separate: before && previous.length && !priorAuthorship ? true : undefined,
      ...noteDiff(result),
    }
    const head = previous[0]
    const replaceHead = priorSession?.id === head?.id && priorSession?.revision === before?.revision && canGroup(event, head, actorId)
    let tracedDiff = result
    let tracedRuns = priorAuthorship?.runs ?? []
    let session
    if (action === 'update') {
      const base = replaceHead ? priorSession.base : deflateRawSync(JSON.stringify({ text: oldText, runs: tracedRuns })).toString('base64')
      if (replaceHead) {
        const original = unpack(base)
        const net = compareLines(original.text, newText)
        if (net) {
          tracedDiff = net
          tracedRuns = original.runs
        }
        Object.assign(event, noteDiff(net), {
          id: head.id, startedAt: head.startedAt ?? head.at, saves: (head.saves ?? 1) + 1,
          beforeRevision: head.beforeRevision, separate: head.separate,
        })
      }
      session = { id: event.id, revision: after.revision, base }
    }
    const entries = [event, ...previous.slice(replaceHead ? 1 : 0)].slice(0, historyLimit)
    const authorship = after && {
      revision: after.revision,
      runs: traceAuthors(tracedDiff, tracedRuns, event.id, new Set(entries.map(({ id }) => id))),
    }
    // A staged entry is visible only when the Markdown change reached disk.
    const stored = log.versions ?? {}
    const versions = { ...stored }
    for (const note of [before, after]) {
      if (note && !Object.hasOwn(versions, note.revision)) {
        versions[note.revision] = deflateRawSync(note.text).toString('base64')
      }
    }
    const baseline = { entries: previous, authorship: priorAuthorship, session: priorSession, versions: retainedVersions(previous, stored) }
    const staged = { ...baseline, versions: retainedVersions([event, ...previous], versions),
      pending: { revision: after?.revision ?? null, event, authorship, session, replaceHead } }
    await save(name, staged)
    try {
      await commit()
    } catch (error) {
      await save(name, baseline).catch(() => {})
      throw error
    }
    await save(name, { entries, authorship, session, versions: retainedVersions(entries, versions) })
      .catch((error) => console.error('Historia oczekuje na ponowny zapis.', error.code))
  }

  async function timeline(name, note, selection) {
    const log = await read(name)
    return groupedHistory(visible(log, note.revision), note, attribution(log, note.revision),
      openSession(log, note.revision), actorId, log.versions ?? {}, selection)
  }

  async function relocate(from, to) {
    if (!await checkFolder()) return
    const source = filename(from)
    const stat = await lstat(source).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!stat) return
    if (!stat.isFile()) throw new HttpError(500, 'Historia notatki jest niedostępna.')
    await rename(source, filename(to))
  }

  return {
    record, relocate,
    list: (name, note) => timeline(name, note),
    version: (name, note, selection) => timeline(name, note, selection),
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
