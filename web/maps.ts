import L from 'leaflet'
import '@geoman-io/leaflet-geoman-free'
import 'leaflet/dist/leaflet.css'
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css'
import { colorOwner, nextMapColor } from '../shared/map-colors.mjs'
import {
  ApiError, button, element, errorMessage, noteName, readStorage, Reader, request,
  select, sortPolish, storedKeys, toggle, uuid, writeStorage,
} from './common'
import { actionName, activityHeading, playerBadge } from './activity'
import { mapColorDialog, type ColorSelection } from './colors'
import type { Feature, FeatureInput, MapInfo, NoteIndex, Operation, Overlay, Player, Point, Shape } from './types'

const shapeNames = { pin: 'Pinezka', route: 'Trasa', area: 'Obszar', rectangle: 'Prostokąt' }
const geomanShapes = { pin: 'Marker', route: 'Line', area: 'Polygon', rectangle: 'Rectangle' } as const
const operationKey = (id: string) => 'operation.' + id
type Pending = { operation: Operation; problem?: string; current?: Feature | null }
type Edit = { feature: Feature; layer: DrawLayer; moving: boolean }
type DrawLayer = L.Marker | L.Polyline | L.Polygon | L.Rectangle
const point = (latLng: L.LatLng): Point => [Number(latLng.lng.toFixed(5)), Number(latLng.lat.toFixed(5))]
const latLng = (value: Point): L.LatLngTuple => [value[1], value[0]]

function icon(color: string) {
  const pin = element('span', 'map-pin')
  pin.style.setProperty('--pin-color', color)
  return L.divIcon({ html: pin, className: 'atlas-pin', iconSize: [44, 44], iconAnchor: [22, 34] })
}

function colorButton(label: string, color: string, onClick: () => void) {
  const control = button(label, onClick, 'color-trigger')
  const dot = element('span', 'profile-dot')
  dot.setAttribute('aria-hidden', 'true')
  control.prepend(dot)
  control.style.setProperty('--actor-color', color)
  return control
}

function previewLayerColor(layer: DrawLayer | undefined, color: string) {
  if (layer instanceof L.Marker) layer.getElement()?.querySelector<HTMLElement>('.map-pin')?.style.setProperty('--pin-color', color)
  else layer?.setStyle({ color, fillColor: color })
}

function shapeFrom(layer: DrawLayer, kind: Shape['kind']): Shape {
  if (kind === 'pin' && layer instanceof L.Marker) return { kind, coordinates: point(layer.getLatLng()) }
  if (kind === 'rectangle' && layer instanceof L.Rectangle) {
    const bounds = layer.getBounds()
    return { kind, coordinates: [point(bounds.getSouthWest()), point(bounds.getNorthEast())] }
  }
  if ((kind === 'route' || kind === 'area') && layer instanceof L.Polyline) {
    const positions = layer.getLatLngs()
    return { kind, coordinates: (Array.isArray(positions[0]) ? positions[0] as L.LatLng[] : positions as L.LatLng[]).map(point) }
  }
  throw new Error('Nie można odczytać kształtu.')
}

export class MapsView {
  private map: L.Map
  private mapElement: HTMLElement
  private layerGroup = L.featureGroup()
  private info?: MapInfo
  private image?: L.ImageOverlay
  private imageVersion?: string | null
  private picker: HTMLElement
  private list: HTMLElement
  private details: HTMLElement
  private tools: HTMLElement
  private actions: HTMLElement
  private status: HTMLElement
  private warning: HTMLElement
  private alerts: HTMLElement
  private browse: HTMLElement
  private draw: HTMLElement
  private showLayer: HTMLElement
  private pickColor: ReturnType<typeof mapColorDialog>
  private configs: MapInfo[] = []
  private overlay?: Overlay
  private reader?: Reader<Overlay>
  private records = new Map<string, { item: Feature; layer: DrawLayer; color: string }>()
  private historyKey = ''
  private outbox = new Map<string, Pending>()
  private sending = false
  private networkError?: string
  private drawing = false
  private drawColor?: string
  private drawingLayer?: DrawLayer
  private tool?: Shape['kind']
  private vertices = 0
  private shown = true
  private selected?: string
  private edit?: Edit
  private suppressClick = 0
  private multiTouch = false
  private needsFit = false

  constructor(
    private root: HTMLElement, private player: () => Player, private resolvePlayer: (player: Player) => Player,
    private index: () => NoteIndex,
    private openNote: (path: string) => void,
  ) {
    this.mapElement = select(root, '#map-canvas')
    this.picker = select(root, '#maps-panel')
    this.list = select(root, '#map-list')
    this.details = select(root, '#feature-panel')
    this.tools = select(root, '#draw-tools')
    this.actions = select(root, '#draw-actions')
    this.status = select(root, '#map-status')
    this.warning = select(root, '#image-warning')
    this.alerts = select(root, '#map-alerts')
    this.browse = select(root, '#map-browse')
    this.draw = select(root, '#map-draw')
    this.showLayer = select(root, '#layer-toggle')
    this.pickColor = mapColorDialog(root, () => this.player().color)
    const motion = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.map = L.map(this.mapElement, {
      crs: L.CRS.Simple, zoomControl: false, attributionControl: false, zoomSnap: 0.25, zoomDelta: 0.5,
      minZoom: -10, maxZoom: 5, zoomAnimation: motion, fadeAnimation: motion, markerZoomAnimation: motion,
    })
    this.layerGroup.addTo(this.map)
    this.map.setView([0, 0], 0)
    this.map.pm.setLang('pl')
    this.map.pm.setGlobalOptions({ snappable: false, allowSelfIntersection: false })
    this.map.on('pm:create', ({ layer }) => this.created(layer as DrawLayer))
    this.map.on('pm:drawstart', ({ shape, workingLayer }) => {
      this.vertices = 0
      if (workingLayer instanceof L.Marker || workingLayer instanceof L.Polyline) this.drawingLayer = workingLayer
      if (shape === 'Line' || shape === 'Polygon') workingLayer.on('pm:vertexadded', () => { this.vertices++ })
    })
    for (const eventName of ['touchstart', 'touchend', 'touchcancel']) {
      this.mapElement.addEventListener(eventName, (event) => {
        const fingers = (event as TouchEvent).touches.length
        if (fingers > 1) this.multiTouch = true
        if (this.multiTouch && fingers === 0) {
          this.multiTouch = false
          this.suppressClick = performance.now() + 350
        }
      }, { capture: true, passive: true })
    }
    this.mapElement.addEventListener('click', (event) => {
      if (this.multiTouch || performance.now() < this.suppressClick) event.stopImmediatePropagation()
    }, true)
    new ResizeObserver(() => this.resize()).observe(this.mapElement)
    select(root, '#zoom-in').addEventListener('click', () => this.map.zoomIn())
    select(root, '#zoom-out').addEventListener('click', () => this.map.zoomOut())
    select(root, '#zoom-fit').addEventListener('click', () => this.fit())
    select(root, '#maps-show').addEventListener('click', () => this.showList(true))
    select(root, '#maps-hide').addEventListener('click', () => this.showList(false))
    this.browse.addEventListener('click', () => this.mode(false))
    this.draw.addEventListener('click', () => this.mode(true))
    this.showLayer.addEventListener('click', () => this.visibility(!this.shown))
    window.addEventListener('storage', (event) => {
      if (event.key?.startsWith('atlas.operation.')) {
        const key = event.key.slice('atlas.'.length)
        const id = key.slice('operation.'.length)
        const entry = readStorage<Pending>(key)
        if (entry) this.outbox.set(id, entry)
        else this.outbox.delete(id)
        this.paint()
      }
    })
    this.collectOperations()
    this.renderTools()
  }

  resize() {
    if (!this.mapElement.clientWidth || !this.mapElement.clientHeight) return
    this.map.invalidateSize({ animate: false, debounceMoveend: true })
    if (this.needsFit) this.fit()
  }

  private showList(show: boolean) {
    this.picker.classList.toggle('panel-open', show)
    select(this.root, '#maps-show').setAttribute('aria-expanded', String(show))
  }

  setMaps(configs: MapInfo[]) {
    if (this.configs === configs) {
      if (this.imageVersion === undefined && this.info) this.updateImage()
      return
    }
    this.configs = configs
    const chosen = configs.find((map) => map.id === (this.info?.id ?? readStorage('last-map'))) ?? configs[0]
    if (!chosen) return
    if (chosen.id !== this.info?.id) this.open(chosen)
    else {
      this.info = chosen
      this.updateImage()
    }
  }

  private open(info: MapInfo) {
    this.showList(false)
    if (info.id === this.info?.id) return
    this.mode(false)
    this.clearSelection()
    this.layerGroup.clearLayers()
    this.records.clear()
    this.info = info
    this.overlay = undefined
    this.reader = new Reader<Overlay>(`/api/maps/${info.id}/overlay`)
    writeStorage('last-map', info.id)
    select(this.root, '#map-title').textContent = info.title
    this.list.replaceChildren(...this.configs.map((map) => {
      const control = button(map.title, () => {
        if (this.edit && !window.confirm('Porzucić bieżącą edycję zaznaczenia?')) return
        this.open(map)
      }, 'map-entry')
      control.prepend(element('span', 'map-glyph'))
      if (map.id === info.id) control.setAttribute('aria-current', 'page')
      return control
    }))
    this.image?.remove()
    this.image = undefined
    this.imageVersion = undefined
    this.updateImage()
    this.needsFit = true
    this.resize()
    this.paint()
    void this.poll()
  }

  private bounds(): L.LatLngBounds | undefined {
    if (!this.info) return
    return L.latLngBounds([0, 0], [this.info.height, this.info.width])
  }

  private fit() {
    const bounds = this.bounds()
    if (bounds && this.mapElement.clientWidth && this.mapElement.clientHeight) {
      this.map.fitBounds(bounds, { padding: [12, 12], animate: false })
      this.needsFit = false
    }
  }

  private updateImage() {
    const bounds = this.bounds()
    if (!this.info || !bounds) return
    const { imageVersion, imageError, aspectWarning, id } = this.info
    this.warning.textContent = imageError
      ?? (aspectWarning ? 'Proporcje PNG się zmieniły. Sprawdź położenie zaznaczeń względem nowego tła.' : '')
    this.warning.hidden = !this.warning.textContent
    if (imageVersion === this.imageVersion) return
    this.imageVersion = imageVersion
    if (!imageVersion) {
      this.image?.remove()
      this.image = undefined
      return
    }
    const url = `/api/maps/${id}/image?v=${imageVersion}`
    if (this.image) this.image.setUrl(url)
    else {
      this.image = L.imageOverlay(url, bounds, { interactive: false, alt: this.info.title, className: 'map-source' }).addTo(this.map)
      this.image.on('error', () => {
        this.imageVersion = undefined
        this.warning.textContent = 'Nie można wyświetlić tła mapy.'
        this.warning.hidden = false
      })
    }
  }

  async poll() {
    const reader = this.reader
    if (!reader) return
    try {
      const overlay = await reader.get()
      if (reader !== this.reader) return
      this.networkError = undefined
      this.apply(overlay)
    } catch (error) {
      if (reader !== this.reader) return
      this.networkError = errorMessage(error)
      this.renderStatus()
    }
  }

  private apply(overlay: Overlay) {
    if (overlay.mapId !== this.info?.id || (this.overlay && this.overlay.revision > overlay.revision)) return
    this.overlay = overlay
    this.paint()
  }

  private visibility(show: boolean) {
    this.shown = show
    toggle(this.showLayer, show)
    if (show) this.layerGroup.addTo(this.map)
    else {
      this.mode(false)
      this.clearSelection()
      this.layerGroup.remove()
    }
  }

  private mode(draw: boolean) {
    this.cancelDraw()
    if (draw) {
      this.clearSelection()
      if (!this.shown) this.visibility(true)
    } else this.drawColor = undefined
    this.drawing = draw
    this.renderTools()
  }

  private startDraw(kind: Shape['kind']) {
    if (!this.info) return
    this.cancelDraw()
    this.clearSelection()
    this.alerts.replaceChildren()
    this.tool = kind
    const color = this.drawColor ?? this.player().color
    this.map.doubleClickZoom.disable()
    this.map.pm.enableDraw(geomanShapes[kind], {
      continueDrawing: false, tooltips: false, snappable: false, cursorMarker: false,
      allowSelfIntersection: false, pathOptions: { color, weight: 3, fillOpacity: 0.2 },
      templineStyle: { color, weight: 3 }, hintlineStyle: { color, dashArray: '5 5' },
      markerStyle: { icon: icon(color), draggable: false },
    })
    this.renderTools()
  }

  private cancelDraw() {
    this.map.pm.disableDraw()
    this.map.doubleClickZoom.enable()
    this.tool = undefined
    this.drawingLayer = undefined
    this.vertices = 0
  }

  private renderTools() {
    toggle(this.browse, !this.drawing)
    toggle(this.draw, this.drawing)
    this.mapElement.classList.toggle('draw-active', Boolean(this.tool))
    this.tools.hidden = !this.drawing
    this.actions.hidden = !this.tool
    this.tools.replaceChildren(...Object.entries(shapeNames).map(([key, name]) => {
      const kind = key as Shape['kind']
      const control = button(name, () => this.startDraw(kind))
      toggle(control, kind === this.tool)
      return control
    }))
    const color = colorButton('Kolor rysowania', this.drawColor ?? this.player().color, () => {
      this.pickColor({ choice: this.drawColor === undefined ? 'profile' : 'custom', color: this.drawColor ?? this.player().color }, (paint) => {
        this.drawColor = paint.choice === 'custom' ? paint.color : undefined
        this.refreshDrawColor()
      })
    })
    color.id = 'map-draw-color'
    this.tools.append(color)
    const kind = this.tool
    if (!kind) {
      this.actions.replaceChildren()
      return
    }
    const buttons = []
    const text = kind === 'pin' ? 'Dotknij mapy, aby wstawić pinezkę.'
      : kind === 'rectangle' ? 'Wskaż dwa przeciwległe narożniki.'
        : 'Wskaż kolejne wierzchołki na mapie.'
    if (kind === 'route' || kind === 'area') {
      buttons.push(button('Zakończ', () => {
        if (!this.map.pm.finishDraw()) this.actionMessage(kind === 'route'
          ? 'Trasa wymaga co najmniej dwóch punktów.' : 'Obszar wymaga co najmniej trzech punktów.')
      }, 'accent'))
      buttons.push(button('Cofnij punkt', () => {
        if (this.vertices === 0) return
        if (this.vertices === 1) { this.startDraw(kind); return }
        // Geoman Free uses this same callback for its built-in Remove last vertex toolbar action.
        const draw = this.map.pm.Draw[geomanShapes[kind]] as { _removeLastVertex?: () => void }
        draw._removeLastVertex?.()
        this.vertices--
      }))
    }
    buttons.push(button('Anuluj', () => { this.cancelDraw(); this.renderTools() }))
    this.actions.replaceChildren(element('span', 'draw-hint', text), ...buttons)
  }

  private actionMessage(message: string) {
    this.alerts.replaceChildren(element('p', 'map-inline-alert', message))
  }

  private created(layer: DrawLayer) {
    const kind = this.tool
    const custom = this.drawColor
    this.drawColor = undefined
    layer.remove()
    this.cancelDraw()
    this.renderTools()
    if (!kind || !this.info) return
    const shape = shapeFrom(layer, kind)
    if (!this.validShape(shape)) return
    const id = uuid()
    const { name, color } = this.player()
    this.enqueue({
      id, mapId: this.info.id, operationId: uuid(), action: 'create', author: name,
      colorChoice: custom === undefined ? 'profile' : 'custom',
      feature: { ...shape, color: custom ?? color, label: '', notePath: null },
    })
  }

  private validShape(shape: Shape) {
    const bounds = this.bounds()
    const points = shape.kind === 'pin' ? [shape.coordinates] : shape.coordinates
    if (!bounds || !points.every((value) => bounds.contains(latLng(value)))) {
      this.actionMessage('Wszystkie punkty muszą mieścić się w granicach mapy.')
      return false
    }
    this.alerts.replaceChildren()
    return true
  }

  private featureColor(feature: Feature) {
    const actor = colorOwner(feature)
    return actor ? this.resolvePlayer(actor).color : feature.color
  }

  private refreshDrawColor() {
    const color = this.drawColor ?? this.player().color
    this.tools.querySelector<HTMLElement>('#map-draw-color')?.style.setProperty('--actor-color', color)
    previewLayerColor(this.drawingLayer, color)
  }

  refreshColors() {
    if (this.drawing) this.refreshDrawColor()
    this.paint()
  }

  private makeLayer(feature: Feature, color: string): DrawLayer {
    const style: L.PathOptions = { color, weight: 3, fillOpacity: 0.2 }
    if (feature.kind === 'pin') return L.marker(latLng(feature.coordinates), {
      icon: icon(color), title: feature.label || shapeNames.pin, alt: feature.label || shapeNames.pin,
    })
    const locations = feature.coordinates.map(latLng)
    if (feature.kind === 'rectangle') return L.rectangle(L.latLngBounds(locations), style)
    if (feature.kind === 'area') return L.polygon(locations, style)
    const route = L.polyline(locations, style)
    return route
  }

  private paint() {
    const mapId = this.info?.id
    if (!mapId) return
    const items = new Map((this.overlay?.features ?? []).map((item) => [item.id, item]))
    for (const { operation, problem } of this.outbox.values()) {
      if (operation.mapId !== mapId || problem) continue
      const current = items.get(operation.id)
      if (operation.action === 'delete') items.delete(operation.id)
      else if (operation.action === 'create' && !current) {
        items.set(operation.id, {
          ...operation.feature, id: operation.id, version: 0, author: operation.author,
          createdAt: '', updatedAt: '', createdBy: this.player(),
          ...nextMapColor(operation.colorChoice, operation.feature.color, current, this.player()),
        })
      } else if (operation.action === 'update' && current?.version === operation.baseVersion) {
        items.set(operation.id, {
          ...current, ...operation.feature, editedBy: this.player(),
          ...nextMapColor(operation.colorChoice, operation.feature.color, current, this.player()),
        })
      }
    }
    for (const [id, record] of this.records) {
      if (id === this.edit?.feature.id) continue
      const item = items.get(id)
      if (!item || this.featureColor(item) !== record.color || JSON.stringify(item) !== JSON.stringify(record.item)) {
        this.layerGroup.removeLayer(record.layer)
        this.records.delete(id)
      }
    }
    for (const [id, item] of items) {
      if (this.records.has(id)) continue
      const color = this.featureColor(item)
      const layer = this.makeLayer(item, color)
      layer.on('add', () => layer.getElement()?.setAttribute('data-feature-id', id))
      layer.addTo(this.layerGroup)
      layer.on('click', () => {
        if (this.tool || this.edit) return
        this.selected = item.id
        this.renderDetails()
      })
      this.records.set(id, { item, layer, color })
    }
    if (!this.edit) this.renderDetails()
    this.renderHistory()
    this.renderStatus()
  }

  private clearSelection() {
    this.cancelEdit()
    this.selected = undefined
    this.details.hidden = true
  }

  private renderDetails() {
    const record = this.selected ? this.records.get(this.selected) : undefined
    this.details.hidden = !record
    if (!record) return
    const { item } = record
    const noteAvailable = item.notePath && this.index().notes.includes(item.notePath)
    const creator = item.createdBy ? this.resolvePlayer(item.createdBy) : undefined
    const editor = item.editedBy ? this.resolvePlayer(item.editedBy) : undefined
    const detailKey = JSON.stringify([item, noteAvailable, creator, editor])
    if (this.details.dataset.feature === detailKey && this.details.querySelector('.feature-summary')) return
    this.details.dataset.feature = detailKey
    const title = element('div', 'feature-summary')
    const name = element('h3', '', item.label || shapeNames[item.kind])
    const author = element('p', 'feature-attribution muted', 'Autor ')
    author.append(playerBadge(creator?.name ?? item.author, creator?.color ?? item.color))
    const close = button('Zamknij', () => this.clearSelection(), 'quiet')
    title.append(element('div'), close)
    title.firstElementChild!.append(name, author)
    if (editor) {
      const edited = element('p', 'feature-attribution muted', 'Ostatnia edycja ')
      edited.append(playerBadge(editor.name, editor.color))
      title.firstElementChild!.append(edited)
    }
    const actions = element('div', 'row wrap')
    if (item.notePath) {
      const link = button('Otwórz notatkę', () => this.openNote(item.notePath!))
      link.disabled = !noteAvailable
      actions.append(link)
    }
    const editing = button('Edytuj', () => this.beginEdit(record), 'accent')
    const remove = button('Usuń', () => {
      if (!this.info || !window.confirm('Usunąć to zaznaczenie z warstwy graczy?')) return
      this.clearSelection()
      this.enqueue({
        mapId: this.info.id, id: item.id, operationId: uuid(), action: 'delete', baseVersion: item.version,
      })
    }, 'danger')
    const pending = [...this.outbox.values()].some(({ operation }) => operation.mapId === this.info?.id && operation.id === item.id)
    editing.disabled = remove.disabled = pending
    actions.append(editing, remove)
    this.details.replaceChildren(title, actions)
  }

  private beginEdit({ item, layer }: { item: Feature; layer: DrawLayer }) {
    this.cancelDraw()
    this.drawing = false
    this.drawColor = undefined
    this.renderTools()
    this.resize()
    const form = element('form', 'feature-edit')
    const label = element('input')
    label.maxLength = 150
    label.value = item.label
    const note = element('select')
    note.replaceChildren(new Option('Bez notatki', ''), ...[...this.index().notes].sort(sortPolish)
      .map((path) => new Option(`${noteName(path)} · ${path}`, path)))
    if (item.notePath && !this.index().notes.includes(item.notePath)) note.add(new Option('Notatka niedostępna', item.notePath))
    note.value = item.notePath ?? ''
    const fields = element('div', 'feature-fields')
    for (const [caption, input] of [['Podpis', label], ['Notatka', note]] as const) {
      const field = element('label', '', caption)
      field.append(input)
      fields.append(field)
    }
    this.edit = { feature: item, layer, moving: false }
    const center = layer instanceof L.Marker ? layer.getLatLng() : layer.getBounds().getCenter()
    this.details.classList.toggle('edit-top', this.map.latLngToContainerPoint(center).y > this.map.getSize().y / 2)
    if (layer instanceof L.Marker) {
      layer.setZIndexOffset(1000)
      layer.dragging?.enable()
    } else {
      layer.bringToFront()
      layer.pm.enable({ snappable: false, allowSelfIntersection: false })
    }
    const actions = element('div', 'row wrap')
    let paint: ColorSelection = { choice: 'keep', color: this.featureColor(item) }
    const changeColor = colorButton('Zmień kolor', paint.color, () => this.pickColor(paint, (selected) => {
      paint = selected
      previewLayerColor(layer, paint.color)
      changeColor.style.setProperty('--actor-color', paint.color)
    }))
    fields.insertBefore(changeColor, fields.lastElementChild)
    const save = element('button', 'accent', 'Zapisz zaznaczenie')
    save.type = 'submit'
    actions.append(save, button('Anuluj', () => {
      this.cancelEdit()
      this.paint()
    }))
    if (!(layer instanceof L.Marker)) {
      const move = button('Przesuń cały kształt', () => {
        if (!this.edit) return
        this.edit.moving = !this.edit.moving
        toggle(move, this.edit.moving)
        if (this.edit.moving) {
          layer.pm.disable()
          layer.pm.enableLayerDrag()
        } else {
          layer.pm.disableLayerDrag()
          layer.pm.enable({ snappable: false, allowSelfIntersection: false })
        }
      })
      toggle(move, false)
      actions.append(move)
    }
    const hint = layer instanceof L.Marker ? 'Przeciągnij pinezkę, aby zmienić jej położenie.'
      : 'Przeciągnij uchwyty, aby zmienić kształt.'
    form.append(element('p', 'muted', hint), fields, actions)
    form.onsubmit = (event) => {
      event.preventDefault()
      if (!this.info) return
      const shape = shapeFrom(layer, item.kind)
      if (!this.validShape(shape)) return
      this.cancelEdit()
      this.enqueue({
        mapId: this.info.id, id: item.id, operationId: uuid(), action: 'update', baseVersion: item.version,
        colorChoice: paint.choice,
        feature: { ...shape, color: paint.color, label: label.value.trim(), notePath: note.value || null },
      })
    }
    this.details.replaceChildren(form)
  }

  private renderHistory() {
    const events = (this.overlay?.history ?? []).map((change) => ({ change, actor: this.resolvePlayer(change.actor) }))
    const key = JSON.stringify(events)
    if (key === this.historyKey) return
    this.historyKey = key
    const list = select(this.root, '#map-history-list')
    list.replaceChildren(...events.map(({ change, actor }) => {
      const item = element('div', 'activity-card')
      item.style.setProperty('--actor-color', actor.color)
      const subject = change.label || shapeNames[change.kind]
      item.append(activityHeading(change, actor, `${actionName[change.action]} · ${subject}`))
      if (change.changes.length) item.append(element('p', 'muted', change.changes.join(' · ')))
      return item
    }))
    if (!events.length) list.append(element('p', 'muted', 'Brak zarejestrowanych zmian.'))
  }

  private cancelEdit() {
    if (!this.edit) return
    const { feature, layer, moving } = this.edit
    if (layer instanceof L.Marker) layer.dragging?.disable()
    else if (moving) layer.pm.disableLayerDrag()
    else layer.pm.disable()
    this.details.classList.remove('edit-top')
    this.layerGroup.removeLayer(layer)
    this.records.delete(feature.id)
    this.edit = undefined
  }

  private collectOperations() {
    for (const key of storedKeys('operation.')) {
      const item = readStorage<Pending>(key)
      if (item && !this.outbox.has(item.operation.operationId)) this.outbox.set(item.operation.operationId, item)
    }
  }

  hasPending() { return this.outbox.size > 0 }

  private enqueue(operation: Operation) {
    this.outbox.set(operation.operationId, { operation })
    writeStorage(operationKey(operation.operationId), { operation })
    this.paint()
    void this.flush()
  }

  private forget(id: string) {
    this.outbox.delete(id)
    writeStorage(operationKey(id), undefined)
  }

  async flush() {
    if (this.sending) return
    this.sending = true
    try {
      for (const [id, entry] of this.outbox) {
        if (entry.problem) continue
        const { operation } = entry
        const prefix = `/api/maps/${operation.mapId}/features`
        const method = { create: 'POST', update: 'PATCH', delete: 'DELETE' }[operation.action]
        const url = operation.action === 'create' ? prefix : `${prefix}/${operation.id}`
        try {
          const overlay = await request<Overlay>(url, method, operation)
          this.forget(id)
          this.networkError = undefined
          this.apply(overlay)
        } catch (error) {
          if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) {
            entry.problem = error.message
            entry.current = error.data.current as Feature | null | undefined
            writeStorage(operationKey(id), entry)
            if (operation.mapId === this.info?.id) void this.poll()
          } else {
            this.networkError = errorMessage(error)
            break
          }
        }
      }
    } finally {
      this.sending = false
      this.paint()
    }
  }

  private renderStatus() {
    const pending = [...this.outbox.values()].filter(({ operation }) => operation.mapId === this.info?.id)
    const errors = pending.filter(({ problem }) => problem)
    this.status.textContent = this.networkError || (errors.length ? 'Zmiany wymagają uwagi'
      : pending.length ? `Oczekuje na zapis (${pending.length})` : this.overlay ? 'Warstwa zsynchronizowana' : 'Wczytywanie…')
    this.status.dataset.tone = errors.length || this.networkError ? 'warning' : pending.length ? 'pending' : 'ok'
    const panel = select(this.root, '#map-conflicts')
    const key = JSON.stringify(errors)
    if (panel.dataset.key === key) return
    panel.dataset.key = key
    panel.hidden = !errors.length
    panel.replaceChildren(...errors.map(({ operation, problem, current }) => {
      const item = element('div', 'map-conflict')
      const subject = operation.action === 'delete' ? 'Usunięcie zaznaczenia' : operation.feature.label || shapeNames[operation.feature.kind]
      item.append(element('strong', '', subject), element('p', 'muted', problem))
      const actions = element('div', 'row wrap')
      const decline = button('Odrzuć zmianę lokalną', () => {
        this.forget(operation.operationId)
        this.paint()
      })
      if (current && operation.action !== 'create') {
        actions.append(button('Ponów na aktualnej wersji', () => {
          const actual = this.overlay?.features.find(({ id }) => id === operation.id) ?? current
          if (!window.confirm('Zastosować lokalną zmianę do nowszej wersji zaznaczenia?')) return
          this.forget(operation.operationId)
          this.enqueue({ ...operation, operationId: uuid(), baseVersion: actual.version })
        }, 'accent'))
      }
      actions.append(decline)
      item.append(actions)
      return item
    }))
  }
}
