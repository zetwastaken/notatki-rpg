export type Note = { path: string; text: string; revision: string }
export type Player = { id: string; name: string; color: string; aliases?: string[] }
export type Change = { id: string; at: string; actor: Player; action: 'create' | 'update' | 'delete' | 'restore' }
export type RestoreSide = 'before' | 'after'
export type NoteChange = Change & {
  lines: { sign: '+' | '−'; line: number; text: string; clipped?: boolean }[]
  added?: number; removed?: number; truncated: boolean
  startedAt?: string; saves?: number; changeIds?: string[]; parts?: NoteChange[]
  versions?: Partial<Record<RestoreSide, string>>
}
export type AuthorRun = { from: number; to: number; change: string }
export type NoteAuthors = { revision: string; runs: AuthorRun[]; changes: Change[] }
export type NoteIndex = {
  vaultPrefix?: string
  redirects?: [from: string, to: string][]
  directories: string[]
  notes: string[]
  assets: string[]
  templates: { id: string; title: string }[]
}
export type MapInfo = {
  id: string
  title: string
  width: number
  height: number
  imageVersion: string | null
  aspectWarning: boolean
  imageError?: string
}
export type Point = [number, number]
export type Shape = { kind: 'pin'; coordinates: Point } | { kind: 'text'; coordinates: Point } | {
  kind: 'route' | 'area' | 'rectangle'; coordinates: Point[]
}
export type FeatureInput = Shape & {
  color: string; label: string; notePath: string | null
  layerId?: string; description?: string; iconId?: string
}
export type MapLayer = { id: string; name: string }
export type LayerChange = { action: 'create' | 'rename'; id: string; name: string }
  | { action: 'reorder'; order: string[] }
  | { action: 'delete'; id: string }
export type MapColorChoice = 'profile' | 'custom' | 'keep'
export type Feature = FeatureInput & {
  id: string
  version: number
  author: string
  createdAt: string
  updatedAt: string
  createdBy?: Player
  editedBy?: Player
  colorBy?: Player | null
}
export type MapChange = Change & { featureId: string; kind: Shape['kind']; label: string; changes: string[] }
export type Overlay = {
  mapId: string; revision: number; layers: MapLayer[]; layerRevision: number; features: Feature[]; history?: MapChange[]
}
export type Operation = { mapId: string; id: string; operationId: string } & (
  | { action: 'create'; feature: FeatureInput; author: string; colorChoice?: Exclude<MapColorChoice, 'keep'> }
  | { action: 'update'; feature: FeatureInput; baseVersion: number; colorChoice?: MapColorChoice }
  | { action: 'delete'; baseVersion: number }
)
