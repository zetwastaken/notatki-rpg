import { lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { defaultImageFolder, saveNoteImage, uploadedImageName } from './note-images.mjs'
import { noteHistory } from './history.mjs'
import { formatSearchHits } from './note-search-preview.mjs'
import { foldSearch, searchExcerpt, searchRanges, sourceLines } from '../shared/note-search.mjs'
import {
  atomicWrite, HttpError, inDirectory, invalid, locate, missing, NOTE_LIMIT,
  openFile, readLimited, relativePath, revision, serialQueue,
} from './files.mjs'

const assetTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.avif', 'image/avif'], ['.pdf', 'application/pdf'],
])
const extension = (name) => path.posix.extname(name).toLowerCase()
const normalizedCase = (name) => name.normalize('NFC').toLowerCase()
const validRevision = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
const changeIdFormat = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u

function entryName(value, kind) {
  const noun = kind === 'note' ? 'notatki' : 'folderu'
  if (typeof value !== 'string') throw invalid(`Podaj nazwę ${noun}.`)
  const trimmed = value.trim()
  const name = (kind === 'note' ? trimmed.replace(/\.md$/iu, '').trim() : trimmed).normalize('NFC')
  const filename = kind === 'note' ? `${name}.md` : name
  if (!name || name.length > 120 || Buffer.byteLength(filename) > 255
    || /[<>:"/\\|?*\x00-\x1f\x7f]/u.test(name) || name.startsWith('.') || name.endsWith('.')) {
    throw invalid(`Nazwa ${noun} zawiera niedozwolone znaki lub jest za długa.`)
  }
  return filename
}

const collision = () => new HttpError(409, 'W tym folderze istnieje już plik lub folder o tej nazwie.')
async function checkName(parent, filename) {
  if ((await readdir(parent)).some((entry) => normalizedCase(entry) === normalizedCase(filename))) throw collision()
}

function noteText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new HttpError(422, 'Notatka nie jest zapisana jako UTF-8.')
  }
}

const conflict = (current) => new HttpError(409, 'Ktoś zapisał nowszą wersję notatki.', { current })

export function notesStore(root, config = {}, actorId) {
  const vaultPrefix = config.vaultPrefix === undefined ? undefined : relativePath(config.vaultPrefix)
  const assetDirs = (config.assetDirectories ?? []).map((name) => relativePath(name))
  const templates = (config.templates ?? []).map(({ id, title, source }) => {
    source = relativePath(source)
    if (!id || typeof id !== 'string' || typeof title !== 'string'
      || !source.includes('/') || extension(source) !== '.md') {
      throw new Error('Szablony muszą wskazywać pliki Markdown w osobnym podkatalogu.')
    }
    return { id, title, source }
  })
  if (new Set(templates.map(({ id }) => id)).size !== templates.length) throw new Error('Powtórzone ID szablonu.')
  const templateDirs = templates.map(({ source }) => path.posix.dirname(source))
  if (assetDirs.some((dir) => templateDirs.some((folder) => inDirectory(dir, folder) || inDirectory(folder, dir)))) {
    throw new Error('Katalogi szablonów i załączników muszą być rozłączne.')
  }
  const reserved = (name) => [...assetDirs, ...templateDirs].some((folder) => inDirectory(normalizedCase(name), normalizedCase(folder)))
  const uploadDir = assetDirs[0] ?? defaultImageFolder
  const implicitUpload = (name) => !assetDirs.length && path.posix.dirname(name) === uploadDir
    && uploadedImageName.test(path.posix.basename(name)) && !reserved(name)
  const write = serialQueue()
  const history = noteHistory(root, actorId)

  function noteName(value) {
    const name = relativePath(value)
    if (reserved(name) || extension(name) !== '.md') throw missing()
    return name
  }

  function publicFolder(value) {
    const directory = relativePath(value, { root: true })
    if (reserved(directory)) throw missing()
    return directory
  }

  async function readNote(file, name) {
    const { bytes, mode } = await readLimited(file, NOTE_LIMIT)
    return { mode, note: { path: name, text: noteText(bytes), revision: revision(bytes) } }
  }

  async function list({ includeAssets = true } = {}) {
    const notes = []
    const directories = []
    const assets = []
    async function walk(folder, relative = '', assetMode = false) {
      let entries
      try {
        entries = await readdir(folder, { withFileTypes: true })
      } catch (error) {
        if (error.code === 'ENOENT') return
        throw error
      }
      const counts = new Map()
      for (const entry of entries) {
        const name = entry.name.normalize('NFC')
        counts.set(name, (counts.get(name) ?? 0) + 1)
      }
      for (const entry of entries) {
        const name = entry.name.normalize('NFC')
        if (counts.get(name) !== 1) continue
        let candidate
        try {
          candidate = relativePath(relative ? `${relative}/${name}` : name)
        } catch {
          continue
        }
        if (!assetMode && reserved(candidate)) continue
        if (entry.isDirectory()) {
          if (!assetMode) directories.push(candidate)
          await walk(path.join(folder, entry.name), candidate, assetMode)
        } else if (entry.isFile()) {
          if ((assetMode && assetTypes.has(extension(name))) || (includeAssets && implicitUpload(candidate))) assets.push(candidate)
          if (!assetMode && extension(name) === '.md') notes.push(candidate)
        }
      }
    }
    await walk(root)
    for (const dir of includeAssets ? assetDirs : []) {
      const directory = await locate(root, dir, 'directory').catch((error) => {
        if (error.status !== 404) throw error
      })
      if (directory) await walk(directory, dir, true)
    }
    return {
      notes: notes.sort(), directories: directories.sort(), assets: [...new Set(assets)].sort(),
      templates: templates.map(({ id, title }) => ({ id, title })),
      ...(vaultPrefix ? { vaultPrefix } : {}),
    }
  }

  async function create(body, actor) {
    const { folder = '', name, templateId } = body ?? {}
    const directory = publicFolder(folder)
    const filename = entryName(name, 'note')
    const relative = noteName(directory ? `${directory}/${filename}` : filename)
    return write(`folder:${normalizedCase(directory)}`, async () => {
      const parent = await locate(root, directory, 'directory')
      const beforeCreate = () => checkName(parent, filename)
      await beforeCreate()
      let bytes = Buffer.alloc(0)
      if (templateId !== undefined) {
        const template = templates.find(({ id }) => templateId === id)
        if (!template) throw invalid('Nieznany szablon.')
        const result = await readLimited(await locate(root, template.source), NOTE_LIMIT)
        bytes = result.bytes
        noteText(bytes)
      }
      const note = { path: relative, text: noteText(bytes), revision: revision(bytes) }
      return write(`note:${normalizedCase(relative)}`, async () => {
        await beforeCreate()
        try {
          await history.record(relative, null, note, 'create', actor, () =>
            atomicWrite(path.join(parent, filename), bytes, { create: true, beforeCommit: beforeCreate }))
        } catch (error) {
          if (error.code === 'EEXIST') throw collision()
          throw error
        }
        return note
      })
    })
  }

  async function createFolder(body) {
    const { folder = '', name } = body ?? {}
    const directory = publicFolder(folder)
    const basename = entryName(name, 'folder')
    const relative = publicFolder(directory ? `${directory}/${basename}` : basename)
    return write(`folder:${normalizedCase(directory)}`, async () => {
      const parent = await locate(root, directory, 'directory')
      await checkName(parent, basename)
      try {
        await mkdir(path.join(parent, basename))
      } catch (error) {
        if (error.code === 'EEXIST') throw collision()
        if (error.code === 'ENOENT') throw missing()
        throw error
      }
      return { path: relative }
    })
  }

  async function loadNote(name) {
    return (await readNote(await locate(root, name), name)).note
  }

  async function get(value) {
    const name = noteName(value)
    return write(`note:${normalizedCase(name)}`, () => loadNote(name))
  }

  async function search(value, signal) {
    if (typeof value !== 'string' || value.length > 160) throw invalid('Wpisz do 160 znaków.')
    const needle = foldSearch(value.trim())
    if (!needle) return { notes: [], total: 0 }
    const index = await list({ includeAssets: false })
    const { notes } = index
    const found = []
    for (let offset = 0; offset < notes.length; offset += 8) {
      signal?.throwIfAborted()
      const batch = await Promise.all(notes.slice(offset, offset + 8).map(async (name) => {
        const title = path.posix.basename(name).replace(/\.md$/iu, '')
        const titleMatch = searchRanges(title, needle).next().value
        const file = await get(name).catch((error) => {
          if (![404, 409, 413, 422].includes(error.status)) throw error
        })
        const hits = []
        let count = 0
        if (file) {
          for (const [line, text] of sourceLines(file.text).entries()) {
            for (const range of searchRanges(text, needle)) {
              if (hits.length < 30) hits.push({ line, column: range.from, ...searchExcerpt(text, range) })
              count++
            }
          }
          formatSearchHits(file, index, needle, hits)
        }
        if (titleMatch || count) return {
          path: name, titleMatch, hits, count,
          rank: foldSearch(title) === needle ? 0 : titleMatch ? 1 : 2,
        }
      }))
      found.push(...batch.filter(Boolean))
    }
    found.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path, 'pl', { numeric: true }))
    return { notes: found.slice(0, 80).map(({ rank, ...match }) => match), total: found.length }
  }

  async function update(value, body, actor) {
    const name = noteName(value)
    const { text, baseRevision } = body ?? {}
    if (typeof text !== 'string' || !validRevision(baseRevision)) {
      throw invalid('Zapis wymaga treści i wersji notatki.')
    }
    const bytes = Buffer.from(text)
    if (bytes.length > NOTE_LIMIT) throw new HttpError(413, 'Notatka jest za duża.')
    if (noteText(bytes) !== text) throw invalid('Tekst zawiera nieprawidłowe znaki Unicode.')
    return write(`note:${normalizedCase(name)}`, async () => {
      const file = await locate(root, name)
      const { note, mode } = await readNote(file, name)
      const nextRevision = revision(bytes)
      // A lost response can be retried safely if the intended content is already on disk.
      if (note.revision === nextRevision) return note
      if (note.revision !== baseRevision) throw conflict(note)
      return saveVersion(file, mode, note, { path: name, revision: nextRevision, text }, 'update', actor)
    })
  }

  async function saveVersion(file, mode, before, after, action, actor) {
    await history.record(before.path, before, after, action, actor, () => atomicWrite(file, after.text, { mode, beforeCommit: async () => {
      const current = await loadNote(before.path)
      if (current.revision !== before.revision) throw conflict(current)
    } }))
    return after
  }

  async function restore(value, body, actor) {
    const name = noteName(value)
    const { changeId, side, baseRevision, targetRevision } = body ?? {}
    if (typeof changeId !== 'string' || !changeIdFormat.test(changeId)
      || !['before', 'after'].includes(side) || !validRevision(baseRevision) || !validRevision(targetRevision)) {
      throw invalid('Wybierz wersję notatki z historii.')
    }
    if (!actor) throw new HttpError(403, 'Wybierz profil, aby przywrócić wersję.')
    return write(`note:${normalizedCase(name)}`, async () => {
      const file = await locate(root, name)
      const { note, mode } = await readNote(file, name)
      if (note.revision === targetRevision) return note
      if (note.revision !== baseRevision) throw conflict(note)
      const text = await history.version(name, note, { changeId, side, targetRevision })
      if (text === undefined) throw new HttpError(422, 'Pełna wersja jest już niedostępna. Sprawdź historię notatki.')
      return saveVersion(file, mode, note, { path: name, revision: targetRevision, text }, 'restore', actor)
    })
  }

  async function remove(value, body, actor) {
    const name = noteName(value)
    const { baseRevision } = body ?? {}
    if (!validRevision(baseRevision)) throw invalid('Usunięcie wymaga wersji notatki.')
    return write(`note:${normalizedCase(name)}`, async () => {
      const file = await locate(root, name)
      const { note } = await readNote(file, name)
      if (note.revision !== baseRevision) throw conflict(note)

      const trash = path.join(root, '.atlas-trash')
      await mkdir(trash).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
      if (!(await lstat(trash)).isDirectory()) throw new HttpError(500, 'Kosz graczy jest niedostępny.')
      const stamp = new Date().toISOString().replaceAll(':', '-')
      const entry = await mkdtemp(path.join(trash, `${stamp}-`))
      try {
        const target = path.join(entry, name)
        await mkdir(path.dirname(target), { recursive: true })
        await history.record(name, note, null, 'delete', actor, async () => {
          const current = await loadNote(name)
          if (current.revision !== baseRevision) throw conflict(current)
          await rename(file, target)
        })
      } catch (error) {
        await rm(entry, { recursive: true, force: true }).catch(() => {})
        if (error.code === 'ENOENT') throw missing()
        throw error
      }
    })
  }

  async function activity(value) {
    const name = noteName(value)
    return write(`note:${normalizedCase(name)}`, async () => {
      const note = await loadNote(name)
      return history.list(name, note)
    })
  }

  async function authors(value) {
    const name = noteName(value)
    return write(`note:${normalizedCase(name)}`, async () => {
      const note = await loadNote(name)
      return history.authors(name, note.revision)
    })
  }

  async function asset(value) {
    const name = relativePath(value)
    const type = assetTypes.get(extension(name))
    if (!type || (!assetDirs.some((folder) => inDirectory(name, folder)) && !implicitUpload(name))) throw missing()
    return { handle: await openFile(await locate(root, name)), type }
  }

  async function uploadImage(bytes) {
    if (!assetDirs.length && reserved(uploadDir)) throw invalid('Skonfiguruj katalog załączników do zapisywania zdjęć.')
    return saveNoteImage(root, uploadDir, bytes)
  }

  return { list, search, create, createFolder, get, update, restore, remove, activity, authors, asset, uploadImage }
}
