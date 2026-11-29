import { playerLayer, playerLayerId } from '../shared/map-layers.mjs'
import { ApiError, button, element, errorMessage, readStorage, request, select, uuid, writeStorage } from './common'
import type { LayerChange, MapLayer, Overlay } from './types'

type View = { active: string; hidden: string[] }

export class MapLayerPanel {
  readonly panel: HTMLElement
  private readonly control: HTMLButtonElement
  private readonly list: HTMLElement
  private readonly problem: HTMLElement
  private readonly form: HTMLFormElement
  private readonly input: HTMLInputElement
  private readonly add: HTMLButtonElement
  private mapId = ''
  private overlay?: Overlay
  private view: View = { active: playerLayerId, hidden: [] }
  private formAction?: Extract<LayerChange, { name: string }>
  private saving = false
  private renderKey = ''
  private attempt?: { key: string; id: string; revision: number }

  constructor(root: HTMLElement, private updateMap: () => void, private canHide: (id: string) => boolean,
    private accept: (overlay: Overlay) => void, private reload: () => Promise<void>) {
    this.panel = select(root, '#map-layer-panel')
    this.control = select(root, '#layer-toggle')
    this.list = select(this.panel, '#map-layer-list')
    this.problem = select(this.panel, '#map-layer-error')
    this.form = select(this.panel, '#map-layer-form')
    this.input = select(this.form, 'input')
    this.add = select(this.panel, '#map-layer-new')
    this.control.onclick = () => this.panel.hidden ? this.open() : this.close()
    select(this.panel, '#map-layer-close').onclick = () => this.close(true)
    this.add.onclick = () => this.edit({ action: 'create', id: uuid(), name: '' })
    select(this.form, '#map-layer-cancel').onclick = () => this.finishForm()
    this.form.onsubmit = (event) => {
      event.preventDefault()
      const action = this.formAction
      if (action && this.input.value.trim()) void this.save({ ...action, name: this.input.value.trim() })
    }
  }

  get layers() { return this.overlay?.layers ?? [playerLayer] }
  get active() {
    return this.layers.find(({ id }) => id === this.view.active && this.isVisible(id))
      ?? this.layers.find(({ id }) => this.isVisible(id)) ?? this.layers.find(({ id }) => id === playerLayerId)!
  }
  isVisible(id: string) { return !this.view.hidden.includes(id) }

  setMap(id: string) {
    this.mapId = id
    this.overlay = undefined
    this.view = readStorage<View>('map-layers.' + id) ?? { active: playerLayerId, hidden: [] }
    this.attempt = undefined
    this.saving = false
    this.finishForm()
    this.close()
  }

  apply(overlay: Overlay) {
    this.overlay = overlay
    this.render()
  }

  use(id: string) {
    this.view.active = id
    this.view.hidden = this.view.hidden.filter((value) => value !== id)
    this.changed()
  }

  reveal(id: string) {
    if (this.isVisible(id)) return
    this.view.hidden = this.view.hidden.filter((value) => value !== id)
    this.changed()
  }

  private changed() {
    if (this.mapId) writeStorage('map-layers.' + this.mapId, this.view)
    this.render()
    this.updateMap()
  }

  private open() {
    this.panel.hidden = false
    this.control.setAttribute('aria-expanded', 'true')
    this.render()
    select(this.panel, '#map-layer-close').focus({ preventScroll: true })
  }

  close(focus = false) {
    this.panel.hidden = true
    this.control.setAttribute('aria-expanded', 'false')
    if (focus) this.control.focus({ preventScroll: true })
  }

  private edit(action: Extract<LayerChange, { name: string }>) {
    this.formAction = action
    this.input.value = action.name
    this.form.hidden = false
    this.add.hidden = true
    this.problem.textContent = ''
    this.input.focus()
  }

  private finishForm() {
    this.formAction = undefined
    this.form.hidden = true
    this.add.hidden = false
    this.problem.textContent = ''
  }

  private async save(action: LayerChange) {
    const { overlay, mapId } = this
    if (!overlay || this.saving) return
    this.saving = true
    this.problem.textContent = 'Zapisywanie warstwy…'
    const key = JSON.stringify(action)
    const attempt = this.attempt?.key === key ? this.attempt : { key, id: uuid(), revision: overlay.layerRevision }
    this.attempt = attempt
    this.render()
    try {
      const next = await request<Overlay>(`/api/maps/${mapId}/layers`, 'PATCH', {
        ...action, operationId: attempt.id, baseLayerRevision: attempt.revision,
      })
      if (mapId !== this.mapId) return
      this.attempt = undefined
      this.accept(next)
      this.finishForm()
      if (action.action === 'create') this.use(action.id)
    } catch (error) {
      if (mapId !== this.mapId) return
      this.problem.textContent = errorMessage(error)
      if (error instanceof ApiError && error.status < 500) this.attempt = undefined
      if (error instanceof ApiError && error.status === 409) await this.reload()
    } finally {
      if (mapId === this.mapId) {
        this.saving = false
        this.render()
      }
    }
  }

  private move(index: number, direction: number) {
    const order = this.layers.map(({ id }) => id)
    const [id] = order.splice(index, 1)
    order.splice(index + direction, 0, id)
    void this.save({ action: 'reorder', order })
  }

  private remove(layer: MapLayer, count: number) {
    const base = this.layers.find(({ id }) => id === playerLayerId)!
    const message = count ? `Usunąć „${layer.name}”? Zaznaczenia (${count}) trafią do „${base.name}”.` : `Usunąć „${layer.name}”?`
    if (window.confirm(message)) void this.save({ action: 'delete', id: layer.id })
  }

  private render() {
    const counts = new Map<string, number>()
    for (const { layerId } of this.overlay?.features ?? []) {
      const id = layerId ?? playerLayerId
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const key = JSON.stringify([this.layers, [...counts], this.active.id, this.view.hidden, this.saving, Boolean(this.overlay)])
    if (key === this.renderKey) return
    this.renderKey = key
    this.add.disabled = !this.overlay || this.saving
    this.input.disabled = this.saving
    select<HTMLButtonElement>(this.form, '[type=submit]').disabled = this.saving
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.layerControl : undefined
    this.list.replaceChildren(...this.layers.map((layer, index) => {
      const row = element('div', 'map-layer-row')
      const label = element('label', 'map-layer-visibility')
      const visible = element('input')
      visible.type = 'checkbox'
      visible.checked = this.isVisible(layer.id)
      visible.dataset.layerControl = layer.id + ':visible'
      visible.onchange = () => {
        if (visible.checked) this.view.hidden = this.view.hidden.filter((id) => id !== layer.id)
        else if (this.canHide(layer.id)) {
          this.view.hidden.push(layer.id)
          if (this.view.active === layer.id) this.view.active = this.active.id
        } else { visible.checked = true; return }
        this.changed()
      }
      label.append(visible, element('span', '', layer.name))
      const use = button(this.active.id === layer.id && visible.checked ? 'Aktywna' : 'Rysuj tutaj', () => this.use(layer.id))
      use.setAttribute('aria-pressed', String(this.active.id === layer.id && visible.checked))
      use.dataset.layerControl = layer.id + ':use'
      const settings = element('details', 'more-actions')
      const summary = element('summary', '', '⋯')
      summary.setAttribute('aria-label', `Opcje warstwy ${layer.name}`)
      const actions = element('div', 'action-list')
      const rename = button('Zmień nazwę', () => this.edit({ action: 'rename', id: layer.id, name: layer.name }))
      const up = button('Przesuń w górę', () => this.move(index, -1))
      const down = button('Przesuń w dół', () => this.move(index, 1))
      const remove = button('Usuń warstwę', () => this.remove(layer, counts.get(layer.id) ?? 0), 'danger')
      rename.disabled = remove.disabled = this.saving || !this.overlay
      up.disabled = this.saving || index === 0
      down.disabled = this.saving || index === this.layers.length - 1
      actions.append(rename, up, down)
      if (layer.id !== playerLayerId) actions.append(remove)
      settings.append(summary, actions)
      row.append(label, use, settings)
      return row
    }))
    if (focus) [...this.list.querySelectorAll<HTMLElement>('[data-layer-control]')]
      .find((item) => item.dataset.layerControl === focus)?.focus({ preventScroll: true })
  }
}
