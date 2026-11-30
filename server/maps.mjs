import { access, lstat, mkdir } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { colorOwner, nextMapColor } from '../shared/map-colors.mjs'
import { featureLayerId, markerIcons, playerLayer, playerLayerId, shapeNames } from '../shared/map-layers.mjs'
import { historyLimit } from './history.mjs'
import {
  atomicWrite, HttpError, invalid, locate, missing, openFile, readLimited,
  relativePath, revision, serialQueue,
} from './files.mjs'

const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const overlayLimit = 8 * 1024 * 1024
const kinds = new Set(Object.keys(shapeNames))

function isUuid(value) {
  return typeof value === 'string' && uuidPattern.test(value)
}

function point(value, map) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)
    || value[0] < 0 || value[0] > map.width || value[1] < 0 || value[1] > map.height) {
    throw invalid('Wierzchołki muszą mieścić się w granicach mapy.')
  }
  return value
}

function segmentsCross(a, b, c, d) {
  const orientation = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
  const contains = (p, q, r) => r.every((value, i) => value >= Math.min(p[i], q[i]) && value <= Math.max(p[i], q[i]))
  const abc = orientation(a, b, c)
  const abd = orientation(a, b, d)
  const cda = orientation(c, d, a)
  const cdb = orientation(c, d, b)
  return (abc * abd < 0 && cda * cdb < 0)
    || (!abc && contains(a, b, c)) || (!abd && contains(a, b, d))
    || (!cda && contains(c, d, a)) || (!cdb && contains(c, d, b))
}

function checkArea(points) {
  const twiceArea = points.reduce(([sum, previous], current) => [
    sum + previous[0] * current[1] - previous[1] * current[0], current,
  ], [0, points.at(-1)])[0]
  if (Math.abs(twiceArea) < 1e-7) throw invalid('Obszar musi mieć powierzchnię.')
  if (new Set(points.map((value) => value.join(','))).size !== points.length) {
    throw invalid('Wierzchołki obszaru muszą być różne.')
  }
}

function checkEdges(points) {
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) break
      if (segmentsCross(points[i], points[i + 1], points[j], points[(j + 1) % points.length])) {
        throw invalid('Krawędzie obszaru nie mogą się przecinać.')
      }
    }
  }
}

function geometry(kind, coordinates, map) {
  if (kind === 'pin' || kind === 'text') return point(coordinates, map)
  const min = kind === 'area' ? 3 : 2
  const max = kind === 'rectangle' ? 2 : 500
  if (!Array.isArray(coordinates) || coordinates.length < min || coordinates.length > max) {
    throw invalid('Nieprawidłowa liczba wierzchołków.')
  }
  const points = coordinates.map((value) => point(value, map))
  if (new Set(points.map((value) => value.join(','))).size < min) {
    throw invalid('Wierzchołki muszą być różne.')
  }
  if (kind === 'rectangle' && (points[0][0] >= points[1][0] || points[0][1] >= points[1][1])) {
    throw invalid('Prostokąt musi mieć dodatnią szerokość i wysokość.')
  }
  if (kind === 'area') checkArea(points)
  return points
}

function featureInput(value, map, previous) {
  const { kind, coordinates, color, label = '', notePath = null,
    description = previous?.description ?? '', layerId = featureLayerId(previous ?? {}),
    iconId = previous?.iconId ?? 'classic' } = value ?? {}
  if (!kinds.has(kind) || typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/u.test(color)
    || typeof label !== 'string' || label.length > 150 || /[\x00-\x1f\x7f]/u.test(label) || (kind === 'text' && !label.trim())
    || typeof description !== 'string' || description.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(description)
    || (layerId !== playerLayerId && !isUuid(layerId))
    || typeof iconId !== 'string' || !Object.hasOwn(markerIcons, iconId) || (kind !== 'pin' && iconId !== 'classic')) {
    throw invalid('Nieprawidłowy typ, podpis lub kolor zaznaczenia.')
  }
  const note = notePath === null ? null : relativePath(notePath)
  if (note && !/\.md$/iu.test(note)) throw invalid('Odsyłacz musi prowadzić do notatki.')
  return { kind, coordinates: geometry(kind, coordinates, map), color, label: label.trim(), notePath: note,
    layerId, description: description.replace(/\r\n?/gu, '\n').trim(), ...(kind === 'pin' ? { iconId } : {}) }
}

function emptyOverlay(mapId) {
  return { schemaVersion: 2, mapId, revision: 0, layerRevision: 0, layers: [{ ...playerLayer }],
    layerOperations: [], features: [], deleted: [] }
}

function layerName(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 60 || /[\x00-\x1f\x7f]/u.test(value)) {
    throw invalid('Podaj nazwę warstwy o długości do 60 znaków.')
  }
  return value.trim().normalize('NFC')
}

function parseOverlay(bytes, map) {
  const overlay = JSON.parse(bytes)
  if (![1, 2].includes(overlay.schemaVersion) || overlay.mapId !== map.id
    || !Number.isSafeInteger(overlay.revision) || overlay.revision < 0
    || !Array.isArray(overlay.features) || !Array.isArray(overlay.deleted)
    || (overlay.history !== undefined && !Array.isArray(overlay.history))) throw new Error('Invalid overlay schema')
  if (overlay.schemaVersion === 1) {
    Object.assign(overlay, { schemaVersion: 2, layers: [{ ...playerLayer }], layerRevision: 0, layerOperations: [] })
  }
  if (!Array.isArray(overlay.layers) || !Number.isSafeInteger(overlay.layerRevision) || overlay.layerRevision < 0
    || !Array.isArray(overlay.layerOperations) || !overlay.layerOperations.every(isUuid)) throw new Error('Invalid layers')
  const layers = new Set()
  for (const { id, name } of overlay.layers) {
    if (layers.has(id) || (id !== playerLayerId && !isUuid(id))) throw new Error('Invalid layer')
    layerName(name)
    layers.add(id)
  }
  if (!layers.has(playerLayerId)) throw new Error('Missing default layer')
  const ids = new Set()
  for (const feature of overlay.features) {
    Object.assign(feature, featureInput(feature, map))
    if (!layers.has(feature.layerId)) throw new Error('Feature outside layers')
    if (!isUuid(feature.id) || !isUuid(feature.lastOperation) || !isUuid(feature.createdOperation)
      || !Number.isSafeInteger(feature.version) || feature.version < 1 || ids.has(feature.id)
      || typeof feature.author !== 'string' || typeof feature.createdAt !== 'string' || typeof feature.updatedAt !== 'string') {
      throw new Error('Invalid overlay feature')
    }
    ids.add(feature.id)
  }
  for (const { id, operationId, createdOperation } of overlay.deleted) {
    if (!isUuid(id) || !isUuid(operationId) || !isUuid(createdOperation) || ids.has(id)) throw new Error('Invalid overlay tombstone')
    ids.add(id)
  }
  return overlay
}

export async function mapsStore(playerRoot, mapRoot, config, getNote) {
  if (!Array.isArray(config) || !config.length) throw new Error('maps.json musi zawierać listę map.')
  const maps = new Map()
  for (const { id, title, source, width, height } of config) {
    if (typeof id !== 'string' || id.length > 80 || !idPattern.test(id) || maps.has(id)
      || typeof title !== 'string' || !title.trim()
      || ![width, height].every((size) => Number.isSafeInteger(size) && size > 0 && size <= 100_000)
      || !/\.png$/iu.test(relativePath(source))) throw new Error('Nieprawidłowa konfiguracja mapy.')
    maps.set(id, { id, title, source: relativePath(source), width, height })
  }
  const overlayDir = path.join(playerRoot, '_map-overlays')
  await mkdir(overlayDir).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
  async function checkOverlayDir() {
    if (!(await lstat(overlayDir)).isDirectory()) throw new Error('Katalog warstw nie może być dowiązaniem.')
  }
  await checkOverlayDir()
  await access(playerRoot, constants.W_OK | constants.X_OK)
  await access(overlayDir, constants.W_OK | constants.X_OK)
  const write = serialQueue()

  function getMap(id) {
    const map = maps.get(id)
    if (!map) throw missing()
    return map
  }

  async function image(id) {
    const map = getMap(id)
    const handle = await openFile(await locate(mapRoot, map.source))
    try {
      const stat = await handle.stat({ bigint: true })
      const header = Buffer.alloc(24)
      const { bytesRead } = await handle.read(header, 0, 24, 0)
      const width = header.readUInt32BE(16)
      const height = header.readUInt32BE(20)
      if (bytesRead !== 24 || !header.subarray(0, 8).equals(pngSignature)
        || header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR' || !width || !height) {
        throw new HttpError(422, 'Plik mapy nie jest prawidłowym PNG.')
      }
      const version = revision(`${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`)
      return { handle, version, size: Number(stat.size), aspectWarning: width * map.height !== height * map.width }
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async function list() {
    return Promise.all([...maps.values()].map(async ({ id, title, width, height }) => {
      const info = { id, title, width, height }
      try {
        const { version, aspectWarning, handle } = await image(id)
        await handle.close()
        return { ...info, imageVersion: version, aspectWarning }
      } catch (error) {
        if (!(error instanceof HttpError)) console.error('Nie można odczytać mapy.', id, error.code)
        return { ...info, imageVersion: null, aspectWarning: false, imageError: 'Nie można wczytać tła mapy.' }
      }
    }))
  }

  async function readOverlay(map) {
    const file = path.join(overlayDir, `${map.id}.json`)
    await checkOverlayDir()
    try {
      const stat = await lstat(file)
      if (!stat.isFile()) throw new Error('Overlay is not a regular file')
    } catch (error) {
      if (error.code === 'ENOENT') return emptyOverlay(map.id)
      throw error
    }
    try {
      return parseOverlay((await readLimited(file, overlayLimit)).bytes, map)
    } catch (error) {
      console.error('Uszkodzona warstwa mapy.', map.id, error.message)
      throw new HttpError(500, 'Warstwa mapy jest uszkodzona lub niedostępna.')
    }
  }

  const publicOverlay = ({ schemaVersion, mapId, revision, features, layers, layerRevision, history = [] }) => ({
    schemaVersion, mapId, revision, history, layers, layerRevision,
    features: features.map(({ lastOperation, createdOperation, ...feature }) => feature),
  })

  async function saveOverlay(map, overlay) {
    overlay.revision++
    const bytes = Buffer.from(JSON.stringify(overlay) + '\n')
    if (bytes.length > overlayLimit) throw new HttpError(413, 'Warstwy mapy osiągnęły limit rozmiaru.')
    await atomicWrite(path.join(overlayDir, `${map.id}.json`), bytes)
    return publicOverlay(overlay)
  }

  async function modifyLayers(mapId, body, actor) {
    const map = getMap(mapId)
    const { action, id, operationId, baseLayerRevision } = body ?? {}
    if (!isUuid(operationId) || !Number.isSafeInteger(baseLayerRevision) || baseLayerRevision < 0) throw invalid()
    return write(map.id, async () => {
      const overlay = await readOverlay(map)
      if (overlay.layerOperations.includes(operationId)) return publicOverlay(overlay)
      if (baseLayerRevision !== overlay.layerRevision) throw new HttpError(409, 'Lista warstw zmieniła się. Sprawdź aktualną kolejność.')
      const layer = overlay.layers.find((entry) => entry.id === id)
      if (action === 'create' || action === 'rename') {
        if (action === 'create' ? !isUuid(id) || layer : !layer) throw invalid()
        const name = layerName(body.name)
        if (overlay.layers.some((entry) => entry.id !== id && entry.name.toLocaleLowerCase('pl') === name.toLocaleLowerCase('pl'))) {
          throw invalid('Warstwa o tej nazwie już istnieje.')
        }
        if (layer) layer.name = name
        else overlay.layers.unshift({ id, name })
      } else if (action === 'reorder') {
        const byId = new Map(overlay.layers.map((entry) => [entry.id, entry]))
        const order = body.order
        if (!Array.isArray(order) || new Set(order).size !== byId.size || order.length !== byId.size
          || order.some((key) => !byId.has(key))) throw invalid()
        overlay.layers = order.map((key) => byId.get(key))
      } else if (action === 'delete' && layer && id !== playerLayerId) {
        overlay.layers = overlay.layers.filter((entry) => entry.id !== id)
        for (const feature of overlay.features) {
          if (feature.layerId !== id) continue
          feature.layerId = playerLayerId
          feature.version++
          feature.updatedAt = new Date().toISOString()
          if (actor) feature.editedBy = actor
        }
      } else throw invalid()
      overlay.layerRevision++
      overlay.layerOperations = [operationId, ...overlay.layerOperations].slice(0, historyLimit)
      return saveOverlay(map, overlay)
    })
  }

  async function mutate(mapId, action, featureId, body, actor) {
    const map = getMap(mapId)
    const { operationId, baseVersion, colorChoice } = body ?? {}
    const author = actor?.name ?? body?.author
    if (!isUuid(featureId) || !isUuid(operationId)
      || (action !== 'create' && (!Number.isSafeInteger(baseVersion) || baseVersion < 1))) {
      throw invalid('Operacja wymaga identyfikatora i wersji zaznaczenia.')
    }
    if (colorChoice !== undefined && (action === 'delete' || !['profile', 'custom', 'keep'].includes(colorChoice)
      || (action === 'create' && colorChoice === 'keep'))) throw invalid('Nieprawidłowy wybór koloru.')
    return write(map.id, async () => {
      const overlay = await readOverlay(map)
      const position = overlay.features.findIndex(({ id }) => id === featureId)
      const feature = overlay.features[position]
      const deleted = overlay.deleted.find(({ id }) => id === featureId)
      const reject = () => new HttpError(409, 'Zaznaczenie zostało w międzyczasie zmienione lub usunięte.', {
        current: feature ? publicOverlay({ ...overlay, features: [feature] }).features[0] : null,
      })
      if (action === 'create') {
        if (feature?.createdOperation === operationId || deleted?.createdOperation === operationId) {
          return publicOverlay(overlay)
        }
        if (feature || deleted) throw reject()
        if (typeof author !== 'string' || !author.trim() || author.length > 32 || /[\x00-\x1f\x7f]/u.test(author)) {
          throw invalid('Podaj prawidłowy nick.')
        }
      } else {
        if (feature?.lastOperation === operationId || deleted?.operationId === operationId) return publicOverlay(overlay)
        if (!feature || feature.version !== baseVersion) throw reject()
      }
      const now = new Date().toISOString()
      let current = feature
      const changes = []
      if (action === 'delete') {
        overlay.features.splice(position, 1)
        overlay.deleted.push({ id: featureId, operationId, createdOperation: feature.createdOperation })
      } else {
        const paint = nextMapColor(colorChoice, body.feature?.color, feature, actor)
        const next = featureInput({ ...body.feature, color: paint.color }, map, feature)
        if (!overlay.layers.some(({ id }) => id === next.layerId)) {
          throw new HttpError(409, 'Warstwa została usunięta. Wybierz inną warstwę.', {
            layerMissing: true, current: feature ? publicOverlay({ ...overlay, features: [feature] }).features[0] : null,
          })
        }
        const colorBinding = paint.colorBy === undefined ? {} : { colorBy: paint.colorBy }
        if (next.kind === 'area') checkEdges(next.coordinates)
        if (next.notePath && next.notePath !== feature?.notePath) {
          const linked = await getNote(next.notePath)
          next.notePath = linked?.path ?? next.notePath
        }
        if (action === 'create') {
          current = {
            ...next, ...colorBinding, id: featureId, author: author.trim(), version: 1, createdAt: now, updatedAt: now,
            createdOperation: operationId, lastOperation: operationId,
            ...(actor ? { createdBy: actor } : {}),
          }
          overlay.features.push(current)
        } else {
          if (next.kind !== feature.kind) throw invalid('Nie można zmienić typu zaznaczenia.')
          if (JSON.stringify(next.coordinates) !== JSON.stringify(feature.coordinates)) changes.push('Położenie lub kształt')
          if (next.label !== feature.label) changes.push('Podpis')
          if (next.notePath !== feature.notePath) changes.push('Powiązana notatka')
          if (next.layerId !== feature.layerId) changes.push('Warstwa')
          if (next.description !== feature.description) changes.push('Opis')
          if (next.iconId !== feature.iconId) changes.push('Ikona')
          if ((colorChoice === 'custom' || colorChoice === 'profile')
            && (next.color !== feature.color || paint.colorBy?.id !== colorOwner(feature)?.id)) changes.push('Kolor')
          current = {
            ...feature, ...next, ...colorBinding, version: feature.version + 1, updatedAt: now, lastOperation: operationId,
            ...(actor ? { editedBy: actor } : {}),
          }
          overlay.features[position] = current
        }
      }
      if (actor) overlay.history = [{
        id: operationId, at: now, action, featureId, actor, kind: current.kind, label: current.label, changes,
      }, ...(overlay.history ?? [])].slice(0, historyLimit)
      return saveOverlay(map, overlay)
    })
  }

  async function relinkNote(from, to, actor) {
    for (const map of maps.values()) {
      await write(map.id, async () => {
        const overlay = await readOverlay(map)
        const features = overlay.features.filter((feature) => feature.notePath === from)
        if (!features.length) return
        const at = new Date().toISOString()
        for (const feature of features) {
          feature.notePath = to
          feature.version++
          feature.updatedAt = at
          if (actor) {
            feature.editedBy = actor
            overlay.history = [{
              id: randomUUID(), at, action: 'update', featureId: feature.id, actor,
              kind: feature.kind, label: feature.label, changes: ['Powiązana notatka'],
            }, ...(overlay.history ?? [])].slice(0, historyLimit)
          }
        }
        await saveOverlay(map, overlay)
      })
    }
  }

  return {
    list, image, mutate, modifyLayers, relinkNote,
    checkNoteMove: async () => {
      // A damaged overlay might contain a link. Detect it before any note is moved.
      for (const map of maps.values()) await write(map.id, () => readOverlay(map))
    },
    overlay: (id) => {
      const map = getMap(id)
      return write(map.id, async () => publicOverlay(await readOverlay(map)))
    },
  }
}
