import { constants } from 'node:fs'
import { open, lstat, realpath, readdir, unlink, rename, link } from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export class HttpError extends Error {
  constructor(status, message, data) {
    super(message)
    this.status = status
    this.data = data
  }
}

export const missing = () => new HttpError(404, 'Nie znaleziono pliku lub obiektu.')
export const invalid = (message = 'Nieprawidłowe dane.') => new HttpError(400, message)
export const revision = (value) => createHash('sha256').update(value).digest('hex')
export const NOTE_LIMIT = 512 * 1024

export function relativePath(value, { root = false } = {}) {
  if (root && value === '') return ''
  if (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f\\:]/u.test(value)) {
    throw invalid('Nieprawidłowa ścieżka.')
  }
  const parts = value.normalize('NFC').split('/')
  if (parts.some((part) => !part || part.startsWith('.') || part.toLowerCase() === '_map-overlays')) {
    throw invalid('Nieprawidłowa ścieżka.')
  }
  return parts.join('/')
}

export const inDirectory = (name, folder) => name === folder || name.startsWith(folder + '/')

export async function checkedRoot(value, name) {
  if (!value) throw new Error(`Ustaw ${name}.`)
  const canonical = await realpath(value)
  if (!(await lstat(canonical)).isDirectory()) throw new Error(`${name} musi wskazywać katalog.`)
  return canonical
}

export async function locate(root, name, type = 'file') {
  if (!name && type === 'directory') return root
  const parts = name.split('/')
  let current = root
  for (const [index, part] of parts.entries()) {
    // Read the actual spelling from the filesystem, including decomposed Unicode on macOS.
    let matches
    try {
      matches = (await readdir(current)).filter((entry) => entry.normalize('NFC') === part)
      if (matches.length !== 1) throw missing()
      current = path.join(current, matches[0])
      const entry = await lstat(current)
      const expected = index === parts.length - 1 ? type : 'directory'
      if (expected === 'directory' ? !entry.isDirectory() : !entry.isFile()) throw missing()
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw missing()
      throw error
    }
  }
  const canonical = await realpath(current)
  const relative = path.relative(root, canonical)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw missing()
  return current
}

export async function openFile(file) {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!(await handle.stat()).isFile()) throw missing()
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw missing()
    throw error
  }
}

export async function readLimited(file, limit) {
  const handle = await openFile(file)
  try {
    const stat = await handle.stat()
    if (stat.size > limit) throw new HttpError(413, 'Plik jest za duży.')
    const buffer = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read({ buffer, length: buffer.length, position: 0 })
    if (bytesRead > stat.size) throw new HttpError(409, 'Plik zmienił się w trakcie odczytu. Spróbuj ponownie.')
    return { bytes: buffer.subarray(0, bytesRead), mode: stat.mode & 0o777 }
  } finally {
    await handle.close()
  }
}

export async function atomicWrite(file, data, { create = false, mode = 0o644, beforeCommit } = {}) {
  const temporary = path.join(path.dirname(file), `.atlas-${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, 'wx', mode)
    try {
      if (!create) await handle.chmod(mode)
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (beforeCommit) await beforeCommit()
    if (create) await link(temporary, file)
    else await rename(temporary, file)
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== 'ENOENT') console.error('Nie udało się usunąć pliku tymczasowego.', error.code)
    })
  }
}

export function serialQueue() {
  const pending = new Map()
  return async (key, operation) => {
    const current = (pending.get(key) ?? Promise.resolve()).then(operation)
    const completion = current.catch(() => {})
    pending.set(key, completion)
    try {
      return await current
    } finally {
      if (pending.get(key) === completion) pending.delete(key)
    }
  }
}
