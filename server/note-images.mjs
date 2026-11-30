import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { noteImageLimit, noteImageTooLarge } from '../shared/note-images.mjs'
import { atomicWrite, HttpError, inDirectory, invalid, locate, readLimited, relativePath, revision } from './files.mjs'

export const defaultImageFolder = 'Załączniki RPG'
export const uploadedImageName = /^[a-f0-9]{64}\.(?:png|jpg|webp|gif|avif)$/u

function imageExtension(bytes) {
  const ascii = (start, end) => bytes.toString('ascii', start, end)
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    && ascii(12, 16) === 'IHDR') return 'png'
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes.length >= 16 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
    && ['VP8 ', 'VP8L', 'VP8X'].includes(ascii(12, 16))) return 'webp'
  if (bytes.length >= 13 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'gif'
  if (bytes.length >= 16 && ascii(4, 8) === 'ftyp') {
    const end = bytes.readUInt32BE(0)
    if (end >= 16 && end <= bytes.length) {
      if (['avif', 'avis'].includes(ascii(8, 12))) return 'avif'
      for (let i = 16; i + 4 <= end; i += 4) {
        if (['avif', 'avis'].includes(ascii(i, i + 4))) return 'avif'
      }
    }
  }
}

async function ensureFolder(root, directory) {
  let current = root
  let relative = ''
  for (const part of directory.split('/')) {
    relative = relative ? relative + '/' + part : part
    let next = await locate(root, relative, 'directory').catch((error) => {
      if (error.status !== 404) throw error
    })
    if (!next) {
      await mkdir(path.join(current, part)).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
      next = await locate(root, relative, 'directory')
    }
    current = next
  }
  return current
}

async function saveNoteImage(root, directory, bytes) {
  if (Buffer.isBuffer(bytes) && bytes.length > noteImageLimit) throw new HttpError(413, noteImageTooLarge)
  const type = Buffer.isBuffer(bytes) && imageExtension(bytes)
  if (!type) throw new HttpError(415, 'Wybierz zdjęcie PNG, JPEG, WebP, GIF lub AVIF.')
  const hash = revision(bytes)
  const name = hash + '.' + type
  const folder = await ensureFolder(root, directory)
  const relative = directory + '/' + name
  try {
    await atomicWrite(path.join(folder, name), bytes, { create: true })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const existing = await readLimited(await locate(root, relative), noteImageLimit)
    if (revision(existing.bytes) !== hash) throw new HttpError(409, 'Plik zdjęcia został zmieniony poza aplikacją.')
  }
  return { path: relative }
}

export function noteImageUploader(root, config = {}) {
  const configured = config.assetDirectories?.[0]
  const directory = configured === undefined ? defaultImageFolder : relativePath(configured)
  const reserved = configured === undefined && config.templates?.some(({ source }) =>
    inDirectory(defaultImageFolder.toLowerCase(), path.posix.dirname(relativePath(source)).toLowerCase()))
  return async (bytes) => {
    if (reserved) throw invalid('Skonfiguruj katalog załączników do zapisywania zdjęć.')
    return saveNoteImage(root, directory, bytes)
  }
}
