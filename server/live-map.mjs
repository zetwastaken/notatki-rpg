import { randomUUID } from 'node:crypto'
import { deviceId } from '../shared/device.mjs'
import { liveIdleDuration, livePointLimit, livePointerDuration, liveStrokeLimit } from '../shared/live-map.mjs'
import { HttpError, invalid } from './files.mjs'

export function liveMap(mapConfig) {
  const maps = new Map(mapConfig.map((map) => [map.id, map]))
  const viewers = new Set()
  let live
  let timer

  function broadcast(event) {
    for (const send of viewers) send(event)
  }

  function snapshot() {
    if (!live) return { type: 'snapshot', live: null }
    const { id, map, actor, view, point, pointedAt, strokes } = live
    return { type: 'snapshot', live: { id, map: map.id, mapTitle: map.title, actor, view, strokes: [...strokes.values()],
      ...(point && Date.now() - pointedAt < livePointerDuration ? { point } : {}) } }
  }

  function end() {
    clearTimeout(timer)
    live = undefined
    broadcast(snapshot())
  }

  function expire() {
    if (live && live.expiresAt <= Date.now()) end()
    else if (live) timer = setTimeout(expire, live.expiresAt - Date.now()).unref()
  }

  function point(value, map) {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)
      || value[0] < 0 || value[0] > map.width || value[1] < 0 || value[1] > map.height) throw invalid()
    return value
  }

  function view(value, map) {
    if (!Array.isArray(value) || value.length !== 2) throw invalid()
    const [min, max] = value.map((pair) => point(pair, map))
    if (min[0] >= max[0] || min[1] >= max[1]) throw invalid()
    return [min, max]
  }

  function input(body, current) {
    const event = { type: 'input', id: current.id }
    if (body.point !== undefined) event.point = point(body.point, current.map)
    if (body.view !== undefined) event.view = view(body.view, current.map)
    const updates = new Map(current.strokes)
    if (body.strokes !== undefined) {
      if (!Array.isArray(body.strokes) || body.strokes.length > 12) throw invalid()
      event.strokes = []
      for (const { id, offset, points } of body.strokes.map((value) => value ?? {})) {
        if (typeof id !== 'string' || !deviceId.test(id) || !Number.isInteger(offset) || offset < 0
          || !Array.isArray(points) || !points.length || points.length > 64 || offset + points.length > livePointLimit) throw invalid()
        const coordinates = points.map((value) => point(value, current.map))
        const previous = updates.get(id)?.points ?? []
        if (offset > previous.length) continue
        const appended = coordinates.slice(previous.length - offset)
        if (!appended.length) continue
        event.strokes.push({ id, offset: previous.length, points: appended })
        updates.set(id, { id, points: [...previous, ...appended] })
      }
      if (updates.size > liveStrokeLimit) {
        event.dropped = [...updates.keys()].slice(0, updates.size - liveStrokeLimit)
        for (const id of event.dropped) updates.delete(id)
      }
    }
    current.strokes = updates
    if (event.point) {
      current.point = event.point
      current.pointedAt = Date.now()
    }
    if (event.view) current.view = event.view
    broadcast(event)
  }

  function update(body, actor) {
    if (!actor) throw new HttpError(403, 'Wybierz profil gracza, aby pokazywać na żywo.')
    if (typeof body?.tab !== 'string' || !deviceId.test(body.tab)) throw invalid()
    if (live && live.expiresAt <= Date.now()) end()
    const owner = live?.actor.id === actor.id && live?.tab === body.tab
    if (body.type === 'start') {
      if (owner) return { id: live.id }
      if (live) throw new HttpError(409, 'Ktoś już pokazuje mapę na żywo.')
      const map = maps.get(body.map)
      if (!map) throw invalid('Wybierz mapę do pokazania.')
      live = { id: randomUUID(), tab: body.tab, map, actor, view: view(body.view, map),
        strokes: new Map(), expiresAt: Date.now() + liveIdleDuration }
      timer = setTimeout(expire, liveIdleDuration).unref()
      broadcast(snapshot())
      return { id: live.id }
    }
    if (!live || body.id !== live.id) throw new HttpError(409, 'Pokaz na żywo już się zakończył.')
    if (!owner) throw new HttpError(403, 'Tę prezentację prowadzi inny gracz.')
    switch (body.type) {
      case 'input': input(body, live); break
      case 'map': {
        const map = maps.get(body.map)
        if (!map) throw invalid('Wybierz mapę do pokazania.')
        const nextView = view(body.view, map)
        if (map.id === live.map.id) break
        live.map = map
        live.view = nextView
        live.strokes.clear()
        live.point = undefined
        broadcast(snapshot())
        break
      }
      case 'clear':
        live.strokes.clear()
        live.point = undefined
        broadcast({ type: 'clear', id: live.id })
        break
      case 'end': end(); return {}
      case 'heartbeat': break
      default: throw invalid()
    }
    live.expiresAt = Date.now() + liveIdleDuration
    return {}
  }

  function stream(_req, res) {
    if (viewers.size >= 64) throw new HttpError(503, 'Za dużo otwartych podglądów na żywo.')
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-cache, no-transform', 'X-Accel-Buffering': 'no' })
    res.flushHeaders()
    const write = (frame) => { if (!res.destroyed && !res.write(frame)) res.destroy() }
    const send = (event) => write(`data: ${JSON.stringify(event)}\n\n`)
    const keepalive = setInterval(() => write(': keepalive\n\n'), 15_000).unref()
    res.on('close', () => { clearInterval(keepalive); viewers.delete(send) })
    viewers.add(send)
    write('retry: 1500\n\n')
    // The initial snapshot can be larger than the stream's high-water mark.
    if (!res.destroyed) res.write(`data: ${JSON.stringify(snapshot())}\n\n`)
  }

  return { update, stream }
}
