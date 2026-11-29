import { element, readStorage, select, writeStorage } from './common'

export type ShareTarget = { note: string; heading?: string } | { map: string; feature: string }

export function readShareTarget(search: string): ShareTarget | undefined {
  const params = new URLSearchParams(search)
  const note = params.get('note')
  const map = params.get('map')
  const feature = params.get('feature')
  if (note && !map && !feature) return { note, heading: params.get('heading') || undefined }
  if (!note && map && feature) return { map, feature }
}

function localHost(url: URL) {
  return /^(?:localhost\.?|127\..*|\[::1\]|0\.0\.0\.0)$/iu.test(url.hostname)
}

function linkFor(target: ShareTarget, url: URL) {
  const link = new URL(url)
  link.username = ''
  link.password = ''
  link.hash = ''
  link.search = ''
  if ('note' in target) {
    link.searchParams.set('note', target.note)
    if (target.heading) link.searchParams.set('heading', target.heading)
  } else {
    link.searchParams.set('map', target.map)
    link.searchParams.set('feature', target.feature)
  }
  return link.href
}

function selectLink(field: HTMLInputElement | HTMLTextAreaElement) {
  field.focus({ preventScroll: true })
  field.select()
}

async function copyLink(text: string, field?: HTMLInputElement) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch { /* A browser can deny clipboard access. */ }
  }
  const previousFocus = document.activeElement
  const buffer = field ?? element('textarea', 'share-copy-buffer')
  if (!field) {
    buffer.readOnly = true
    buffer.value = text
    document.body.append(buffer)
  }
  selectLink(buffer)
  try { return document.execCommand('copy') }
  catch { return false }
  finally {
    if (!field) {
      buffer.remove()
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true })
    }
  }
}

export function shareLinks(root: HTMLElement): (target: ShareTarget) => void {
  const dialog = select<HTMLDialogElement>(root, '#share-link-dialog')
  const form = select<HTMLFormElement>(dialog, 'form')
  const addressRow = select(dialog, '#share-address-row')
  const address = select<HTMLInputElement>(dialog, '#share-address')
  const linkRow = select(dialog, '#share-link-row')
  const link = select<HTMLInputElement>(dialog, '#share-link')
  const help = select(dialog, '#share-link-help')
  const status = select(root, '#share-status')
  const current = new URL(window.location.href)
  address.placeholder = `http://192.168.1.20${current.port ? ':' + current.port : ''}`
  let timeout: number | undefined
  let target: ShareTarget | undefined

  function done() {
    if (dialog.open) dialog.close()
    window.clearTimeout(timeout)
    status.textContent = 'Link skopiowany.'
    timeout = window.setTimeout(() => { status.textContent = '' }, 3500)
  }

  function manual(url: string) {
    linkRow.hidden = false
    link.value = url
    help.textContent = 'Skopiuj zaznaczony link i wklej go na czat.'
    if (!dialog.open) dialog.showModal()
    selectLink(link)
  }

  select(dialog, '#share-link-close').onclick = () => dialog.close()
  link.addEventListener('click', () => selectLink(link))
  address.addEventListener('input', () => {
    address.setCustomValidity('')
    linkRow.hidden = true
    help.textContent = ''
  })
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (!target) return
    let url = link.value
    if (!addressRow.hidden) {
      let base: URL
      try {
        base = new URL(address.value.trim())
        if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || localHost(base)) throw new Error()
      } catch {
        address.setCustomValidity('Podaj adres HTTP lub HTTPS, którego drużyna używa w swojej sieci.')
        address.reportValidity()
        return
      }
      writeStorage('share-address', base.href)
      url = linkFor(target, base)
    }
    link.value = url
    linkRow.hidden = false
    if (await copyLink(url, link)) done()
    else manual(url)
  })

  return async (next) => {
    target = next
    addressRow.hidden = !localHost(current)
    address.disabled = addressRow.hidden
    address.setCustomValidity('')
    linkRow.hidden = true
    link.value = ''
    help.textContent = ''
    if (!addressRow.hidden) {
      address.value = readStorage<string>('share-address') ?? ''
      dialog.showModal()
      address.focus()
    } else {
      const url = linkFor(next, current)
      if (await copyLink(url)) done()
      else manual(url)
    }
  }
}
