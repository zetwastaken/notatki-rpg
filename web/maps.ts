import L from 'leaflet'
import '@geoman-io/leaflet-geoman-free'
import 'leaflet/dist/leaflet.css'
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css'
import { colorOwner, nextMapColor } from '../shared/map-colors.mjs'
import { featureLayerId, playerLayerId, shapeNames } from '../shared/map-layers.mjs'
import {
  ApiError, button, element, errorMessage, noteName, readStorage, Reader, request,
  select, sortPolish, storedKeys, toggle, uuid, writeStorage,
} from './common'
import { actionName, activityHeading, playerBadge } from './activity'
import { mapColorDialog, type ColorSelection } from './colors'
import { mobileSidebar } from './sidebar'
import { MapLayerPanel } from './map-layer-panel'
import { iconName, markerGlyph, markerPicker } from './map-markers'
import { LiveMap } from './live-map'
import type { ShareTarget } from './share-links'
import type { Feature, FeatureInput, MapInfo, NoteIndex, Operation, Overlay, Player, Point, Shape } from './types'

const drawKinds = Object.keys(shapeNames) as Shape['kind'][]
const geomanShapes = { pin: 'Marker', route: 'Line', area: 'Polygon', rectangle: 'Rectangle', text: 'Marker' } as const
const operationKey = (id: string) => 'operation.' + id
type Pending = { operation: Operation; problem?: string; current?: Feature | null; layerMissing?: boolean }
type Edit = { feature: Feature; layer: DrawLayer; moving: boolean; moveButton: HTMLButtonElement; moveBack: HTMLButtonElement }
type DrawLayer = L.Marker | L.Polyline | L.Polygon | L.Rectangle
const point = (latLng: L.LatLng): Point => [Number(latLng.lng.toFixed(5)), Number(latLng.lat.toFixed(5))]
const latLng = (value: Point): L.LatLngTuple => [value[1], value[0]]

function icon(color: string, id = 'classic') {
  const pin = element('span', 'map-pin')
  pin.append(markerGlyph(id))
  pin.style.setProperty('--pin-color', color)
  return L.divIcon({ html: pin, className: 'atlas-pin', iconSize: [44, 44], iconAnchor: [22, 34] })
}

function textIcon(color: string, label: string) {
  const text = element('span', 'map-text-marker', label)
  text.style.setProperty('--pin-color', color)
  return L.divIcon({ html: text, className: 'atlas-text', iconSize: [44, 44], iconAnchor: [22, 22] })
}

function featureTitle(feature: Feature) {
  return feature.label || (feature.notePath ? noteName(feature.notePath) : '')
}

function showFeatureLabel(layer: DrawLayer, feature: Feature, pane: string, open: () => void) {
  const title = featureTitle(feature)
  if (!title || feature.kind === 'text') return
  const offset = feature.kind === 'pin' ? -29 : feature.kind === 'route' ? -4 : 0
  const label = element('button')
  label.type = 'button'
  label.append(element('span', '', title))
  label.setAttribute('aria-controls', 'feature-panel')
  label.addEventListener('click', (event) => {
    if (event.detail !== 0) return
    event.stopPropagation()
    open()
  })
  layer.bindTooltip(label, {
    permanent: true, interactive: true, className: 'map-feature-label', opacity: 1, pane,
    direction: offset ? 'top' : 'center', offset: L.point(0, offset),
  })
  layer.on('tooltipopen', ({ tooltip }) => tooltip.getElement()?.removeAttribute('role'))
  if (layer instanceof L.Polyline) {
    layer.on('pm:change', () => layer.getTooltip()?.setLatLng(layer.getCenter()))
  }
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
  if (layer instanceof L.Marker) layer.getElement()?.querySelector<HTMLElement>('.map-pin, .map-text-marker')?.style.setProperty('--pin-color', color)
  else layer?.setStyle({ color, fillColor: color })
}

function shapeFrom(layer: DrawLayer, kind: Shape['kind']): Shape {
  if ((kind === 'pin' || kind === 'text') && layer instanceof L.Marker) return { kind, coordinates: point(layer.getLatLng()) }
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
  private showList: ReturnType<typeof mobileSidebar>
  private list: HTMLElement
  private details: HTMLElement
  private tools: HTMLElement
  private actions: HTMLElement
  private status: HTMLElement
  private warning: HTMLElement
  private alerts: HTMLElement
  private draw: HTMLButtonElement
  private labelPane: HTMLElement
  private readonly layerPanel: MapLayerPanel
  private readonly featurePane: HTMLElement
  private readonly panes = new Map<string, { root: HTMLElement; path: string; markers: string; labels: string }>()
  private readonly pickIcon: ReturnType<typeof markerPicker>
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
  private drawLayerId?: string
  private drawIcon = 'classic'
  private selected?: string
  private edit?: Edit
  private suppressClick = 0
  private multiTouch = false
  private needsFit = false
  private sharedFeature?: { map: string; feature: string }
  private readonly live: LiveMap

  constructor(
    private root: HTMLElement, private player: () => Player, private resolvePlayer: (player: Player) => Player,
    private index: () => NoteIndex,
    private openNote: (path: string) => void,
    private share: (target: ShareTarget) => void,
    showMaps: () => void,
  ) {
    this.mapElement = select(root, '#map-canvas')
    this.showList = mobileSidebar(root, 'maps')
    this.list = select(root, '#map-list')
    this.details = select(root, '#feature-panel')
    this.tools = select(root, '#draw-tools')
    this.actions = select(root, '#draw-actions')
    this.status = select(root, '#map-status')
    this.warning = select(root, '#image-warning')
    this.alerts = select(root, '#map-alerts')
    this.draw = select(root, '#map-draw')
    this.pickColor = mapColorDialog(root, () => this.player().color)
    this.pickIcon = markerPicker(root)
    this.layerPanel = new MapLayerPanel(root, () => {
      if (!this.tool) this.renderTools()
      this.paint()
    }, (id) => this.canHide(id), (overlay) => this.apply(overlay), () => this.poll())
    const textDialog = select<HTMLDialogElement>(root, '#map-text-dialog')
    select(textDialog, '#map-text-cancel').onclick = () => textDialog.close()
    const motion = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.map = L.map(this.mapElement, {
      crs: L.CRS.Simple, zoomControl: false, attributionControl: false, zoomSnap: 0.25, zoomDelta: 0.5,
      minZoom: -10, maxZoom: 5, zoomAnimation: motion, fadeAnimation: motion, markerZoomAnimation: motion,
    })
    this.labelPane = this.map.getPane('tooltipPane')!
    this.featurePane = this.map.createPane('map-features')
    this.featurePane.style.zIndex = '450'
    this.layerGroup.addTo(this.map)
    this.map.setView([0, 0], 0)
    this.map.pm.setLang('pl')
    this.map.pm.setGlobalOptions({ snappable: false, allowSelfIntersection: false })
    this.live = new LiveMap(root, this.map, () => this.info, () => this.prepareLive(), (id, view, automatic) => {
      const info = this.configs.find((map) => map.id === id)
      if (automatic && (root.hidden || this.edit || this.tool || root.querySelector('dialog[open]'))) return false
      if (!info || !this.prepareLive()) return false
      showMaps()
      this.open(info)
      this.resize()
      if (view) this.map.fitBounds(view.map(latLng), { animate: false, padding: [12, 12] })
      return true
    })
    this.map.on('pm:create', ({ layer }) => this.created(layer as DrawLayer))
    this.map.on('click', ({ latlng }: L.LeafletMouseEvent) => {
      if (this.edit?.moving) this.moveTo(latlng)
    })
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
    root.addEventListener('keydown', (event) => this.shortcuts(event))
    this.draw.addEventListener('click', () => {
      this.layerPanel.close()
      if (this.tool) this.dismissDraw()
      else {
        this.mode(!this.drawing)
        if (this.drawing) this.draw.focus({ preventScroll: true })
      }
    })
    document.addEventListener('click', (event) => {
      if (this.drawing && !this.tool && !(event.target as Element).closest('.map-actions, dialog')) this.mode(false)
    })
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

  openShared(target: { map: string; feature: string }) {
    this.sharedFeature = target
  }

  private prepareLive() {
    if ((this.edit || this.tool) && !window.confirm('Zakończyć bieżącą edycję mapy i przejść do pokazu?')) return false
    this.mode(false)
    this.clearSelection()
    this.layerPanel.close()
    return true
  }

  setMaps(configs: MapInfo[]) {
    if (this.configs === configs) {
      if (this.imageVersion === undefined && this.info) this.updateImage()
      return
    }
    this.configs = configs
    const sharedMap = configs.find(({ id }) => id === this.sharedFeature?.map)
    if (this.sharedFeature && !sharedMap) {
      this.sharedFeature = undefined
      this.actionMessage('Mapa z linku jest już niedostępna.')
    }
    const chosen = sharedMap ?? configs.find((map) => map.id === (this.info?.id ?? readStorage('last-map'))) ?? configs[0]
    if (!chosen) return
    if (chosen.id !== this.info?.id) this.open(chosen)
    else {
      this.info = chosen
      this.updateImage()
    }
    this.live.mapListReady()
  }

  private open(info: MapInfo) {
    this.showList(false)
    if (info.id === this.info?.id) return
    if (this.sharedFeature?.map !== info.id) this.sharedFeature = undefined
    this.mode(false)
    this.clearSelection()
    this.layerGroup.clearLayers()
    this.records.clear()
    this.info = info
    this.layerPanel.setMap(info.id)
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
    this.live.mapChanged()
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
    const layersChanged = this.overlay?.layerRevision !== overlay.layerRevision
    this.overlay = overlay
    this.layerPanel.apply(overlay)
    if (layersChanged && !this.tool && !this.edit) this.renderTools()
    this.paint()
    if (this.sharedFeature?.map === overlay.mapId) {
      const id = this.sharedFeature.feature
      this.sharedFeature = undefined
      this.revealSharedFeature(id)
    }
  }

  private revealSharedFeature(id: string) {
    if (this.tool || this.edit) return
    const record = this.records.get(id)
    if (!record) {
      this.actionMessage('Zaznaczenie z linku jest już niedostępne.')
      return
    }
    this.layerPanel.reveal(featureLayerId(record.item))
    this.selectFeature(id)
    if (!this.mapElement.clientHeight) return
    this.resize()
    const { layer } = record
    const bounds = layer instanceof L.Marker ? L.latLngBounds([layer.getLatLng()]) : layer.getBounds()
    this.map.fitBounds(bounds, {
      maxZoom: Math.max(0, this.map.getZoom()), animate: false,
      paddingTopLeft: [16, 16], paddingBottomRight: [16, Math.min(this.details.offsetHeight + 16, this.mapElement.clientHeight * 0.6)],
    })
  }

  private canHide(id: string) {
    if (this.drawLayerId === id && this.tool) {
      if (!window.confirm('Ukryć warstwę i anulować bieżące rysowanie?')) return false
      this.mode(false)
    }
    const record = this.selected && this.records.get(this.selected)
    if (record && featureLayerId(record.item) === id) {
      if (this.edit && !window.confirm('Ukryć warstwę i anulować bieżącą edycję?')) return false
      this.clearSelection()
    }
    return true
  }

  private mode(draw: boolean) {
    this.cancelDraw()
    if (draw) {
      this.clearSelection()
    } else this.drawColor = undefined
    this.drawing = draw
    this.renderTools()
  }

  private startDraw(kind: Shape['kind']) {
    if (!this.info) return
    this.cancelDraw()
    this.clearSelection()
    this.alerts.replaceChildren()
    this.layerPanel.close()
    const target = this.layerPanel.active.id
    if (!this.layerPanel.isVisible(target)) this.layerPanel.use(target)
    this.drawLayerId = target
    this.drawIcon = 'classic'
    this.tool = kind
    const color = this.drawColor ?? this.player().color
    this.map.doubleClickZoom.disable()
    this.enableDraw(kind, color)
    this.renderTools()
    this.mapElement.focus({ preventScroll: true })
  }

  private enableDraw(kind: Shape['kind'], color: string) {
    this.map.pm.enableDraw(geomanShapes[kind], {
      continueDrawing: false, tooltips: false, snappable: false, cursorMarker: false,
      allowSelfIntersection: false, pathOptions: { color, weight: 3, fillOpacity: 0.2 },
      templineStyle: { color, weight: 3 }, hintlineStyle: { color, dashArray: '5 5' },
      markerStyle: { icon: icon(color, this.drawIcon), draggable: false },
    })
  }

  private cancelDraw() {
    this.map.pm.disableDraw()
    this.map.doubleClickZoom.enable()
    this.tool = undefined
    this.drawLayerId = undefined
    this.drawingLayer = undefined
    this.vertices = 0
  }

  private renderTools() {
    this.draw.textContent = this.tool ? 'Anuluj' : '＋ Dodaj'
    this.draw.classList.toggle('accent', !this.tool)
    this.draw.setAttribute('aria-expanded', String(this.drawing && !this.tool))
    this.mapElement.classList.toggle('draw-active', Boolean(this.tool))
    this.labelsInert(Boolean(this.tool || this.edit))
    this.tools.hidden = !this.drawing || Boolean(this.tool)
    this.actions.hidden = !this.tool
    this.tools.replaceChildren(...drawKinds.map((kind, index) => {
      const control = button(shapeNames[kind], () => this.startDraw(kind))
      const icon = element('span', 'shape-icon', { pin: '•', route: '⟋', area: '◇', rectangle: '▭', text: 'Aa' }[kind])
      icon.setAttribute('aria-hidden', 'true')
      control.prepend(icon)
      control.title = `${shapeNames[kind]} (${index + 1})`
      control.setAttribute('aria-keyshortcuts', String(index + 1))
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
    this.tools.append(element('span', 'map-draw-layer muted', this.layerPanel.active.name), color)
    const kind = this.tool
    if (!kind) {
      this.actions.replaceChildren()
      return
    }
    const buttons = []
    const text = kind === 'pin' ? 'Wskaż miejsce na mapie, aby wstawić pinezkę.'
      : kind === 'text' ? 'Wskaż miejsce na napis.'
        : kind === 'rectangle' ? 'Wskaż dwa przeciwległe narożniki.'
        : 'Wskaż kolejne wierzchołki na mapie.'
    if (kind === 'route' || kind === 'area') {
      const finish = button('Zakończ', () => this.finishDraw(kind), 'accent')
      finish.title = 'Zakończ (Enter)'
      finish.setAttribute('aria-keyshortcuts', 'Enter')
      const undo = button('Cofnij punkt', () => this.undoVertex(kind))
      undo.title = 'Cofnij punkt (Backspace)'
      undo.setAttribute('aria-keyshortcuts', 'Backspace')
      buttons.push(finish, undo)
    }
    const hint = element('span', 'draw-hint', ' · ' + text)
    const name = this.layerPanel.layers.find(({ id }) => id === this.drawLayerId)?.name
    hint.prepend(element('strong', '', name ? `${shapeNames[kind]} · ${name}` : shapeNames[kind]))
    if (kind === 'pin') {
      buttons.push(this.iconButton(this.drawIcon, (id) => {
        this.drawIcon = id
        this.map.pm.disableDraw()
        this.enableDraw('pin', this.drawColor ?? this.player().color)
        this.renderTools()
        this.actions.querySelector('button')?.focus({ preventScroll: true })
      }))
    }
    this.actions.replaceChildren(hint, ...buttons)
  }

  private finishDraw(kind: 'route' | 'area') {
    if (!this.map.pm.finishDraw()) this.actionMessage(kind === 'route'
      ? 'Trasa wymaga co najmniej dwóch punktów.' : 'Obszar wymaga co najmniej trzech punktów.')
  }

  private undoVertex(kind: 'route' | 'area') {
    if (this.vertices === 0) return
    if (this.vertices === 1) { this.startDraw(kind); return }
    // Geoman Free uses this callback for its built-in Remove last vertex action.
    const draw = this.map.pm.Draw[geomanShapes[kind]] as { _removeLastVertex?: () => void }
    draw._removeLastVertex?.()
    this.vertices--
  }

  private dismissDraw() {
    this.mode(false)
    this.alerts.replaceChildren()
    this.draw.focus({ preventScroll: true })
  }

  private shortcuts(event: KeyboardEvent) {
    if (this.live.presenting || event.defaultPrevented || event.isComposing || (event.target as Element).closest('dialog[open]')) return
    if (this.edit && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (!event.repeat) this.details.querySelector('form')?.requestSubmit()
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
    if (event.key === 'Escape') {
      if (!this.layerPanel.panel.hidden) this.layerPanel.close(true)
      else if (this.tool) this.dismissDraw()
      else if (this.edit?.moving) this.setMoveMode(false)
      else if (this.edit) this.dismissEdit()
      else if (this.drawing) {
        this.mode(false)
        this.draw.focus({ preventScroll: true })
      } else if (this.selected) this.clearSelection(true)
      else return
    } else if (event.target === this.mapElement && event.key === '0') {
      this.fit()
    } else if (event.target === this.mapElement && !this.edit) {
      const kind = /^[1-5]$/u.test(event.key) ? drawKinds[Number(event.key) - 1] : undefined
      if (kind) {
        if (!this.drawing) this.mode(true)
        if (this.tool !== kind) this.startDraw(kind)
      } else if (this.tool === 'route' || this.tool === 'area') {
        if (event.key === 'Enter') this.finishDraw(this.tool)
        else if (event.key === 'Backspace') this.undoVertex(this.tool)
        else return
      } else return
    } else return
    event.preventDefault()
  }

  private actionMessage(message: string) {
    this.alerts.replaceChildren(element('p', 'map-inline-alert', message))
  }

  private created(layer: DrawLayer) {
    const kind = this.tool
    const layerId = this.drawLayerId ?? playerLayerId
    const iconId = this.drawIcon
    const custom = this.drawColor
    this.drawColor = undefined
    layer.remove()
    this.cancelDraw()
    this.drawing = false
    this.renderTools()
    if (!kind || !this.info) return
    const shape = shapeFrom(layer, kind)
    if (!this.validShape(shape)) return
    const mapId = this.info.id
    const id = uuid()
    const { name, color } = this.player()
    const save = (label: string) => this.enqueue({
      id, mapId, operationId: uuid(), action: 'create', author: name,
      colorChoice: custom === undefined ? 'profile' : 'custom',
      feature: { ...shape, color: custom ?? color, label, notePath: null, layerId, ...(kind === 'pin' ? { iconId } : {}) },
    })
    if (kind !== 'text') { save(''); return }
    const dialog = select<HTMLDialogElement>(this.root, '#map-text-dialog')
    const form = select<HTMLFormElement>(dialog, 'form')
    const input = select<HTMLInputElement>(form, 'input')
    input.value = ''
    form.onsubmit = (event) => {
      event.preventDefault()
      if (!input.value.trim()) return
      save(input.value.trim())
      dialog.close()
    }
    dialog.showModal()
    input.focus()
  }

  private validShape(shape: Shape) {
    const bounds = this.bounds()
    const points = shape.kind === 'pin' || shape.kind === 'text' ? [shape.coordinates] : shape.coordinates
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

  private iconButton(current: string, choose: (id: string) => void) {
    const control = button(`Ikona · ${iconName(current)}`, () => this.pickIcon(current, choose), 'map-icon-trigger')
    control.prepend(markerGlyph(current))
    control.setAttribute('aria-haspopup', 'dialog')
    return control
  }

  private labelsInert(inert: boolean) {
    this.labelPane.inert = inert
    for (const pane of this.panes.values()) this.map.getPane(pane.labels)!.inert = inert
  }

  refreshColors() {
    if (this.drawing) this.refreshDrawColor()
    this.paint()
  }

  private layerPanes(id: string) {
    let pane = this.panes.get(id)
    if (!pane) {
      const prefix = `map-layer-${id}`
      pane = { root: this.map.createPane(prefix, this.featurePane), path: prefix + '-path',
        markers: prefix + '-markers', labels: prefix + '-labels' }
      this.map.createPane(pane.path, pane.root).style.zIndex = '1'
      this.map.createPane(pane.markers, pane.root).style.zIndex = '2'
      this.map.createPane(pane.labels, pane.root).style.zIndex = '3'
      this.panes.set(id, pane)
    }
    return pane
  }

  private makeLayer(feature: Feature, color: string, panes: ReturnType<MapsView['layerPanes']>): DrawLayer {
    const style: L.PathOptions = { color, weight: 3, fillOpacity: 0.2, pane: panes.path }
    if (feature.kind === 'pin' || feature.kind === 'text') {
      const title = featureTitle(feature) || shapeNames[feature.kind]
      return L.marker(latLng(feature.coordinates), {
        icon: feature.kind === 'text' ? textIcon(color, feature.label) : icon(color, feature.iconId),
        title, alt: title, pane: panes.markers,
      })
    }
    const locations = feature.coordinates.map(latLng)
    if (feature.kind === 'rectangle') return L.rectangle(L.latLngBounds(locations), style)
    if (feature.kind === 'area') return L.polygon(locations, style)
    const route = L.polyline(locations, style)
    return route
  }

  private paint() {
    const mapId = this.info?.id
    if (!mapId) return
    for (const pane of this.panes.values()) pane.root.hidden = true
    const layers = this.layerPanel.layers
    const layerIds = new Set(layers.map(({ id }) => id))
    layers.forEach(({ id }, index) => {
      const { root } = this.layerPanes(id)
      root.style.zIndex = String(layers.length - index)
      root.hidden = !this.layerPanel.isVisible(id)
    })
    this.labelsInert(Boolean(this.tool || this.edit))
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
      if (!item || !layerIds.has(featureLayerId(item)) || this.featureColor(item) !== record.color || JSON.stringify(item) !== JSON.stringify(record.item)) {
        this.layerGroup.removeLayer(record.layer)
        this.records.delete(id)
      }
    }
    for (const [id, item] of items) {
      if (this.records.has(id) || !layerIds.has(featureLayerId(item))) continue
      const color = this.featureColor(item)
      const panes = this.layerPanes(featureLayerId(item))
      const layer = this.makeLayer(item, color, panes)
      showFeatureLabel(layer, item, panes.labels, () => this.selectFeature(id))
      layer.on('add', () => layer.getElement()?.setAttribute('data-feature-id', id))
      layer.addTo(this.layerGroup)
      layer.getElement()?.setAttribute('data-feature-id', id)
      layer.on('click', () => this.selectFeature(id))
      this.records.set(id, { item, layer, color })
    }
    if (!this.edit) this.renderDetails()
    this.renderHistory()
    this.renderStatus()
  }

  private selectFeature(id: string) {
    if (this.live.presenting || this.tool || this.edit) return
    this.layerPanel.close()
    this.selected = id
    this.renderDetails()
    this.details.querySelector('h3')?.focus({ preventScroll: true })
  }

  private clearSelection(restoreFocus = false) {
    const record = this.selected ? this.records.get(this.selected) : undefined
    this.cancelEdit()
    this.selected = undefined
    this.details.hidden = true
    if (restoreFocus) {
      const target = record?.layer.getTooltip()?.getElement()?.querySelector('button')
      const control = target?.isConnected ? target : this.mapElement
      control.focus({ preventScroll: true })
    }
  }

  private renderDetails() {
    const record = this.selected ? this.records.get(this.selected) : undefined
    if (!record || !this.layerPanel.isVisible(featureLayerId(record.item))) {
      this.selected = undefined
      this.details.hidden = true
      return
    }
    this.details.hidden = false
    const { item } = record
    const noteAvailable = item.notePath && this.index().notes.includes(item.notePath)
    const creator = item.createdBy ? this.resolvePlayer(item.createdBy) : undefined
    const editor = item.editedBy ? this.resolvePlayer(item.editedBy) : undefined
    const layerName = this.layerPanel.layers.find(({ id }) => id === featureLayerId(item))?.name
    const detailKey = JSON.stringify([item, noteAvailable, creator, editor, layerName])
    if (this.details.dataset.feature === detailKey && this.details.querySelector('.feature-summary')) return
    this.details.dataset.feature = detailKey
    const title = element('div', 'feature-summary')
    const name = element('h3', '', featureTitle(item) || shapeNames[item.kind])
    name.tabIndex = -1
    const author = element('p', 'feature-attribution muted', 'Autor ')
    author.append(playerBadge(creator?.name ?? item.author, creator?.color ?? item.color))
    const close = button('×', () => this.clearSelection(true), 'quiet feature-close')
    close.setAttribute('aria-label', 'Zamknij szczegóły')
    title.append(element('div'), close)
    title.firstElementChild!.append(name, author)
    if (layerName) title.firstElementChild!.append(element('p', 'muted', layerName))
    if (editor) {
      const edited = element('p', 'feature-attribution muted', 'Ostatnia edycja ')
      edited.append(playerBadge(editor.name, editor.color))
      title.firstElementChild!.append(edited)
    }
    const actions = element('div', 'row wrap feature-quick')
    if (item.notePath) {
      const link = button('Otwórz notatkę', () => this.openNote(item.notePath!), 'accent')
      link.disabled = !noteAvailable
      actions.append(link)
    }
    const editing = button('Edytuj', () => this.beginEdit(record), noteAvailable ? '' : 'accent')
    const remove = button('Usuń', () => {
      if (!this.info || !window.confirm('Usunąć to zaznaczenie?')) return
      this.clearSelection()
      this.enqueue({
        mapId: this.info.id, id: item.id, operationId: uuid(), action: 'delete', baseVersion: item.version,
      })
    }, 'danger')
    const pending = [...this.outbox.values()].some(({ operation }) => operation.mapId === this.info?.id && operation.id === item.id)
    editing.disabled = remove.disabled = pending
    const more = element('details', 'more-actions')
    const summary = element('summary')
    const dots = element('span', '', '⋯')
    dots.setAttribute('aria-hidden', 'true')
    summary.append(dots, element('span', 'sr-only', 'Więcej opcji zaznaczenia'))
    const list = element('div', 'action-list')
    const copy = button('Kopiuj link', () => {
      if (this.info) this.share({ map: this.info.id, feature: item.id })
    })
    copy.disabled = item.version === 0
    list.append(copy, remove)
    more.append(summary, list)
    actions.append(editing, more)
    this.details.replaceChildren(title)
    if (item.description) this.details.append(element('p', 'map-feature-description', item.description))
    this.details.append(actions)
  }

  private beginEdit({ item, layer }: { item: Feature; layer: DrawLayer }) {
    this.layerPanel.close()
    this.cancelDraw()
    this.drawing = false
    this.drawColor = undefined
    this.renderTools()
    this.resize()
    const form = element('form', 'feature-edit')
    const label = element('input')
    label.maxLength = 150
    label.value = item.label
    label.required = item.kind === 'text'
    const description = element('textarea')
    description.maxLength = 2000
    description.rows = 3
    description.value = item.description ?? ''
    const target = this.layerSelect(featureLayerId(item))
    const note = element('select')
    note.replaceChildren(new Option('Bez notatki', ''), ...[...this.index().notes].sort(sortPolish)
      .map((path) => new Option(`${noteName(path)} · ${path}`, path)))
    if (item.notePath && !this.index().notes.includes(item.notePath)) note.add(new Option('Notatka niedostępna', item.notePath))
    note.value = item.notePath ?? ''
    const fields = element('div', 'feature-fields')
    for (const [caption, input] of [[item.kind === 'text' ? 'Napis' : 'Podpis', label], ['Warstwa', target], ['Opis', description], ['Notatka', note]] as const) {
      const field = element('label', '', caption)
      field.append(input)
      fields.append(field)
    }
    const move = button(layer instanceof L.Marker ? 'Przenieś' : 'Przesuń cały kształt', () => this.setMoveMode(!this.edit?.moving))
    const moveBack = button('Wróć do edycji', () => this.setMoveMode(false), 'move-back')
    moveBack.hidden = true
    toggle(move, false)
    this.edit = { feature: item, layer, moving: false, moveButton: move, moveBack }
    this.draw.disabled = true
    this.labelsInert(true)
    const center = layer instanceof L.Marker ? layer.getLatLng() : layer.getBounds().getCenter()
    const pointOnScreen = this.map.latLngToContainerPoint(center)
    const size = this.map.getSize()
    this.details.classList.toggle('edit-top', pointOnScreen.y > size.y / 2)
    this.details.classList.toggle('edit-left', pointOnScreen.x > size.x / 2)
    if (layer instanceof L.Marker) {
      layer.setZIndexOffset(1000)
      layer.dragging?.enable()
    } else {
      layer.bringToFront()
      layer.pm.enable({ snappable: false, allowSelfIntersection: false })
    }
    const actions = element('div', 'row wrap')
    let paint: ColorSelection = { choice: 'keep', color: this.featureColor(item) }
    let iconId = item.iconId ?? 'classic'
    const changeColor = colorButton('Zmień kolor', paint.color, () => this.pickColor(paint, (selected) => {
      paint = selected
      previewLayerColor(layer, paint.color)
      changeColor.style.setProperty('--actor-color', paint.color)
    }))
    fields.insertBefore(changeColor, fields.lastElementChild)
    if (item.kind === 'pin' && layer instanceof L.Marker) {
      const changeIcon = this.iconButton(iconId, (id) => {
        iconId = id
        layer.setIcon(icon(paint.color, id))
        layer.dragging?.enable()
        changeIcon.replaceChildren(markerGlyph(id), document.createTextNode(`Ikona · ${iconName(id)}`))
        changeIcon.focus({ preventScroll: true })
      })
      fields.insertBefore(changeIcon, fields.lastElementChild)
    }
    const save = element('button', 'accent', 'Zapisz zaznaczenie')
    save.type = 'submit'
    save.title = 'Zapisz zaznaczenie (Ctrl/⌘+S)'
    save.setAttribute('aria-keyshortcuts', 'Control+S Meta+S')
    actions.append(save, button('Anuluj', () => this.dismissEdit()), move)
    const hint = layer instanceof L.Marker ? 'Przeciągnij pinezkę, aby zmienić jej położenie.'
      : 'Przeciągnij uchwyty, aby zmienić kształt.'
    const instructions = element('p', 'muted', hint)
    instructions.tabIndex = -1
    form.append(instructions, fields, actions, moveBack)
    form.onsubmit = (event) => {
      event.preventDefault()
      if (!this.info || (item.kind === 'text' && !label.value.trim())) return
      const shape = shapeFrom(layer, item.kind)
      if (!this.validShape(shape)) return
      this.cancelEdit()
      this.enqueue({
        mapId: this.info.id, id: item.id, operationId: uuid(), action: 'update', baseVersion: item.version,
        colorChoice: paint.choice,
        feature: { ...shape, color: paint.color, label: label.value.trim(), notePath: note.value || null,
          layerId: target.value, description: description.value, ...(item.kind === 'pin' ? { iconId } : {}) },
      })
    }
    this.details.replaceChildren(form)
    instructions.focus({ preventScroll: true })
  }

  private layerSelect(current?: string) {
    const select = element('select')
    select.replaceChildren(...this.layerPanel.layers.map(({ id, name }) => new Option(name, id)))
    select.value = current && this.layerPanel.layers.some(({ id }) => id === current) ? current : this.layerPanel.active.id
    return select
  }

  private setMoveMode(moving: boolean) {
    if (!this.edit) return
    const { layer, moveButton, moveBack } = this.edit
    this.edit.moving = moving
    toggle(moveButton, moving)
    this.details.classList.toggle('picking-location', moving)
    this.mapElement.classList.toggle('picking-location', moving)
    moveBack.hidden = !moving
    if (layer instanceof L.Polyline) {
      if (moving) {
        layer.pm.disable()
        layer.pm.enableLayerDrag()
      } else {
        layer.pm.disableLayerDrag()
        layer.pm.enable({ snappable: false, allowSelfIntersection: false })
      }
    }
    if (moving) this.actionMessage(layer instanceof L.Marker
      ? 'Wskaż nowe miejsce pinezki na mapie.' : 'Wskaż na mapie nowe miejsce środka kształtu.')
    else this.alerts.replaceChildren()
    const control = moving ? moveBack : moveButton
    control.focus({ preventScroll: true })
  }

  private moveTo(target: L.LatLng) {
    if (!this.edit) return
    const { layer, feature } = this.edit
    if (layer instanceof L.Marker) {
      if (!this.validShape({ kind: 'pin', coordinates: point(target) })) return
      layer.setLatLng(target)
    } else {
      const shape = shapeFrom(layer, feature.kind)
      if (shape.kind === 'pin' || shape.kind === 'text') return
      const center = layer.getBounds().getCenter()
      const coordinates = shape.coordinates.map(([x, y]): Point => [
        x + target.lng - center.lng, y + target.lat - center.lat,
      ])
      if (!this.validShape({ ...shape, coordinates })) return
      const locations = coordinates.map(latLng)
      if (layer instanceof L.Rectangle) layer.setBounds(L.latLngBounds(locations))
      else layer.setLatLngs(locations)
      layer.getTooltip()?.setLatLng(layer.getCenter())
    }
    this.setMoveMode(false)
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
    this.details.classList.remove('edit-top', 'edit-left', 'picking-location')
    this.mapElement.classList.remove('picking-location')
    this.layerGroup.removeLayer(layer)
    this.records.delete(feature.id)
    this.edit = undefined
    this.draw.disabled = false
    this.labelsInert(Boolean(this.tool))
  }

  private dismissEdit() {
    this.cancelEdit()
    this.alerts.replaceChildren()
    this.paint()
    this.details.querySelector('h3')?.focus({ preventScroll: true })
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
            entry.layerMissing = error.data.layerMissing === true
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
    const key = JSON.stringify([errors, this.layerPanel.layers])
    if (panel.dataset.key === key) return
    panel.dataset.key = key
    panel.hidden = !errors.length
    panel.replaceChildren(...errors.map(({ operation, problem, current, layerMissing }) => {
      const item = element('div', 'map-conflict')
      const subject = operation.action === 'delete' ? 'Usunięcie zaznaczenia' : operation.feature.label || shapeNames[operation.feature.kind]
      item.append(element('strong', '', subject), element('p', 'muted', problem))
      const actions = element('div', 'row wrap')
      const decline = button('Odrzuć zmianę lokalną', () => {
        this.forget(operation.operationId)
        this.paint()
      })
      const lostLayer = operation.action !== 'delete' && (layerMissing
        || !this.layerPanel.layers.some(({ id }) => id === featureLayerId(operation.feature)))
      if (operation.action !== 'delete' && lostLayer && (operation.action === 'create' || current)) {
        const target = this.layerSelect()
        const field = element('label', '', 'Nowa warstwa')
        field.append(target)
        item.append(field)
        actions.append(button('Zapisz w tej warstwie', () => {
          const actual = this.overlay?.features.find(({ id }) => id === operation.id) ?? current
          if (operation.action === 'update' && !actual) return
          if (operation.action === 'update' && !window.confirm('Zastosować lokalną zmianę do nowszej wersji zaznaczenia?')) return
          const feature = { ...operation.feature, layerId: target.value }
          this.forget(operation.operationId)
          this.enqueue(operation.action === 'create' ? { ...operation, feature, operationId: uuid() }
            : { ...operation, feature, operationId: uuid(), baseVersion: actual!.version })
        }, 'accent'))
      } else if (current && operation.action !== 'create') {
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
