import L from 'leaflet'
import { livePointLimit, livePointerDuration, liveStrokeLimit } from '../shared/live-map.mjs'
import { ApiError, element, errorMessage, request, select, storedDeviceToken, toggle, uuid } from './common'
import type { MapInfo, Player, Point } from './types'

export type LiveView = [Point, Point]
type Tool = 'point' | 'draw' | 'move'
type Stroke = { id: string; points: Point[] }
type Segment = Stroke & { offset: number }
type Presentation = { id: string; map: string; mapTitle?: string; actor: Player; view: LiveView; point?: Point; strokes: Stroke[] }
type Input = { point?: Point; strokes?: Segment[]; view?: LiveView }
type LiveEvent = { type: 'snapshot'; live: Presentation | null }
  | { type: 'input'; id: string; dropped?: string[] } & Input
  | { type: 'clear'; id: string }

const toLatLng = ([x, y]: Point): L.LatLngTuple => [y, x]
const pane = 'live-markup'
const followKey = 'atlas.live-map-follow'

export class LiveMap {
  private readonly tab = uuid()
  private readonly startButton: HTMLButtonElement
  private readonly tools: HTMLElement
  private readonly input: HTMLElement
  private readonly banner: HTMLElement
  private readonly label: HTMLElement
  private readonly detail: HTMLElement
  private readonly join: HTMLButtonElement
  private readonly leave: HTMLButtonElement
  private readonly layers = L.layerGroup()
  private readonly strokes = new Map<string, { points: Point[]; layer?: L.Polyline }>()
  private pointer?: L.Marker
  private pointerTimeout?: number
  private pointedAt = 0
  private live?: Presentation
  private owned?: string
  private followedId?: string
  private connected = false
  private busy = false
  private tool: Tool = 'point'
  private gesture?: { pointer: number; stroke: string; offset: number; last?: Point }
  private pending: Segment[] = []
  private pendingPoint?: Point
  private pendingView?: LiveView
  private pendingMap?: string
  private switching = false
  private inFlight?: Promise<void>
  private flushTimer?: number
  private message = ''

  constructor(
    private root: HTMLElement, private map: L.Map, private current: () => MapInfo | undefined,
    private prepare: () => boolean, private showMap: (id: string, view?: LiveView, automatic?: boolean) => boolean,
  ) {
    const app = root.closest<HTMLElement>('#app')!
    this.startButton = select(root, '#live-map-start')
    this.tools = select(root, '#live-map-tools')
    this.input = select(root, '#live-map-input')
    this.banner = select(app, '#live-map-banner')
    this.label = select(app, '#live-map-label')
    this.detail = select(app, '#live-map-detail')
    this.join = select(app, '#live-map-join')
    this.leave = select(app, '#live-map-leave')
    this.map.createPane(pane).classList.add('live-map-pane')
    this.layers.addTo(map)
    try { this.followedId = sessionStorage.getItem(followKey) ?? undefined } catch {}

    this.startButton.onclick = () => void this.start()
    this.join.onclick = () => {
      if (!this.live || !this.connected) return
      const map = this.host ? this.current()?.id : this.live.map
      if (!map || !this.showMap(map, this.host ? undefined : this.live.view)) return
      if (!this.host) this.follow(this.live.id)
      this.message = ''
      if (!this.host) this.mapChanged()
      else this.renderControls()
      this.map.getContainer().focus({ preventScroll: true })
    }
    this.leave.onclick = () => {
      this.follow(undefined)
      this.mapChanged()
      this.join.focus({ preventScroll: true })
    }
    select(root, '#live-map-clear').onclick = () => void this.control('clear')
    select(root, '#live-map-end').onclick = () => void this.control('end')
    for (const button of this.tools.querySelectorAll<HTMLButtonElement>('[data-live-tool]')) {
      button.onclick = () => {
        this.gesture = undefined
        this.tool = button.dataset.liveTool as Tool
        this.renderControls()
      }
    }

    this.input.addEventListener('pointerdown', (event) => this.pointerDown(event))
    this.input.addEventListener('pointermove', (event) => this.pointerMove(event))
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.input.addEventListener(name, (event) => {
        if (this.gesture?.pointer === event.pointerId) this.gesture = undefined
      })
    }
    map.on('moveend', () => {
      if (!this.presenting || !map.getSize().x || !map.getSize().y) return
      this.pendingView = this.view(this.current()!)
      this.schedule()
    })

    const stream = new EventSource('/api/live-map/events')
    stream.onerror = () => {
      this.connected = false
      this.renderControls()
    }
    stream.onmessage = ({ data }) => this.receive(JSON.parse(data) as LiveEvent)
    window.setInterval(() => {
      if (this.host && this.connected) void this.post({ type: 'heartbeat', id: this.owned }).catch(() => {})
    }, 15_000)
    window.addEventListener('pagehide', () => {
      const device = storedDeviceToken()
      if (!this.host || !device) return
      void fetch('/api/live-map', {
        method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Atlas-Device': device },
        body: JSON.stringify({ type: 'end', id: this.owned, tab: this.tab }),
      }).catch(() => {})
    })
    this.renderControls()
  }

  private get host() { return Boolean(this.live && this.owned === this.live.id) }
  private get following() { return Boolean(this.live && this.followedId === this.live.id && !this.host) }
  private get onMap() { return Boolean(this.live && this.current()?.id === this.live.map) }
  get presenting() { return this.host && this.onMap && !this.pendingMap && !this.switching }

  private follow(id: string | undefined) {
    this.followedId = id
    try {
      if (id) sessionStorage.setItem(followKey, id)
      else sessionStorage.removeItem(followKey)
    } catch {}
  }

  mapListReady() {
    if (this.following && !this.onMap && this.live) this.showMap(this.live.map, this.live.view, true)
    this.renderControls()
  }

  mapChanged() {
    this.gesture = undefined
    if (this.host) {
      this.pendingMap = this.current()?.id
      this.pending = []
      this.pendingPoint = this.pendingView = undefined
      this.schedule()
    }
    clearTimeout(this.pointerTimeout)
    this.layers.clearLayers()
    this.pointer = undefined
    for (const [id, stroke] of this.strokes) {
      stroke.layer = undefined
      this.paintStroke(id)
    }
    if (this.live?.point && performance.now() - this.pointedAt < livePointerDuration) this.mark(this.live.point, false)
    this.renderControls()
  }

  private post(body: Record<string, unknown>) {
    return request<{ id?: string }>('/api/live-map', 'POST', { ...body, tab: this.tab })
  }

  private async start() {
    const map = this.current()
    if (!map || !this.connected || this.live || this.busy || !this.prepare()) return
    this.busy = true
    this.message = ''
    this.renderControls()
    try {
      this.tool = 'point'
      this.owned = (await this.post({ type: 'start', map: map.id, view: this.view(map) })).id
      if (map.id !== this.current()?.id) this.pendingMap = this.current()?.id
    } catch (error) { this.message = errorMessage(error) }
    finally {
      this.busy = false
      this.renderControls()
      this.schedule()
      if (this.presenting) this.tools.querySelector('button')?.focus({ preventScroll: true })
    }
  }

  private async control(type: 'clear' | 'end') {
    const id = this.owned
    if (!this.host || this.busy) return
    this.busy = true
    this.gesture = undefined
    this.pending = []
    this.pendingPoint = this.pendingView = undefined
    this.renderControls()
    try {
      await this.inFlight
      if (this.live?.id === id) await this.post({ type, id })
    } catch (error) { this.message = errorMessage(error) }
    finally {
      this.busy = false
      this.renderControls()
      this.schedule()
      if (type === 'end' && !this.live) this.startButton.focus({ preventScroll: true })
    }
  }

  private receive(event: LiveEvent) {
    if (event.type === 'snapshot') {
      const previous = this.live
      this.live = event.live ?? undefined
      if (!this.connected) this.message = ''
      this.connected = true
      if (this.followedId && this.followedId !== this.live?.id) this.follow(undefined)
      if (previous?.id !== this.live?.id) {
        if (previous && this.owned === previous.id) this.owned = this.pendingMap = undefined
        this.message = ''
        this.gesture = undefined
        this.pending = []
        this.pendingPoint = this.pendingView = undefined
      }
      this.clearLayers()
      for (const stroke of this.live?.strokes ?? []) this.append({ ...stroke, offset: 0 })
      if (this.live?.point) this.mark(this.live.point)
      if (this.following && this.live && previous?.map !== this.live.map) this.showMap(this.live.map, this.live.view, true)
      this.renderControls()
      this.schedule()
      return
    }
    if (event.id !== this.live?.id) return
    if (event.type === 'clear') {
      this.live.point = undefined
      this.clearLayers()
    }
    else {
      if (event.view) this.live.view = event.view
      for (const stroke of event.strokes ?? []) this.append(stroke)
      for (const id of event.dropped ?? []) this.remove(id)
      if (event.point) this.mark(event.point)
    }
  }

  private clearLayers() {
    clearTimeout(this.pointerTimeout)
    this.layers.clearLayers()
    this.strokes.clear()
    this.pointer = undefined
  }

  private view(info: MapInfo): LiveView {
    const bounds = this.map.getBounds()
    const min: Point = [Math.max(0, bounds.getWest()), Math.max(0, bounds.getSouth())]
    const max: Point = [Math.min(info.width, bounds.getEast()), Math.min(info.height, bounds.getNorth())]
    return min[0] < max[0] && min[1] < max[1] ? [min, max] : [[0, 0], [info.width, info.height]]
  }

  private coordinates(event: PointerEvent): Point | undefined {
    const info = this.current()
    if (!info) return
    const { lng: x, lat: y } = this.map.mouseEventToLatLng(event)
    if (x >= 0 && x <= info.width && y >= 0 && y <= info.height) return [Math.round(x * 10) / 10, Math.round(y * 10) / 10]
  }

  private pointerDown(event: PointerEvent) {
    if (!this.presenting || !event.isPrimary || event.button !== 0) return
    const point = this.coordinates(event)
    if (!point) return
    this.input.setPointerCapture(event.pointerId)
    this.gesture = { pointer: event.pointerId, stroke: uuid(), offset: 0 }
    this.sample(point)
  }

  private pointerMove(event: PointerEvent) {
    if (!this.presenting || !event.isPrimary) return
    if (this.gesture?.pointer !== event.pointerId && !(this.tool === 'point' && event.pointerType === 'mouse')) return
    const point = this.coordinates(event)
    if (point) this.sample(point)
  }

  private sample(point: Point) {
    if (this.tool === 'point') {
      this.pendingPoint = point
      this.mark(point)
    } else if (this.tool === 'draw' && this.gesture && this.gesture.offset < livePointLimit && this.pending.length < 120) {
      const { stroke: id, last, offset } = this.gesture
      if (last && Math.hypot(last[0] - point[0], last[1] - point[1]) * this.map.getZoomScale(this.map.getZoom(), 0) < 2) return
      this.gesture.last = point
      this.gesture.offset++
      const tail = this.pending.at(-1)
      if (tail?.id === id && tail.points.length < 64) tail.points.push(point)
      else this.pending.push({ id, offset, points: [point] })
      this.append({ id, offset, points: [point] })
    }
    this.schedule()
  }

  private append({ id, points, offset }: Segment) {
    const stroke = this.strokes.get(id) ?? { points: [] }
    if (offset > stroke.points.length) return
    stroke.points.push(...points.slice(stroke.points.length - offset))
    this.strokes.set(id, stroke)
    if (this.strokes.size > liveStrokeLimit) this.remove(this.strokes.keys().next().value!)
    this.paintStroke(id)
  }

  private paintStroke(id: string) {
    const stroke = this.strokes.get(id)
    if (!stroke || !this.onMap || !(this.host || this.following) || !this.live) return
    const positions = stroke.points.map(toLatLng)
    if (positions.length === 1) positions.push(positions[0])
    if (stroke.layer) stroke.layer.setLatLngs(positions)
    else stroke.layer = L.polyline(positions, {
      pane, interactive: false, pmIgnore: true, className: 'live-map-stroke', color: this.live.actor.color, weight: 5,
    }).addTo(this.layers)
  }

  private remove(id: string) {
    const layer = this.strokes.get(id)?.layer
    if (layer) this.layers.removeLayer(layer)
    this.strokes.delete(id)
  }

  private mark(point: Point, fresh = true) {
    if (!this.live) return
    if (fresh) this.pointedAt = performance.now()
    this.live.point = point
    if (!this.onMap || !(this.host || this.following)) return
    if (this.pointer) this.pointer.setLatLng(toLatLng(point))
    else {
      const name = element('span', 'live-map-pointer-label', this.live.actor.name)
      const dot = element('span', 'live-map-pointer-dot')
      const mark = element('span', 'live-map-pointer-mark')
      mark.style.setProperty('--actor-color', this.live.actor.color)
      mark.append(dot, name)
      this.pointer = L.marker(toLatLng(point), { pane, interactive: false, keyboard: false, pmIgnore: true,
        icon: L.divIcon({ className: 'live-map-pointer', html: mark, iconSize: [20, 20], iconAnchor: [10, 10] }) }).addTo(this.layers)
    }
    clearTimeout(this.pointerTimeout)
    this.pointerTimeout = window.setTimeout(() => {
      if (this.pointer) this.layers.removeLayer(this.pointer)
      this.pointer = undefined
    }, Math.max(0, livePointerDuration - (performance.now() - this.pointedAt)))
  }

  private schedule(delay = 60) {
    if (this.flushTimer !== undefined || this.inFlight || !this.host || !this.connected || this.busy) return
    if (!this.pendingMap && !this.pending.length && !this.pendingPoint && !this.pendingView) return
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = undefined
      this.flush()
    }, delay)
  }

  private flush() {
    const id = this.owned
    if (!this.host || !this.connected || this.busy || this.inFlight) return
    const map = this.current()
    const move = this.pendingMap
    if (!map || (move ? move !== map.id : !this.onMap)) return
    this.pendingMap = undefined
    this.switching = Boolean(move)
    const strokes = this.pending.splice(0, 12)
    const point = this.pendingPoint
    const view = this.pendingView
    this.pendingPoint = this.pendingView = undefined
    let retry = false
    const payload = move ? { type: 'map', id, map: move, view: this.view(map) } : { type: 'input', id, strokes, point, view }
    this.inFlight = this.post(payload).then(() => {
      this.message = ''
    }).catch((error) => {
      if (this.owned !== id || this.busy) return
      if (!(error instanceof ApiError) || error.status >= 500) {
        if (move) this.pendingMap ??= move
        else if (!this.pendingMap && this.onMap) {
          this.pending.unshift(...strokes)
          this.pendingView ??= view
        }
        retry = true
      }
      this.message = retry ? 'Wznawianie połączenia z drużyną…' : errorMessage(error)
    }).finally(() => {
      this.inFlight = undefined
      this.switching = false
      this.renderControls()
      this.schedule(retry ? 750 : 60)
    })
  }

  private renderControls() {
    const host = this.host
    const following = this.following
    const presenting = this.presenting
    this.startButton.disabled = this.busy || !this.connected || !this.current() || Boolean(this.live)
    this.tools.hidden = !host
    this.input.hidden = !presenting || this.tool === 'move' || !this.connected || this.busy
    this.input.dataset.tool = this.tool
    this.root.toggleAttribute('data-live-presenting', host)
    this.root.toggleAttribute('data-live-on-map', host || (following && this.onMap))
    for (const button of this.tools.querySelectorAll('button')) {
      button.disabled = this.busy || (button.id !== 'live-map-end' && (!presenting || !this.connected))
      if (button.dataset.liveTool) toggle(button, button.dataset.liveTool === this.tool)
    }
    this.banner.hidden = !this.live && !this.message
    this.join.hidden = !this.live
    this.join.disabled = this.busy || !this.connected || !this.current()
    this.join.classList.toggle('accent', !host && !following)
    const joinText = host ? 'Wróć do mapy' : following ? 'Wróć do pokazu' : 'Dołącz do pokazu'
    if (this.join.textContent !== joinText) this.join.textContent = joinText
    this.leave.hidden = !following
    this.banner.dataset.state = !this.connected ? 'waiting' : following ? 'joined' : host ? 'hosting' : 'available'
    const label = this.message || (this.live ? !this.connected ? 'Ponowne łączenie z pokazem…'
      : host ? presenting ? 'Prowadzisz pokaz na żywo' : 'Zmieniasz mapę pokazu…'
        : following ? 'Połączono z pokazem' : 'Pokaz na żywo' : '')
    const detail = this.live ? host ? this.current()?.title : following
      ? [this.live.actor.name, this.live.mapTitle].filter(Boolean).join(' · ')
      : `${this.live.actor.name} pokazuje mapę na żywo` : ''
    if (this.label.textContent !== label) this.label.textContent = label
    if (this.detail.textContent !== (detail ?? '')) this.detail.textContent = detail ?? ''
    this.banner.style.setProperty('--actor-color', this.live?.actor.color ?? '')
  }
}
