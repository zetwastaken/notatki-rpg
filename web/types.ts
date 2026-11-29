export type Note = { path: string; text: string; revision: string }
export type NoteIndex = {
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
export type Shape = { kind: 'pin'; coordinates: Point } | {
  kind: 'route' | 'area' | 'rectangle'; coordinates: Point[]
}
export type FeatureInput = Shape & { color: string; label: string; notePath: string | null }
export type Feature = FeatureInput & {
  id: string
  version: number
  author: string
  createdAt: string
  updatedAt: string
}
export type Overlay = { mapId: string; revision: number; features: Feature[] }
export type Operation = { mapId: string; id: string; operationId: string } & (
  | { action: 'create'; feature: FeatureInput; author: string }
  | { action: 'update'; feature: FeatureInput; baseVersion: number }
  | { action: 'delete'; baseVersion: number }
)
