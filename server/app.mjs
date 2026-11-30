import express from 'express'
import { readFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { checkedRoot, HttpError, missing, revision, serialQueue } from './files.mjs'
import { notesStore } from './notes.mjs'
import { noteImageUploader } from './note-images.mjs'
import { mapsStore } from './maps.mjs'
import { profilesStore } from './profiles.mjs'
import { knowledgeExport } from './pdf-export.mjs'
import { liveMap } from './live-map.mjs'
import { noteImageLimit } from '../shared/note-images.mjs'

function unchanged(req, res, key) {
  const tag = `"${key}"`
  res.set({ ETag: tag, 'Cache-Control': 'private, no-cache' })
  const candidates = req.get('if-none-match')?.split(',').map((value) => value.trim().replace(/^W\//u, ''))
  if (!candidates?.some((value) => value === '*' || value === tag)) return false
  res.status(304).end()
  return true
}

function json(req, res, value) {
  const serialized = JSON.stringify(value)
  if (!unchanged(req, res, revision(serialized))) res.type('application/json').send(serialized)
}

async function stream(req, res, handle, type, key, size) {
  try {
    if (unchanged(req, res, key)) return
    res.type(type)
    res.set('Content-Length', String(size))
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    await pipeline(handle.createReadStream({ start: 0, autoClose: false }), res)
  } finally {
    await handle.close()
  }
}

export async function createApp({ playerRoot, mapRoot, mapConfig, playerConfig, profileChoices, dist }) {
  const [players, mapsPath] = await Promise.all([
    checkedRoot(playerRoot, 'PLAYER_ROOT'), checkedRoot(mapRoot, 'MAP_ROOT'),
  ])
  const profiles = await profilesStore(players, profileChoices)
  const notes = notesStore(players, playerConfig, (id) => profiles.list().find(({ aliases }) => aliases?.includes(id))?.id ?? id)
  const uploadImage = noteImageUploader(players, playerConfig)
  const device = (req) => req.get('X-Atlas-Device')
  const actor = (req) => profiles.identify(device(req))
  const maps = await mapsStore(players, mapsPath, mapConfig, notes.get)
  const write = serialQueue()
  const references = (operation) => write('note-paths', operation)
  await notes.recover(maps.relinkNote)
  const live = liveMap(mapConfig)
  const exportPdf = knowledgeExport(notes, maps, profiles)
  const app = express()
  app.disable('x-powered-by')
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Referrer-Policy', 'no-referrer')
    res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    next()
  })
  app.post('/api/notes/images', (req, _res, next) => {
    if (!req.is('application/octet-stream')) throw new HttpError(415, 'Prześlij plik zdjęcia.')
    if (!actor(req)) throw new HttpError(403, 'Wybierz profil, aby dodać zdjęcie.')
    next()
  }, express.raw({ type: 'application/octet-stream', limit: noteImageLimit, inflate: false }), async (req, res) => {
    res.status(201).json(await uploadImage(req.body))
  })
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
      next(new HttpError(415, 'Użyj application/json.'))
      return
    }
    next()
  }, express.json({ limit: '3200kb' }))

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))
  app.get('/api/players', (req, res) => json(req, res, profiles.list()))
  app.get('/api/profile', (req, res) => res.set('Cache-Control', 'no-store').json({
    profile: actor(req), choices: profiles.choices?.(),
  }))
  app.put('/api/profile', async (req, res) => res.set('Cache-Control', 'no-store').json(await profiles.save(device(req), req.body)))
  app.get('/api/maps', async (req, res) => json(req, res, await maps.list()))
  app.get('/api/live-map/events', live.stream)
  app.post('/api/live-map', (req, res) => res.set('Cache-Control', 'no-store').json(live.update(req.body, actor(req))))
  app.get('/api/maps/:id/image', async (req, res) => {
    const { handle, version, size } = await maps.image(req.params.id)
    await stream(req, res, handle, 'image/png', version, size)
  })
  app.get('/api/maps/:id/overlay', async (req, res) => json(req, res, await maps.overlay(req.params.id)))
  app.patch('/api/maps/:id/layers', async (req, res) => {
    res.json(await maps.modifyLayers(req.params.id, req.body, actor(req)))
  })
  app.post('/api/maps/:id/features', async (req, res) => {
    res.status(201).json(await references(() => maps.mutate(req.params.id, 'create', req.body?.id, req.body, actor(req))))
  })
  app.patch('/api/maps/:id/features/:featureId', async (req, res) => {
    res.json(await references(() => maps.mutate(req.params.id, 'update', req.params.featureId, req.body, actor(req))))
  })
  app.delete('/api/maps/:id/features/:featureId', async (req, res) => {
    res.json(await maps.mutate(req.params.id, 'delete', req.params.featureId, req.body, actor(req)))
  })
  app.get('/api/notes', async (req, res) => json(req, res, await notes.list()))
  app.get('/api/notes/search', async (req, res) => {
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    try {
      const results = await notes.search(req.query.q, abort.signal)
      if (!abort.signal.aborted) res.set('Cache-Control', 'no-store').json(results)
    } catch (error) {
      if (!abort.signal.aborted) throw error
    }
  })
  app.get('/api/notes/file', async (req, res) => json(req, res, await notes.get(req.query.path)))
  app.get('/api/notes/history', async (req, res) => json(req, res, await notes.activity(req.query.path)))
  app.get('/api/notes/authors', async (req, res) => json(req, res, await notes.authors(req.query.path)))
  app.get('/api/export/pdf', async (req, res) => {
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    let origin
    try { origin = new URL(`${req.protocol}://${req.get('host')}`).origin }
    catch { throw new HttpError(400, 'Atlas nie rozpoznaje adresu serwera.') }
    try {
      const { pdf, filename } = await exportPdf(origin, abort.signal)
      if (!abort.signal.aborted) res.set('Cache-Control', 'no-store').attachment(filename).send(pdf)
    } catch (error) {
      if (!abort.signal.aborted) throw error
    }
  })
  app.post('/api/notes', async (req, res) => res.status(201).json(await notes.create(req.body, actor(req))))
  app.post('/api/notes/folders', async (req, res) => res.status(201).json(await notes.createFolder(req.body)))
  app.put('/api/notes/file', async (req, res) => res.json(await notes.update(req.query.path, req.body, actor(req))))
  app.post('/api/notes/move', async (req, res) => {
    const note = await references(() => notes.move(req.query.path, req.body, actor(req), maps.relinkNote, maps.checkNoteMove))
    res.json(note)
  })
  app.post('/api/notes/restore', async (req, res) => res.json(await notes.restore(req.query.path, req.body, actor(req))))
  app.delete('/api/notes/file', async (req, res) => {
    await notes.remove(req.query.path, req.body, actor(req))
    res.json({ deleted: true })
  })
  app.get('/api/assets', async (req, res) => {
    const { handle, type } = await notes.asset(req.query.path)
    let stat
    try {
      stat = await handle.stat({ bigint: true })
    } catch (error) {
      await handle.close()
      throw error
    }
    const tag = revision(`${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`)
    await stream(req, res, handle, type, tag, Number(stat.size))
  })
  app.use('/api', () => { throw missing() })
  if (dist) app.use(express.static(dist, { index: 'index.html', dotfiles: 'ignore' }))
  app.use(() => { throw missing() })
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    const status = error instanceof HttpError ? error.status : ([400, 413, 415].includes(error.status) ? error.status : 500)
    if (status === 500 && !(error instanceof HttpError)) console.error('Błąd serwera.', error.code ?? error.message)
    const message = error instanceof HttpError ? error.message : ({
      400: 'Nieprawidłowe żądanie.', 413: 'Żądanie jest za duże.', 415: 'Nieobsługiwany typ danych.',
    }[status] ?? 'Serwer nie mógł wykonać operacji.')
    res.status(status).json({ error: message, ...error.data })
  })
  return app
}

export async function readConfig(file, optional = false) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (optional && error.code === 'ENOENT') return {}
    throw error
  }
}
