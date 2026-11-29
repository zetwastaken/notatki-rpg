import { errorMessage, ApiError, select } from './common'
import { downloadName } from '../shared/brand.mjs'

const datedFilename = new RegExp(String.raw`${downloadName}-\d{4}-\d{2}-\d{2}\.pdf`, 'u')

export function pdfExport(root: HTMLElement, hasPending: () => boolean) {
  const dialog = select<HTMLDialogElement>(root, '#export-pdf')
  const status = select(dialog, '#export-pdf-status')
  const download = select<HTMLAnchorElement>(dialog, '#export-pdf-download')
  const retry = select<HTMLButtonElement>(dialog, '#export-pdf-retry')
  let request: AbortController | undefined
  let url: string | undefined

  const reset = () => {
    request?.abort()
    request = undefined
    if (url) URL.revokeObjectURL(url)
    url = undefined
    download.removeAttribute('href')
    download.hidden = true
    retry.hidden = true
  }

  async function prepare() {
    reset()
    const current = new AbortController()
    request = current
    status.textContent = hasPending()
      ? 'Przygotowuję PDF z zapisanych notatek i map. Lokalne szkice pozostaną w edytorze.'
      : 'Przygotowuję PDF z zapisanych notatek i map.'
    try {
      const response = await fetch('/api/export/pdf', { signal: current.signal })
      if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => ({})))
      if (!response.headers.get('Content-Type')?.startsWith('application/pdf')) throw new Error('Brak PDF.')
      const file = await response.blob()
      if (current !== request) return
      url = URL.createObjectURL(file)
      download.href = url
      download.download = datedFilename.exec(response.headers.get('Content-Disposition') ?? '')?.[0] ?? `${downloadName}.pdf`
      status.textContent = 'PDF jest gotowy do pobrania.'
      download.hidden = false
    } catch (error) {
      if (current !== request) return
      status.textContent = error instanceof ApiError ? errorMessage(error) : 'Nie udało się pobrać PDF.'
      retry.hidden = false
    }
  }

  select(root, '#export-pdf-open').addEventListener('click', () => {
    dialog.showModal()
    void prepare()
  })
  dialog.addEventListener('close', reset)
  retry.addEventListener('click', () => void prepare())
}
