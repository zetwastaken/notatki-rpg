import { deviceId } from '../shared/device.mjs'

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}

export function select<T extends HTMLElement>(root: ParentNode, selector: string) {
  const result = root.querySelector<T>(selector)
  if (!result) throw new Error(`Brak elementu ${selector}`)
  return result
}

export function button(label: string, onClick: () => void, className = '') {
  const control = element('button', className, label)
  control.type = 'button'
  control.addEventListener('click', onClick)
  return control
}

export function toggle(control: HTMLElement, active: boolean) {
  control.setAttribute('aria-pressed', String(active))
}

export function readStorage<T>(key: string): T | undefined {
  try { return JSON.parse(localStorage.getItem(`atlas.${key}`) ?? 'null') ?? undefined }
  catch { return undefined }
}

export function writeStorage(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(`atlas.${key}`)
    else localStorage.setItem(`atlas.${key}`, JSON.stringify(value))
    return true
  } catch {
    window.dispatchEvent(new Event('atlas:storage-error'))
    return false
  }
}

export function storedKeys(prefix: string) {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(`atlas.${prefix}`)).map((key) => key.slice(6))
  } catch { return [] }
}

export function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function storedDeviceToken() {
  const token = readStorage<unknown>('device')
  return typeof token === 'string' && deviceId.test(token) ? token : undefined
}

let browserToken = storedDeviceToken()
function deviceToken() {
  // Another tab may have opened or joined the Atlas since this tab loaded.
  browserToken = storedDeviceToken() ?? browserToken
  if (!browserToken) {
    browserToken = uuid()
    writeStorage('device', browserToken)
  }
  return browserToken
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly data: Record<string, unknown>) {
    super(typeof data.error === 'string' ? data.error : 'Błąd połączenia z serwerem.')
  }
}

export async function request<T>(url: string, method: string, payload: unknown): Promise<T> {
  const binary = payload instanceof Blob
  const response = await fetch(url, {
    method, headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json', 'X-Atlas-Device': deviceToken() },
    body: binary ? payload : JSON.stringify(payload), signal: AbortSignal.timeout(binary ? 30000 : 8000),
  })
  if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => ({})))
  return response.json()
}

export class Reader<T> {
  private tag: string | null = null
  private value?: T

  constructor(readonly url: string) {}

  invalidate() { this.tag = null }

  async get(signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(8000)
    const response = await fetch(this.url, {
      headers: this.tag ? { 'If-None-Match': this.tag } : {}, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status === 304 && this.value !== undefined) return this.value
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => ({})))
    const value = await response.json() as T
    this.tag = response.headers.get('ETag')
    this.value = value
    return value
  }
}

export const noteUrl = (path: string) => `/api/notes/file?path=${encodeURIComponent(path)}`
export const assetUrl = (path: string) => `/api/assets?path=${encodeURIComponent(path)}`
export const noteName = (path: string) => (path.split('/').at(-1) ?? path).replace(/\.md$/iu, '')
export const sortPolish = (a: string, b: string) => a.localeCompare(b, 'pl', { numeric: true })
export const errorMessage = (error: unknown) => error instanceof ApiError ? error.message : 'Brak połączenia z serwerem.'
