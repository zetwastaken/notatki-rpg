import { test, expect, devices, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

async function enter(page: Page, nick: string) {
  await page.goto('/')
  await page.getByLabel('Twój nick').fill(nick)
  await page.getByRole('button', { name: 'Wejdź' }).click()
  await expect(page.locator('#map-title')).toHaveText('Centralne miasto')
  await expect(page.locator('#map-list button')).toHaveText(['Centralne miasto', 'Wiszące slumsy', 'Pływające slumsy'])
  await expect(page.locator('.map-source')).toBeVisible()
}

async function catalog(page: Page) {
  await page.getByRole('button', { name: 'Notatki', exact: true }).click()
  const button = page.locator('#notes-show')
  if (await button.isVisible() && !(await page.locator('#notes-panel').isVisible())) await button.click()
}

async function choose(page: Page, name: string) {
  await catalog(page)
  await page.locator('#notes-list').getByRole('button', { name, exact: true }).click()
  await expect(page.locator('#note-title')).toHaveText(name)
}

async function create(page: Page, name: string) {
  await catalog(page)
  await page.getByRole('button', { name: /Nowa notatka/ }).click()
  await page.getByLabel('Nazwa', { exact: true }).fill(name)
  await page.getByRole('button', { name: 'Utwórz' }).click()
  await expect(page.locator('#note-title')).toHaveText(name)
  await expect(page.locator('.cm-content')).toBeVisible()
}

async function replaceText(page: Page, text: string) {
  const editor = page.locator('.cm-content')
  await editor.selectText()
  await page.keyboard.insertText(text)
  await expect(editor).toContainText(text.split('\n').at(-1)!)
}

async function mapTap(page: Page, x: number, y: number, touch?: boolean) {
  const bounds = await page.locator('.map-source').boundingBox()
  if (!bounds) throw new Error('Map image missing')
  const position = { x: bounds.x + x * bounds.width, y: bounds.y + y * bounds.height }
  if (touch ?? await page.evaluate(() => navigator.maxTouchPoints > 0)) await page.touchscreen.tap(position.x, position.y)
  else await page.mouse.click(position.x, position.y)
}

async function shareOnLan(page: Page, copy: () => Promise<void>, allowClipboard = true) {
  await page.evaluate((allow) => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => {
        if (!allow) throw new DOMException('Clipboard denied', 'NotAllowedError')
        sessionStorage.setItem('test.copied-link', text)
      } },
    })
    document.execCommand = () => false
  }, allowClipboard)
  await copy()
  const dialog = page.getByRole('dialog', { name: 'Kopiuj link' })
  await dialog.getByLabel('Adres serwera używany przez drużynę').fill('http://druzyna.local:3314')
  await dialog.getByRole('button', { name: 'Kopiuj link', exact: true }).click()
  if (allowClipboard) {
    await expect(page.getByRole('status').filter({ hasText: 'Link skopiowany.' })).toBeVisible()
    return new URL((await page.evaluate(() => sessionStorage.getItem('test.copied-link')))!)
  }
  const field = dialog.getByLabel('Link do udostępnienia')
  await expect(field).toBeFocused()
  const url = await field.inputValue()
  await dialog.getByRole('button', { name: 'Zamknij' }).click()
  return new URL(url)
}

test('copied note and heading links open the correct place after choosing a profile', async ({ page, browser, baseURL }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and touch sharing.')
  await enter(page, 'Udostępniający')
  await catalog(page)
  await page.locator('#notes-list summary').filter({ hasText: /^Miejsca$/u }).click()
  await choose(page, 'Katedra')
  await page.locator('#note-more summary').click()
  const note = await shareOnLan(page, () => page.locator('#note-share').click())
  const heading = await shareOnLan(page, () => page.getByRole('button', { name: 'Kopiuj link do nagłówka „Wejście”' }).click(), false)
  expect(note.host).toBe('druzyna.local:3314')
  expect(note.searchParams.get('note')).toBe('Miejsca/Katedra.md')
  expect(note.searchParams.has('heading')).toBe(false)
  expect(heading.searchParams.get('note')).toBe('Miejsca/Katedra.md')
  expect(heading.searchParams.get('heading')).toBe('wejście')

  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await second.goto(heading.pathname + heading.search)
    await second.getByLabel('Twój nick').fill('Czytelnik')
    await second.getByRole('button', { name: 'Wejdź' }).click()
    await expect(second.locator('#note-title')).toHaveText('Katedra')
    await expect(second.getByRole('heading', { name: 'Wejście', exact: true })).toBeFocused()
    await expect(second.locator('#note-preview .note-shared-target')).toBeInViewport()
    await second.goto(note.pathname + note.search)
    await expect(second.locator('#note-preview')).toContainText('Dolna brama.')
    await expect(second.locator('#note-preview .note-shared-target')).toHaveCount(0)
  } finally { await other.close() }
})

test('renamed notes open from the new folder and an older shared heading link', async ({ page, browser, baseURL }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and touch note moves.')
  const oldName = 'Stary posterunek ' + info.project.name
  const newName = 'Nowy posterunek ' + info.project.name
  const oldPath = oldName + '.md'
  await enter(page, 'Redaktor ' + info.project.name)
  await create(page, oldName)
  await replaceText(page, '## Meldunek\n\nTreść zwiadu')
  await page.getByRole('button', { name: 'Gotowe', exact: true }).click()
  await expect(page.locator('#note-status')).toHaveText('Zapisano')
  await page.locator('#note-more summary').click()
  await page.getByRole('button', { name: 'Zmień nazwę lub przenieś' }).click()
  const dialog = page.getByRole('dialog', { name: 'Zmień nazwę lub przenieś notatkę' })
  await dialog.getByLabel('Nowa nazwa').fill(newName)
  await dialog.getByLabel('Folder').selectOption('Miejsca')
  await dialog.getByRole('button', { name: 'Zapisz' }).click()
  await expect(page.locator('#note-title')).toHaveText(newName)
  await expect(page.locator('#note-preview')).toContainText('Treść zwiadu')
  await catalog(page)
  const entry = page.locator('#notes-list details[data-folder="Miejsca"]')
  await expect(entry.getByRole('button', { name: newName, exact: true })).toBeVisible()
  await expect(page.locator('#notes-list').getByText(oldName, { exact: true })).toHaveCount(0)

  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await second.goto('/?' + new URLSearchParams({ note: oldPath, heading: 'meldunek' }))
    await second.getByLabel('Twój nick').fill('Czytelnik ' + info.project.name)
    await second.getByRole('button', { name: 'Wejdź' }).click()
    await expect(second.locator('#note-title')).toHaveText(newName)
    await expect(second.getByRole('heading', { name: 'Meldunek' })).toBeFocused()
  } finally { await other.close() }
})

test('a copied pin link opens its map and reveals its hidden layer', async ({ page, browser, baseURL }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and touch sharing.')
  await enter(page, 'Kartograf')
  const map = 'wiszace-slumsy'
  const layerId = randomUUID()
  const pinId = randomUUID()
  const author = 'Kartograf'
  const label = 'Punkt zbiórki ' + pinId.slice(0, 6)
  const endpoint = '/api/maps/' + map
  const overlay = await (await page.request.get(endpoint + '/overlay')).json()
  expect((await page.request.patch(endpoint + '/layers', { data: {
    action: 'create', id: layerId, name: label, operationId: randomUUID(), baseLayerRevision: overlay.layerRevision,
  } })).status()).toBe(200)
  expect((await page.request.post(endpoint + '/features', { data: {
    id: pinId, operationId: randomUUID(), author, feature: { kind: 'pin', label, coordinates: [400, 400], layerId, color: '#c998f0' },
  } })).status()).toBe(201)
  if (await page.locator('#maps-show').isVisible()) await page.locator('#maps-show').click()
  await page.getByRole('button', { name: 'Wiszące slumsy' }).click()
  const pin = `.atlas-pin[data-feature-id="${pinId}"]`
  await page.locator(pin).click()
  await page.locator('#feature-panel summary').click()
  const url = await shareOnLan(page, () => page.locator('#feature-panel').getByRole('button', { name: 'Kopiuj link' }).click())
  expect(url.searchParams.get('map')).toBe(map)
  expect(url.searchParams.get('feature')).toBe(pinId)

  const other = await browser.newContext({ baseURL })
  try {
    await other.addInitScript(({ mapId, layer }) => {
      localStorage.setItem('atlas.last-section', '"notes"')
      localStorage.setItem('atlas.map-layers.' + mapId, JSON.stringify({ active: 'players', hidden: [layer] }))
    }, { mapId: map, layer: layerId })
    const second = await other.newPage()
    await second.goto(url.pathname + url.search)
    await second.getByLabel('Twój nick').fill('Zwiadowca')
    await second.getByRole('button', { name: 'Wejdź' }).click()
    await expect(second.locator('#map-title')).toHaveText('Wiszące slumsy')
    await expect(second.locator('#feature-panel h3')).toHaveText(label)
    await expect(second.locator(pin)).toBeInViewport()
    await second.locator('#layer-toggle').click()
    await expect(second.getByRole('checkbox', { name: label })).toBeChecked()
    url.searchParams.set('feature', randomUUID())
    await second.goto(url.pathname + url.search)
    await expect(second.locator('#map-alerts')).toHaveText('Zaznaczenie z linku jest już niedostępne.')
  } finally { await other.close() }
})

test('players can point and draw live across devices without saving map changes', async ({ page, browser, baseURL }, info) => {
  test.skip(!['desktop', 'iphone', 'android'].includes(info.project.name), 'Covers desktop and both phone engines.')
  const viewport = info.project.name === 'iphone' ? devices['iPhone 13']
    : info.project.name === 'android' ? devices['Pixel 7'] : devices['Desktop Chrome']
  const context = await browser.newContext({ ...viewport, baseURL })
  try {
    const other = await context.newPage()
    await Promise.all([enter(page, 'Prowadzący'), enter(other, 'Obserwator')])
    await choose(other, 'Dziennik wyprawy')
    if (await page.locator('#maps-show').isVisible()) await page.locator('#maps-show').click()
    await page.getByRole('button', { name: 'Wiszące slumsy' }).click()
    const overlay = '/api/maps/wiszace-slumsy/overlay'
    const original = await (await page.request.get(overlay)).json()
    await page.getByRole('button', { name: 'Na żywo', exact: true }).click()
    const banner = other.locator('#live-map-banner')
    await expect(banner).toContainText('Prowadzący pokazuje mapę na żywo')
    const join = banner.getByRole('button', { name: 'Dołącz do pokazu' })
    await expect(join).toBeInViewport()
    expect((await join.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await join.click()
    await expect(other.locator('#map-title')).toHaveText('Wiszące slumsy')
    await expect(banner.getByRole('status')).toContainText('Połączono z pokazem')
    await expect(banner.getByRole('status')).toContainText('Prowadzący · Wiszące slumsy')
    await expect(banner.getByRole('button', { name: 'Opuść pokaz' })).toBeInViewport()
    await expect(other.getByRole('button', { name: 'Na żywo', exact: true })).toBeDisabled()
    await expect(page.locator('#live-map-input')).toBeVisible()
    await mapTap(page, .42, .5, info.project.name !== 'desktop')
    await expect(other.locator('.live-map-pointer-label')).toHaveText('Prowadzący')
    await expect(other.locator('.live-map-pointer-dot')).toBeVisible()
    await expect(other.locator('.live-map-pointer-dot')).toHaveCount(0)

    const tools = page.getByRole('group', { name: 'Narzędzia pokazu na żywo' })
    await tools.getByRole('button', { name: 'Przesuń' }).click()
    await expect(page.locator('#live-map-input')).toBeHidden()
    await tools.getByRole('button', { name: 'Rysuj' }).click()
    await expect(page.locator('#live-map-input')).toBeVisible()
    const image = (await page.locator('.map-source').boundingBox())!
    const x = image.x + image.width * .35
    const y = image.y + image.height * .5
    if (info.project.name === 'android') {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 32, y: y + 14 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else if (info.project.name === 'iphone') await page.touchscreen.tap(x, y)
    else {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 32, y + 14, { steps: 6 })
      await page.mouse.up()
    }
    const strokes = other.locator('.live-map-stroke')
    await expect(strokes).toHaveCount(1)
    await other.reload()
    await expect(banner.getByRole('status')).toContainText('Połączono z pokazem')
    await expect(strokes).toHaveCount(1)
    await tools.getByRole('button', { name: 'Wyczyść' }).click()
    await expect(strokes).toHaveCount(0)
    const changeMap = async (title: string) => {
      if (await page.locator('#maps-show').isVisible()) await page.locator('#maps-show').click()
      await page.getByRole('button', { name: title, exact: true }).click()
    }
    await changeMap('Pływające slumsy')
    await expect(other.locator('#map-title')).toHaveText('Pływające slumsy')
    await expect(banner.getByRole('status')).toContainText('Prowadzący · Pływające slumsy')
    await choose(other, 'Dziennik wyprawy')
    await changeMap('Centralne miasto')
    await expect(banner.getByRole('status')).toContainText('Prowadzący · Centralne miasto')
    await expect(other.locator('#note-title')).toBeVisible()
    await banner.getByRole('button', { name: 'Wróć do pokazu' }).click()
    await expect(other.locator('#map-title')).toHaveText('Centralne miasto')
    await banner.getByRole('button', { name: 'Opuść pokaz' }).click()
    await expect(join).toBeVisible()
    await changeMap('Wiszące slumsy')
    await tools.getByRole('button', { name: 'Zakończ' }).click()
    await expect(banner).toBeHidden()
    await expect(other.locator('#map-title')).toHaveText('Centralne miasto')
    expect(await (await page.request.get(overlay)).json()).toEqual(original)
    await other.getByRole('button', { name: 'Na żywo', exact: true }).click()
    await expect(page.locator('#live-map-banner')).toContainText('Obserwator pokazuje mapę na żywo')
    await other.getByRole('button', { name: 'Zakończ' }).click()
  } finally { await context.close() }
})

test('players create shared folders and put notes in a subfolder', async ({ page, browser, baseURL }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and mobile catalogs.')
  const other = await browser.newContext({ baseURL })
  const second = await other.newPage()
  const folder = `Odprawa ${randomUUID().slice(0, 6)}`
  const subfolder = `${folder}/Raporty`
  const tree = page.locator('#notes-list')
  const makeFolder = async (name: string, parent: string) => {
    await page.locator('.catalog-actions summary').click()
    await page.getByRole('button', { name: /Nowy folder/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Nowy folder' })
    await dialog.getByLabel('Nazwa', { exact: true }).fill(name)
    await dialog.getByLabel('Folder nadrzędny').selectOption(parent)
    await dialog.getByRole('button', { name: 'Utwórz' }).click()
    await expect(dialog).toBeHidden()
  }
  try {
    await Promise.all([enter(page, 'Irena'), enter(second, 'Marek')])
    await catalog(page)
    await makeFolder(folder, '')
    const parent = tree.locator(`details[data-folder="${folder}"]`)
    await expect(parent).toHaveAttribute('open', '')
    await expect(parent).toContainText('Pusty folder.')
    await makeFolder('Raporty', folder)
    const child = tree.locator(`details[data-folder="${subfolder}"]`)
    await expect(child).toHaveAttribute('open', '')
    await page.getByRole('button', { name: /Nowa notatka/ }).click()
    await page.getByLabel('Nazwa', { exact: true }).fill('Pierwsza odprawa')
    await page.getByRole('combobox', { name: 'Folder', exact: true }).selectOption(subfolder)
    await page.getByRole('button', { name: 'Utwórz' }).click()
    await expect(page.locator('#note-title')).toHaveText('Pierwsza odprawa')
    await catalog(second)
    const secondParent = second.locator(`#notes-list details[data-folder="${folder}"]`)
    await secondParent.locator(':scope > summary').click()
    const secondChild = secondParent.locator(`details[data-folder="${subfolder}"]`)
    await secondChild.locator('summary').click()
    await expect(secondChild.getByRole('button', { name: 'Pierwsza odprawa' })).toBeVisible()
  } finally { await other.close() }
})

test('note search opens the exact occurrence in long notes and handles Markdown-only matches', async ({ page }) => {
  const suffix = randomUUID().slice(0, 7)
  const name = `Odprawa ${suffix}`
  const titleMatch = `Rygiel ${suffix}`
  const titleFile = await page.request.post('/api/notes', { data: { name: titleMatch } })
  const created = await page.request.post('/api/notes', { data: { name, folder: 'Miejsca' } })
  expect(titleFile.ok() && created.ok()).toBe(true)
  const file = await created.json()
  const saved = await page.request.put(`/api/notes/file?path=${encodeURIComponent(file.path)}`, { data: {
    baseRevision: file.revision,
    text: `---\r\naliases: [Łączność ${suffix}]\r\n---\r\n\r\n# ${name}\r\n\r\n`
      + 'Treść raportu.\r\n\r\n'.repeat(50)
      + 'Pierwszy **Rygiel** oraz drugi rygiel *końcowy*. [[Katedra|Brama]] `A1`.\r\n\r\nZakończenie.',
  } })
  expect(saved.ok()).toBe(true)
  await enter(page, 'Kronikarz')
  await catalog(page)
  const input = page.getByRole('searchbox', { name: 'Szukaj w notatkach' })
  const results = page.locator('#note-search-results')
  const report = results.locator('.note-search-group').filter({ hasText: name })
  const preview = page.locator('#note-preview')
  await input.fill('RYGIEL')
  await expect(report).toContainText('Miejsca')
  await expect(report.locator('.note-search-hit')).toHaveCount(2)
  const firstHit = report.locator('.note-search-hit').first()
  await expect(firstHit.locator('strong mark')).toHaveText('Rygiel')
  await expect(firstHit.locator('em')).toHaveText('końcowy')
  await expect(firstHit.locator('.note-search-link')).toHaveText('Brama')
  await expect(firstHit.locator('code')).toHaveText('A1')
  await expect(firstHit.locator('a')).toHaveCount(0)
  await expect(firstHit).toHaveText('Pierwszy Rygiel oraz drugi rygiel końcowy. Brama A1.')
  await report.locator('.note-search-hit').nth(1).click()
  await expect(page.locator('#note-title')).toHaveText(name)
  await expect(preview.locator('mark.note-search-mark')).toHaveText('rygiel')
  await expect(preview.locator('p:has(mark.note-search-mark)')).toHaveText('Pierwszy Rygiel oraz drugi rygiel końcowy. Brama A1.')
  await expect.poll(() => preview.evaluate((pane) => pane.scrollTop)).toBeGreaterThan(400)

  await catalog(page)
  await input.fill(`lacznosc ${suffix}`)
  await report.locator('.note-search-hit').click()
  await expect(preview.locator('.note-search-source')).toContainText('Markdown · wiersz 2')
  await expect(preview.locator('mark.note-search-mark')).toHaveText(`Łączność ${suffix}`)

  await catalog(page)
  await input.fill(titleMatch)
  await input.press('Enter')
  await expect(page.locator('#note-title mark.note-search-mark')).toHaveText(titleMatch)
  await catalog(page)
  await input.fill(`brak ${suffix}`)
  await expect(results.getByRole('status')).toHaveText('Brak wyników.')
  await page.getByRole('button', { name: 'Wyczyść wyszukiwanie' }).click()
  await expect(page.locator('#notes-list')).toBeVisible()
})

test('Markdown preview and editor work in portrait and landscape across two sessions', async ({ page, browser, baseURL }, info) => {
  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await Promise.all([enter(page, 'Irena'), enter(second, 'Marek')])
    await choose(page, 'Dziennik wyprawy')
    const preview = page.locator('#note-preview')
    await expect(preview.locator('mark')).toHaveText('Zanotuj drogę powrotną')
    await expect(preview.getByText('Notatka tylko w źródle')).toHaveCount(0)
    await expect(preview.getByText('[[To jest kod]]')).toBeVisible()
    await expect(preview.locator('.callout-title')).toHaveText('Odprawa')
    await expect(preview.locator('.task input').first()).toBeChecked()
    await expect(preview.locator('img')).toHaveAttribute('width', '160')
    await expect(preview.locator('.embedded-note')).toContainText('Dolna brama.')
    await expect(preview.getByRole('link', { name: 'wejście do Katedry' })).toBeVisible()
    const terrace = preview.getByRole('link', { name: 'taras Katedry' })
    await expect(terrace).toHaveAttribute('data-fragment', 'Taras')
    await terrace.click()
    await expect(page.locator('#note-title')).toHaveText('Katedra')
    await expect(page.locator('#taras')).toHaveText('Taras')
    const name = 'Raport ' + info.project.name + ' ' + randomUUID().slice(0, 6)
    await create(page, name)
    const viewport = page.viewportSize()!
    if (viewport.width < viewport.height) await page.setViewportSize({ width: viewport.height, height: viewport.width })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await replaceText(page, '# Łączność\n\nZażółć gęślą jaźń.')
    await expect(page.locator('#note-status')).toHaveText('Zapisano')
    await choose(second, name)
    await expect(second.locator('#note-preview')).toContainText('Zażółć gęślą jaźń.')
    await page.getByRole('button', { name: 'Gotowe', exact: true }).click()
    await expect(preview.getByRole('heading', { name: 'Łączność' })).toBeVisible()
    if (viewport.width < viewport.height) await page.setViewportSize(viewport)
    await page.getByRole('button', { name: 'Edytuj', exact: true }).click()
    await expect(page.locator('.cm-content')).toContainText('Zażółć gęślą jaźń.')
  } finally { await other.close() }
})

test('live Markdown editing preserves selections and helps link to notes and headings', async ({ page }, info) => {
  await enter(page, 'Irena')
  await create(page, `Raport łączności ${randomUUID().slice(0, 8)}`)
  const editor = page.getByRole('textbox', { name: 'Treść notatki' })
  const live = page.getByRole('button', { name: 'Na żywo', exact: true })
  const raw = page.getByRole('button', { name: 'Markdown', exact: true })
  const tools = page.getByRole('toolbar', { name: 'Narzędzia notatki' })
  const formats = page.getByRole('group', { name: 'Formatowanie tekstu' })
  const link = tools.getByRole('button', { name: 'Link', exact: true })
  const applyHighlight = async () => {
    await tools.getByRole('button', { name: 'Formatuj', exact: true }).click()
    await formats.getByRole('button', { name: 'Wyróżnij', exact: true }).click()
  }
  await expect(live).toHaveAttribute('aria-pressed', 'true')
  await replaceText(page, '# Odprawa\n\nDojście')
  await expect(editor.locator('.md-live-h1')).toHaveText('Odprawa')
  for (const _ of 'Dojście') await page.keyboard.press('Shift+ArrowLeft')
  await applyHighlight()
  await raw.click()
  await expect(editor.locator('.cm-line').last()).toHaveText('==Dojście==')
  await applyHighlight()
  await expect(editor.locator('.cm-line').last()).toHaveText('Dojście')
  if (info.project.name === 'desktop') await page.keyboard.press('ControlOrMeta+k')
  else await link.tap()
  const picker = page.getByRole('dialog', { name: 'Wstaw link' })
  const search = picker.getByRole('searchbox')
  await expect(search).toBeFocused()
  await picker.getByRole('button', { name: 'Anuluj' }).click()
  await link.click()
  await search.fill('kate')
  await picker.getByRole('button', { name: 'Katedra Miejsca' }).click()
  await expect(editor.locator('.cm-line').last()).toHaveText('[[Katedra|Dojście]]')
  await expect(editor).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(editor.locator('.cm-line').last()).toHaveText('')
  await page.keyboard.insertText('[[Katedra#ta')
  const heading = page.getByRole('option', { name: /Taras/ })
  await expect(heading).toBeVisible()
  await heading.click()
  await expect(editor.locator('.cm-line').last()).toHaveText('[[Katedra#Taras]]')
  await page.keyboard.press('Enter')
  await expect(editor.locator('.cm-line').last()).toHaveText('')
  await page.keyboard.type('[[kate')
  const suggestion = page.getByRole('option', { name: /Katedra.*Miejsca/ })
  await expect(suggestion).toBeVisible()
  if (info.project.name !== 'desktop') await suggestion.tap()
  else await page.keyboard.press('Enter')
  await expect(editor.locator('.cm-line').last()).toHaveText('[[Katedra]]')
  await live.click()
  await expect(editor.locator('.md-live-link').first()).toHaveText('Dojście')
  await expect(editor.locator('.cm-line').nth(2)).toHaveText('Dojście')
  await page.evaluate(() => document.querySelector('#app')?.setAttribute('data-compact', ''))
  await expect(link).toBeVisible()
  await page.getByRole('button', { name: 'Gotowe', exact: true }).click()
  const terrace = page.locator('#note-preview').getByRole('link', { name: 'Katedra#Taras', exact: true })
  await expect(terrace).toHaveAttribute('data-fragment', 'Taras')
  await terrace.click()
  await expect(page.locator('#taras')).toHaveText('Taras')
})

test('PDF export can retry and download from the note catalog', async ({ page }, info) => {
  await enter(page, 'Irena')
  await catalog(page)
  let attempts = 0
  await page.route('**/api/export/pdf', async (route) => {
    if (++attempts === 1) return route.fulfill({ status: 500, json: { error: 'Błąd próbny eksportu.' } })
    if (process.env.ATLAS_E2E_PDF === 'real') return route.continue()
    await route.fulfill({
      contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n',
      headers: { 'Content-Disposition': 'attachment; filename="notatki-rpg-2026-11-29.pdf"' },
    })
  })
  const menu = page.locator('.catalog-actions summary')
  await menu.click()
  await page.getByRole('button', { name: 'Eksportuj wiedzę do PDF' }).click()
  const dialog = page.getByRole('dialog', { name: 'Eksport wiedzy do PDF' })
  await expect(dialog.getByRole('status')).toHaveText('Błąd próbny eksportu.')
  await dialog.getByRole('button', { name: 'Spróbuj ponownie' }).click()
  const download = dialog.getByRole('link', { name: 'Pobierz PDF' })
  await expect(download).toHaveAttribute('download', /^notatki-rpg-\d{4}-\d{2}-\d{2}\.pdf$/u)
  const file = page.waitForEvent('download')
  if (info.project.name === 'desktop') await download.click()
  else await download.tap()
  expect(await (await file).failure()).toBeNull()
  await dialog.getByRole('button', { name: 'Zamknij' }).click()
  await expect(dialog).toBeHidden()
})

test('note tools follow desktop selection and stay in reach on touch screens', async ({ page }, info) => {
  const touch = info.project.name !== 'desktop'
  await enter(page, 'Irena')
  await create(page, `Formaty ${randomUUID().slice(0, 8)}`)
  const editor = page.getByRole('textbox', { name: 'Treść notatki' })
  const toolbar = page.getByRole('toolbar', { name: 'Narzędzia notatki' })
  const context = page.getByRole('group', { name: 'Formatowanie zaznaczenia' })
  const formats = page.getByRole('group', { name: 'Formatowanie tekstu' })
  const blocks = page.getByRole('group', { name: 'Elementy Markdown' })
  const format = toolbar.getByRole('button', { name: 'Formatuj', exact: true })
  const insert = toolbar.getByRole('button', { name: 'Wstaw', exact: true })
  const apply = async (control: ReturnType<Page['locator']>) => {
    if (touch) await control.tap()
    else await control.click()
  }
  await replaceText(page, 'Odprawa')
  for (const _ of 'Odprawa') await page.keyboard.press('Shift+ArrowLeft')
  if (touch) {
    await expect(context).toHaveCount(0)
    expect((await toolbar.boundingBox())!.y).toBeGreaterThan((await editor.boundingBox())!.y)
    expect((await format.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await expect(format).toHaveClass(/has-selection/)
    await apply(format)
    await expect(formats).toBeVisible()
    expect((await formats.boundingBox())!.y).toBeLessThan((await toolbar.boundingBox())!.y)
    await apply(formats.getByRole('button', { name: 'Przekreślenie', exact: true }))
  } else {
    await expect(context).toBeVisible()
    await context.getByRole('button', { name: 'Przekreślenie', exact: true }).click()
    await expect(context.getByRole('button', { name: 'Przekreślenie', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Alt+F10')
    await expect(format).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(insert).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(blocks.getByRole('button', { name: 'Nagłówek 1' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(insert).toBeFocused()
    await expect(blocks).toBeHidden()
  }
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await expect(editor.locator('.cm-line').last()).toHaveText('~~Odprawa~~')
  await apply(toolbar.getByRole('button', { name: 'Cofnij', exact: true }))
  await expect(editor.locator('.cm-line').last()).toHaveText('Odprawa')
  await apply(toolbar.getByRole('button', { name: 'Ponów', exact: true }))
  await expect(editor.locator('.cm-line').last()).toHaveText('~~Odprawa~~')

  if (touch) {
    await page.setViewportSize({ width: 740, height: 255 })
    await expect(page.locator('#app')).toHaveAttribute('data-compact', '')
  }
  await apply(insert)
  if (touch) expect(await blocks.evaluate((panel) => panel.scrollHeight <= panel.clientHeight)).toBe(true)
  await apply(blocks.getByRole('button', { name: 'Cytat', exact: true }))
  await expect(editor.locator('.cm-line').last()).toHaveText('> ~~Odprawa~~')
  await apply(insert)
  await apply(blocks.getByRole('button', { name: 'Linia pozioma', exact: true }))
  await expect(editor.locator('.cm-line').filter({ hasText: /^---$/u })).toBeVisible()
  await apply(insert)
  await apply(blocks.getByRole('button', { name: 'Blok kodu', exact: true }))
  await page.keyboard.insertText('roll()')
  await page.getByRole('button', { name: 'Gotowe', exact: true }).click()
  await expect(page.locator('#note-preview blockquote s')).toHaveText('Odprawa')
  await expect(page.locator('#note-preview hr')).toBeVisible()
  await expect(page.locator('#note-preview pre code')).toContainText('roll()')
})

test('history restores a note from the diff and records a change that can be undone', async ({ page }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and touch history.')
  await enter(page, 'Kronikarz')
  const deviceToken = await page.evaluate(() => JSON.parse(localStorage.getItem('atlas.device')!))
  const headers = { 'X-Atlas-Device': deviceToken }
  const author = { 'X-Atlas-Device': randomUUID() }
  const profile = await page.request.put('/api/profile', { headers: author, data: { name: 'Skryba', color: '#93cc66' } })
  expect(profile.ok()).toBe(true)
  const name = 'Wersje ' + randomUUID().slice(0, 6)
  const created = await page.request.post('/api/notes', { headers, data: { name } })
  expect(created.ok()).toBe(true)
  const note = await created.json()
  const file = '/api/notes/file?path=' + encodeURIComponent(note.path)
  const saved = await page.request.put(file, { headers, data: { text: '**Dawny most**\n', baseRevision: note.revision } })
  expect(saved.ok()).toBe(true)
  const newer = await page.request.put(file, { headers: author, data: { text: '**Nowy most**\n', baseRevision: (await saved.json()).revision } })
  expect(newer.ok()).toBe(true)
  await choose(page, name)
  await expect(page.locator('#note-preview strong')).toHaveText('Nowy most')
  await page.locator('#note-more summary').click()
  await page.locator('#note-history-open').click()
  const history = page.getByRole('dialog', { name: 'Historia · ' + name })
  const newest = history.locator('.activity-card').first()
  await expect(newest.locator('[data-sign="−"] strong').last()).toContainText('Dawny most')
  await expect(newest.getByRole('button', { name: 'Bieżąca wersja · Po' })).toBeDisabled()
  const before = newest.getByRole('button', { name: 'Przywróć wersję sprzed zmiany' })
  page.once('dialog', (dialog) => dialog.dismiss())
  await before.click()
  expect((await (await page.request.get(file)).json()).text).toBe('**Nowy most**\n')
  page.once('dialog', (dialog) => dialog.accept())
  await before.click()
  await expect(newest.locator('summary')).toContainText('Przywrócono')
  await expect(newest.locator('summary')).toContainText('Kronikarz')
  await expect(history.locator('#note-history-status')).toHaveText('Przywrócono wersję z historii.')
  expect((await (await page.request.get(file)).json()).text).toBe('**Dawny most**\n')
  page.once('dialog', (dialog) => dialog.accept())
  await before.click()
  await expect.poll(async () => (await (await page.request.get(file)).json()).text).toBe('**Nowy most**\n')
  await expect(history.getByRole('button', { name: 'Zamknij', exact: true })).toBeEnabled()
  await history.getByRole('button', { name: 'Zamknij', exact: true }).click()
  await expect(page.locator('#note-preview strong')).toHaveText('Nowy most')
})

test('note authors align with saved changes in preview and both editors', async ({ page, browser, baseURL }, info) => {
  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await Promise.all([enter(page, 'Irena'), enter(second, 'Marek')])
    await second.getByRole('button', { name: 'Profil gracza' }).click()
    await second.getByRole('button', { name: 'Cyjan', exact: true }).click()
    await second.getByRole('button', { name: 'Zapisz profil' }).click()
    const suffix = randomUUID().slice(0, 6)
    const name = `Autorzy ${suffix}`
    const long = 'Zawijany opis ekspedycji i charakterystyczne miejsce '.repeat(3)
      + `rygiel ${suffix}. [[Katedra#Taras|Taras Katedry]]`
    const headers = async (tab: Page) => ({ 'X-Atlas-Device': await tab.evaluate(() => JSON.parse(localStorage.getItem('atlas.device')!)) })
    const irena = await headers(page)
    const marek = await headers(second)
    const created = await page.request.post('/api/notes', { data: { name }, headers: irena })
    expect(created.ok()).toBe(true)
    let note = await created.json()
    const file = `/api/notes/file?path=${encodeURIComponent(note.path)}`
    for (const text of ['Most\nTaras\nBrama', `Most\nTaras\nBrama\n${long}`]) {
      const change = await page.request.put(file, { data: { text, baseRevision: note.revision }, headers: irena })
      expect(change.ok()).toBe(true)
      note = await change.json()
    }
    await choose(page, name)
    await page.locator('#note-edit').click()
    await expect(page.locator('.cm-content')).toContainText('Taras')
    const otherEdit = await second.request.put(file, {
      data: { text: `Most\nWieża\nBrama\n${long}`, baseRevision: note.revision }, headers: marek,
    })
    expect(otherEdit.ok()).toBe(true)
    const toggle = page.getByRole('button', { name: 'Autorzy', exact: true })
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    if (info.project.name === 'desktop') await toggle.click()
    else await toggle.tap()
    const gutter = page.locator('.cm-note-authors')
    await expect(gutter.getByRole('button')).toHaveText(['Irena', 'Marek', 'Irena'])
    await expect(gutter.locator('.note-author-marker')).toHaveCount(4)
    const mark = gutter.getByRole('button', { name: 'Marek', exact: true })
    await expect(mark).toHaveCSS('border-inline-start-color', 'rgb(95, 219, 227)')
    expect((await mark.boundingBox())!.x).toBeLessThan((await page.locator('.cm-content').boundingBox())!.x)
    if (info.project.name === 'desktop') await mark.click()
    else await mark.tap()
    const details = page.locator('#note-history-list details[open]')
    await expect(details).toContainText('Marek')
    await expect(details.locator('[data-sign="+"] mark.note-history-change')).toHaveText('Wieża')
    await expect(details.locator('[data-sign="−"] mark.note-history-change')).toHaveText('Taras')
    await page.locator('#note-history-close').click()
    await gutter.getByRole('button', { name: 'Irena', exact: true }).first().click()
    await expect(details).toContainText('2 zapisy')
    await expect(details.locator('[data-sign="−"]')).toHaveCount(0)
    await page.locator('#note-history-close').click()
    await page.getByRole('button', { name: 'Markdown', exact: true }).click()
    await expect(gutter.getByRole('button')).toHaveText(['Irena', 'Marek', 'Irena'])
    await page.route('**/api/notes/file?*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue())
    await page.locator('.cm-line').filter({ hasText: /^Wieża$/u }).click()
    await page.keyboard.insertText('Szkic ')
    await expect(gutter.getByRole('button', { name: 'Marek' })).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await page.unroute('**/api/notes/file?*')
    await expect(page.locator('.cm-content')).not.toContainText('Szkic ')
    await expect(gutter.getByRole('button')).toHaveText(['Irena', 'Marek', 'Irena'])
    await page.getByRole('button', { name: 'Gotowe', exact: true }).click()
    const rail = page.getByRole('group', { name: 'Autorzy tekstu w podglądzie' })
    await expect(rail.getByRole('button')).toHaveText(['Irena', 'Marek'])
    await expect(rail.getByRole('button', { name: 'Marek' })).toHaveCSS('border-inline-start-color', 'rgb(95, 219, 227)')
    const text = page.locator('#note-preview .prose p').filter({ hasText: 'Wieża' })
    if (info.project.name === 'desktop') {
      await toggle.click()
      await expect(rail).toHaveCount(0)
      const before = (await text.boundingBox())!
      await toggle.click()
      await expect(rail).toBeVisible()
      const after = (await text.boundingBox())!
      expect(Math.abs(before.x - after.x)).toBeLessThan(1)
      expect(Math.abs(before.width - after.width)).toBeLessThan(1)
    }
    await expect.poll(async () => {
      const label = await rail.getByRole('button', { name: 'Irena' }).boundingBox()
      const paragraph = await text.boundingBox()
      return Boolean(label && paragraph && label.x + label.width <= paragraph.x && Math.abs(label.y - paragraph.y) < 2)
    }).toBe(true)
    await rail.getByRole('button', { name: 'Marek' }).click()
    await expect(details.locator('[data-sign="+"] .note-history-text')).toHaveText('Wieża')
    await page.locator('#note-history-close').click()
    await catalog(page)
    await page.getByRole('searchbox', { name: 'Szukaj w notatkach' }).fill(`rygiel ${suffix}`)
    await page.locator('.note-search-hit').click()
    await expect(page.locator('#note-preview mark.note-search-mark')).toBeInViewport()
    await expect(rail.getByRole('button')).toHaveText(['Irena', 'Marek'])
    await text.getByRole('link', { name: 'Taras Katedry' }).click()
    await expect(page.locator('#taras')).toBeVisible()
    await toggle.click()
    await expect(rail).toBeHidden()
    await expect(gutter).toHaveCount(0)
  } finally { await other.close() }
})

test('touch tools create, finish, undo, edit and remove map shapes across sessions', async ({ page, browser, baseURL }, info) => {
  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await Promise.all([enter(page, 'Irena'), enter(second, 'Marek')])
    const mapOverlay = '/api/maps/katedra/overlay'
    const read = async () => {
      const response = await page.request.get(mapOverlay)
      expect(response.status()).toBe(200)
      return response.json()
    }
    const original = await read()
    await page.locator('#map-draw').click()
    const draw = page.locator('#draw-tools')
    await draw.getByRole('button', { name: 'Trasa' }).click()
    await mapTap(page, 0.32, 0.34)
    await mapTap(page, 0.54, 0.45)
    await mapTap(page, 0.72, 0.51)
    await page.getByRole('button', { name: 'Cofnij punkt' }).click()
    await page.getByRole('button', { name: 'Zakończ' }).click()
    await expect.poll(async () => (await read()).revision).toBe(original.revision + 1)
    const route = (await read()).features.at(-1)
    expect(route.kind).toBe('route')
    expect(route.coordinates).toHaveLength(2)
    await page.locator('#map-draw').click()
    await draw.getByRole('button', { name: 'Obszar' }).click()
    await mapTap(page, 0.18, 0.3)
    await page.getByRole('button', { name: 'Anuluj', exact: true }).click()
    expect((await read()).revision).toBe(original.revision + 1)
    await page.locator('#map-draw').click()
    await draw.getByRole('button', { name: 'Obszar' }).click()
    await mapTap(page, 0.25, 0.21)
    await mapTap(page, 0.40, 0.22)
    await mapTap(page, 0.29, 0.46)
    await page.getByRole('button', { name: 'Zakończ' }).click()
    await expect.poll(async () => (await read()).revision).toBe(original.revision + 2)
    await page.locator('#map-draw').click()
    await draw.getByRole('button', { name: 'Prostokąt' }).click()
    await mapTap(page, 0.59, 0.13)
    await mapTap(page, 0.79, 0.25)
    await expect.poll(async () => (await read()).revision).toBe(original.revision + 3)
    expect((await read()).features.at(-1).kind).toBe('rectangle')
    await page.locator('#map-draw').click()
    await draw.getByRole('button', { name: 'Pinezka' }).click()
    await mapTap(page, 0.66, 0.61)
    await expect.poll(async () => (await read()).revision).toBe(original.revision + 4)
    const createdPin = (await read()).features.at(-1)
    const pinId = createdPin.id
    const pin = `.atlas-pin[data-feature-id="${pinId}"]`
    await expect(second.locator(pin)).toBeVisible()
    await page.locator(pin).click()
    await page.getByRole('button', { name: 'Edytuj', exact: true }).click()
    if (info.project.name === 'desktop') {
      const box = (await page.locator(pin).boundingBox())!
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-feature-id]')?.getAttribute('data-feature-id'), { x, y })).toBe(pinId)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x - 46, y + 25, { steps: 8 })
      await page.mouse.up()
    } else if (info.project.name === 'iphone') {
      await page.getByRole('button', { name: 'Przenieś', exact: true }).tap()
      await expect(page.getByRole('button', { name: 'Wróć do edycji' })).toBeVisible()
      await mapTap(page, 0.74, 0.56, true)
      await expect(page.getByRole('button', { name: 'Przenieś', exact: true })).toBeVisible()
    }
    const label = 'Wieża ' + info.project.name
    await page.getByLabel('Podpis').fill(label)
    await page.getByRole('combobox', { name: 'Notatka', exact: true }).selectOption('Dziennik wyprawy.md')
    await page.getByRole('button', { name: 'Zapisz zaznaczenie' }).click()
    await expect(second.locator(pin)).toHaveAttribute('title', label)
    if (['desktop', 'iphone'].includes(info.project.name)) {
      const updated = (await read()).features.find(({ id }: { id: string }) => id === pinId)
      expect(updated.coordinates).not.toEqual(createdPin.coordinates)
    }
    await second.locator(pin).click()
    await second.getByRole('button', { name: 'Otwórz notatkę' }).click()
    await expect(second.locator('#note-title')).toHaveText('Dziennik wyprawy')
    page.once('dialog', (dialog) => dialog.accept())
    await page.locator('#feature-panel summary').click()
    await page.getByRole('button', { name: 'Usuń', exact: true }).click()
    await expect.poll(async () => (await read()).features.some(({ id }: { id: string }) => id === pinId)).toBe(false)
  } finally { await other.close() }
})

test('map labels follow their shapes and the player layer', async ({ page }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and mobile maps.')
  await enter(page, 'Irena')
  const prefix = ' ' + info.project.name
  const note = info.project.name === 'iphone' ? 'Miejsca/Katedra.md' : 'Dziennik wyprawy.md'
  const features = [
    { kind: 'area', label: 'Korsarze' + prefix, coordinates: [[570, 660], [840, 660], [840, 870], [570, 870]] },
    { kind: 'route', label: 'Droga do portu' + prefix, coordinates: [[100, 450], [300, 550], [430, 550]] },
    { kind: 'rectangle', label: '', notePath: note, coordinates: [[560, 210], [840, 390]] },
    { kind: 'pin', label: '<b>Posterunek</b>' + prefix, coordinates: [200, 200] },
  ]
  const labels = page.locator('.map-feature-label')
  const featuresUrl = '/api/maps/katedra/features'
  for (const feature of features) {
    const response = await page.request.post(featuresUrl, {
      data: { id: randomUUID(), operationId: randomUUID(), author: 'Irena', feature: { ...feature, color: '#c998f0' } },
    })
    expect(response.status()).toBe(201)
  }
  for (const title of [features[0].label, features[1].label, features[3].label, note.split('/').at(-1)!.slice(0, -3)]) {
    await expect(labels.getByText(title, { exact: true })).toBeVisible()
  }
  await expect(labels.locator('b')).toHaveCount(0)
  const areaLabel = labels.getByRole('button', { name: features[0].label, exact: true })
  expect((await areaLabel.locator('span').boundingBox())!.height).toBeLessThanOrEqual(32)
  if (info.project.name === 'iphone') {
    expect((await areaLabel.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await areaLabel.tap()
  } else await areaLabel.press('Enter')
  await expect(page.locator('#feature-panel h3')).toHaveText(features[0].label)
  await page.keyboard.press('Escape')
  await expect(areaLabel).toBeFocused()
  await areaLabel.click()
  await page.getByRole('button', { name: 'Edytuj', exact: true }).click()
  await page.getByRole('button', { name: 'Przesuń cały kształt' }).click()
  await expect(page.getByRole('button', { name: 'Wróć do edycji' })).toBeVisible()
  await mapTap(page, 0.70, 0.45, info.project.name === 'iphone')
  await expect(page.getByRole('button', { name: 'Przesuń cały kształt' })).toHaveAttribute('aria-pressed', 'false')
  const updated = 'Kwatera Korsarzy' + prefix
  await page.getByLabel('Podpis').fill(updated)
  if (info.project.name === 'desktop') await page.keyboard.press('ControlOrMeta+s')
  else await page.getByRole('button', { name: 'Zapisz zaznaczenie' }).click()
  const updatedLabel = labels.getByText(updated, { exact: true })
  await expect(areaLabel).toHaveCount(0)
  await expect(page.locator('#map-status')).toHaveText('Warstwa zsynchronizowana')
  await expect(updatedLabel).toHaveCount(1)
  await expect(updatedLabel).toBeVisible()
  const overlay = await (await page.request.get('/api/maps/katedra/overlay')).json()
  const moved = overlay.features.find(({ label }: { label: string }) => label === updated)
  expect(moved.coordinates[0][1]).toBeLessThan(550)
  await page.locator('#layer-toggle').click()
  const playerLayer = page.getByRole('checkbox', { name: 'Warstwa graczy', exact: true })
  await playerLayer.uncheck()
  await expect(updatedLabel).toBeHidden()
  await playerLayer.check()
  await expect(updatedLabel).toBeVisible()
  await page.locator('#layer-toggle').click()
  await expect(updatedLabel).toBeVisible()
})

test('map layers stay shared while visibility, labels and pin icons work on touch and desktop', async ({ page, browser, baseURL }, info) => {
  const context = await browser.newContext({ baseURL })
  try {
    const other = await context.newPage()
    await Promise.all([enter(page, 'Irena'), enter(other, 'Marek')])
    const touch = info.project.name !== 'desktop'
    const uid = randomUUID().slice(0, 6)
    const tactical = `Bastion ${uid}`
    const patrol = `Patrol ${uid}`
    const text = `Punkt odprawy ${uid}`
    const panel = page.getByRole('region', { name: 'Warstwy mapy' })
    const open = () => page.locator('#layer-toggle').click()
    const close = () => panel.getByRole('button', { name: 'Zamknij', exact: true }).click()
    const row = (name: string) => panel.locator('.map-layer-row').filter({ has: page.getByRole('checkbox', { name, exact: true }) })
    async function addLayer(name: string) {
      await panel.getByRole('button', { name: /Nowa warstwa/ }).click()
      await panel.getByLabel('Nazwa warstwy').fill(name)
      await panel.getByRole('button', { name: 'Zapisz warstwę' }).click()
      await expect(row(name).getByRole('button', { name: 'Aktywna' })).toBeVisible()
    }
    await open()
    await addLayer(tactical)
    await addLayer(patrol)
    await row(tactical).getByLabel(`Opcje warstwy ${tactical}`).click()
    await row(tactical).getByRole('button', { name: 'Przesuń w górę' }).click()
    await expect(panel.getByRole('checkbox').first()).toHaveAccessibleName(tactical)
    await row(tactical).getByRole('button', { name: 'Rysuj tutaj' }).click()
    await close()
    await page.locator('#map-draw').click()
    await page.locator('#draw-tools').getByRole('button', { name: /Tekst/ }).click()
    await mapTap(page, .31, .33, touch)
    await page.getByRole('dialog', { name: 'Tekst na mapie' }).getByLabel('Napis').fill(text)
    await page.getByRole('button', { name: 'Dodaj tekst' }).click()
    const marker = page.locator('.atlas-text').filter({ hasText: text })
    await expect(marker).toBeVisible()
    await expect(page.locator('#map-status')).toHaveText('Warstwa zsynchronizowana')
    if (touch) await marker.tap()
    else await marker.click()
    const details = page.locator('#feature-panel')
    await details.getByRole('button', { name: 'Edytuj', exact: true }).click()
    await details.getByLabel('Opis', { exact: true }).fill('Opis działań zwiadu.')
    await details.getByRole('combobox', { name: 'Warstwa', exact: true }).selectOption({ label: patrol })
    await details.getByRole('button', { name: 'Zapisz zaznaczenie' }).click()
    await expect(details).toContainText('Opis działań zwiadu.')
    await page.locator('#map-draw').click()
    await page.locator('#draw-tools').getByRole('button', { name: /Pinezka/ }).click()
    await page.getByRole('button', { name: /Ikona.*Klasyczna/ }).click()
    const icon = page.getByRole('dialog', { name: 'Ikona pinezki' }).getByRole('button', { name: 'Bastion', exact: true })
    await expect(icon.locator('img')).toHaveJSProperty('complete', true)
    await icon.click()
    await mapTap(page, .51, .38, touch)
    let pinId = ''
    await expect.poll(async () => {
      const { features } = await (await page.request.get('/api/maps/katedra/overlay')).json()
      const latest = features.at(-1)
      pinId = latest?.id ?? ''
      return latest?.iconId
    }).toBe('bastion')
    await expect(page.locator(`.atlas-pin[data-feature-id="${pinId}"] .marker-glyph`)).toBeVisible()
    await open()
    await row(patrol).getByRole('checkbox').uncheck()
    await expect(marker).toBeHidden()
    await expect(other.locator('.atlas-text').filter({ hasText: text })).toBeVisible()
    await page.reload()
    await page.locator('#layer-toggle').click()
    await expect(row(patrol).getByRole('checkbox')).not.toBeChecked()
    await row(patrol).getByRole('checkbox').check()
    await expect(marker).toBeVisible()
    await close()
    await page.locator('#map-draw').click()
    await page.locator('#draw-tools').getByRole('button', { name: /Tekst/ }).click()
    await mapTap(page, .23, .27, touch)
    const draft = page.getByRole('dialog', { name: 'Tekst na mapie' })
    await draft.getByLabel('Napis').fill(`Szkic ${uid}`)
    const current = await (await other.request.get('/api/maps/katedra/overlay')).json()
    const layerId = current.layers.find(({ name }: { name: string }) => name === tactical).id
    const deleted = await other.request.patch('/api/maps/katedra/layers', {
      data: { action: 'delete', id: layerId, baseLayerRevision: current.layerRevision, operationId: randomUUID() },
    })
    expect(deleted.status()).toBe(200)
    await draft.getByRole('button', { name: 'Dodaj tekst' }).click()
    const conflicts = page.locator('#map-conflicts')
    await conflicts.getByRole('combobox', { name: 'Nowa warstwa' }).selectOption({ label: patrol })
    await conflicts.getByRole('button', { name: 'Zapisz w tej warstwie' }).click()
    await expect(other.locator('.atlas-text').filter({ hasText: `Szkic ${uid}` })).toBeVisible()
  } finally { await context.close() }
})

test('map drawing and note saving can use the documented keyboard shortcuts', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Uses desktop keyboard shortcuts.')
  await enter(page, 'Irena')
  const help = page.getByRole('button', { name: 'Skróty klawiaturowe' })
  await help.click()
  await expect(page.getByRole('dialog', { name: 'Skróty klawiaturowe' })).toContainText('Backspace')
  await page.keyboard.press('Escape')
  await expect(help).toBeFocused()
  const canvas = page.locator('#map-canvas')
  const read = async () => (await page.request.get('/api/maps/katedra/overlay')).json()
  const revision = (await read()).revision
  await canvas.press('2')
  await expect(page.locator('#draw-actions')).toContainText('Trasa')
  await mapTap(page, 0.22, 0.59)
  await mapTap(page, 0.38, 0.58)
  await mapTap(page, 0.56, 0.54)
  await canvas.press('Backspace')
  await canvas.press('Enter')
  await expect.poll(async () => (await read()).revision).toBe(revision + 1)
  expect((await read()).features.at(-1).coordinates).toHaveLength(2)
  await canvas.press('3')
  await canvas.press('Escape')
  await expect(page.locator('#draw-actions')).toBeHidden()
  await create(page, 'Skróty ' + randomUUID().slice(0, 6))
  await replaceText(page, 'Zapis ze skrótu')
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT'
    && response.url().includes('/api/notes/file') && response.ok())
  await page.keyboard.press('ControlOrMeta+s')
  await saved
  await expect(page.locator('#note-status')).toHaveText('Zapisano')
})

test('mobile navigation and editing controls fit a 320-pixel screen and a short keyboard viewport', async ({ page }, info) => {
  test.skip(!['iphone', 'android'].includes(info.project.name), 'Uses a phone viewport.')
  await page.setViewportSize({ width: 320, height: 680 })
  await enter(page, 'Mobilny')
  const navigation = page.locator('.masthead')
  const mapFooter = page.locator('.map-footer')
  const add = mapFooter.getByRole('button', { name: /Dodaj/u })
  await expect(add).toBeInViewport()
  expect((await add.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  const mapBounds = (await mapFooter.boundingBox())!
  expect((await navigation.boundingBox())!.y).toBeGreaterThanOrEqual(mapBounds.y + mapBounds.height - 1)
  await add.tap()
  const tools = page.locator('#draw-tools')
  await expect(tools.getByRole('button', { name: 'Pinezka' })).toBeInViewport()
  expect((await tools.boundingBox())!.y).toBeLessThan(mapBounds.y)
  await add.tap()
  await choose(page, 'Dziennik wyprawy')
  const catalogButton = page.getByRole('button', { name: 'Katalog notatek' })
  await expect(catalogButton).toHaveText('Katalog')
  await expect(catalogButton).toBeInViewport()
  expect((await catalogButton.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect((await page.locator('.notes-area .work-heading').boundingBox())!.height).toBeLessThanOrEqual(92)
  await page.locator('#note-edit').tap()
  await expect(page.locator('.cm-content')).toBeFocused()
  const toolbar = page.locator('#markdown-tools')
  await expect(toolbar.getByRole('button', { name: 'Ponów' })).toBeInViewport()
  expect(await toolbar.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { value: 265, configurable: true })
    viewport.dispatchEvent(new Event('resize'))
  })
  await expect(navigation).toBeHidden()
  await expect(page.getByRole('button', { name: 'Gotowe', exact: true })).toBeInViewport()
  const toolsBounds = (await toolbar.boundingBox())!
  expect(toolsBounds.y + toolsBounds.height).toBeLessThanOrEqual(266)
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Reflect.deleteProperty(viewport, 'height')
    viewport.dispatchEvent(new Event('resize'))
  })
  await expect(navigation).toBeVisible()
  await navigation.getByRole('button', { name: 'Profil gracza' }).tap()
  const profile = page.getByRole('dialog', { name: 'Notatki RPG' })
  await expect(profile.locator('#nick-cancel')).toBeFocused()
  await profile.getByRole('button', { name: 'Skróty klawiaturowe' }).tap()
  const shortcuts = page.getByRole('dialog', { name: 'Skróty klawiaturowe' })
  await shortcuts.getByRole('button', { name: 'Zamknij' }).tap()
  await expect(profile).toBeVisible()
})

test('mobile note panes scroll without passing a downward pull to the page', async ({ page }, info) => {
  test.skip(!['iphone', 'android'].includes(info.project.name), 'Uses touch and the compact layout.')
  await enter(page, 'Czytelnik')
  const name = 'Kronika ' + randomUUID().slice(0, 6)
  const created = await page.request.post('/api/notes', { data: { name } })
  const note = await created.json()
  const saved = await page.request.put('/api/notes/file?path=' + encodeURIComponent(note.path), {
    data: { baseRevision: note.revision, text: 'Jeden wiersz kroniki.\n\n'.repeat(85) },
  })
  expect(saved.ok()).toBe(true)
  await choose(page, name)

  const swipe = (pane: Locator, dx: number, dy: number, fingers = 1) => pane.evaluate((node, move) => {
    const send = (type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      const touch = { identifier: 1, clientX: x, clientY: y }
      Object.defineProperty(event, 'touches', { value: move.fingers === 1 ? [touch] : [touch, { ...touch, identifier: 2 }] })
      return !node.dispatchEvent(event)
    }
    send('touchstart', 70, 120)
    return send('touchmove', 70 + move.dx, 120 + move.dy)
  }, { dx, dy, fingers })

  const preview = page.locator('#note-preview')
  await expect(page.locator('html')).toHaveCSS('overscroll-behavior-y', 'none')
  await expect(preview).toHaveCSS('overscroll-behavior-y', 'contain')
  expect(await swipe(preview, 0, 60)).toBe(true)
  expect(await swipe(preview, 0, -60)).toBe(false)
  expect(await swipe(preview, 65, 10)).toBe(false)
  expect(await swipe(preview, 0, 60, 2)).toBe(false)

  await preview.locator('.prose p').nth(20).scrollIntoViewIfNeeded()
  await expect.poll(() => preview.evaluate((node) => node.scrollTop)).toBeGreaterThan(100)
  expect(await swipe(preview, 0, 60)).toBe(false)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)

  await page.locator('#note-edit').tap()
  const editor = page.locator('#note-editor .cm-scroller')
  await expect(editor).toHaveCSS('overscroll-behavior-y', 'contain')
  await editor.evaluate((node) => { node.scrollTop = 0 })
  expect(await swipe(editor, 0, 60)).toBe(true)
  expect(await swipe(editor, 0, -60)).toBe(false)
})

test('mobile catalogs dismiss on an outside tap and return focus', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone', 'Uses the narrow touch layout.')
  await enter(page, 'Irena')
  const show = page.locator('#maps-show')
  await show.tap()
  await expect(page.locator('#maps-hide')).toBeFocused()
  const scrim = page.locator('#maps .sidebar-scrim')
  const panel = page.locator('#maps-panel')
  const { y, width } = (await scrim.boundingBox())!
  const panelTop = (await panel.boundingBox())!.y
  expect(panelTop - y).toBeGreaterThanOrEqual(44)
  await scrim.tap({ position: { x: width / 2, y: (panelTop - y) / 2 } })
  await expect(panel).toBeHidden()
  await expect(show).toBeFocused()
  await page.getByRole('button', { name: 'Notatki', exact: true }).tap()
  await page.locator('#notes-show').tap()
  await page.keyboard.press('Escape')
  await expect(page.locator('#notes-panel')).toBeHidden()
  await expect(page.locator('#notes-show')).toBeFocused()
})

test('the note theme follows the browser preference after reload', async ({ page }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and mobile themes.')
  await enter(page, 'Irena')
  await choose(page, 'Dziennik wyprawy')
  const root = page.locator('html')
  const paper = page.locator('#note-preview')
  const light = await paper.evaluate((el) => getComputedStyle(el).backgroundColor)
  const profile = page.getByRole('button', { name: 'Profil gracza' })
  await expect(root).toHaveAttribute('data-theme', 'light')
  await profile.click()
  await page.getByRole('button', { name: 'Ciemny', exact: true }).click()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.locator('#nick-cancel').click()
  await expect(paper).not.toHaveCSS('background-color', light)
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('#note-title')).toHaveText('Dziennik wyprawy')
  await profile.click()
  await page.getByRole('button', { name: 'Jasny', exact: true }).click()
  await page.locator('#nick-cancel').click()
  await expect(paper).toHaveCSS('background-color', light)
})

test('draft and idempotent map operation recover after a lost connection', async ({ page, browser, baseURL }, info) => {
  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await Promise.all([enter(page, 'Irena'), enter(second, 'Marek')])
    const name = 'Szkic ' + info.project.name + ' ' + randomUUID().slice(0, 6)
    await create(page, name)
    await page.route('**/api/notes/file?*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue())
    await replaceText(page, 'Szkic po utracie połączenia.')
    await expect(page.locator('#note-status')).toHaveText('Brak połączenia z serwerem.')
    await choose(second, name)
    await expect(second.locator('#note-preview')).toContainText('Ta notatka jest pusta.')
    // Load the page again while the write still fails. The draft comes from browser storage.
    await page.reload()
    await expect(page.locator('.cm-content')).toContainText('Szkic po utracie połączenia.')
    await page.unroute('**/api/notes/file?*')
    await expect(second.locator('#note-preview')).toContainText('Szkic po utracie połączenia.')

    await page.getByRole('button', { name: 'Mapy', exact: true }).click()
    await expect(page.locator('#map-title')).toHaveText('Centralne miasto')
    const number = (await (await page.request.get('/api/maps/katedra/overlay')).json()).features.length
    let fail = true
    await page.route('**/api/maps/katedra/features', async (route) => {
      if (fail) {
        const committed = await route.fetch()
        expect(committed.ok()).toBeTruthy()
        await route.abort()
      } else await route.continue()
    })
    await page.locator('#map-draw').click()
    await page.locator('#draw-tools').getByRole('button', { name: 'Pinezka' }).click()
    await mapTap(page, 0.54, 0.64)
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('atlas.operation.')).length)).toBe(1)
    fail = false
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('atlas.operation.')).length)).toBe(0)
    const saved = await (await page.request.get('/api/maps/katedra/overlay')).json()
    expect(saved.features).toHaveLength(number + 1)
    const pin = saved.features.at(-1)
    await page.request.delete('/api/maps/katedra/features/' + pin.id, {
      data: { operationId: randomUUID(), baseVersion: pin.version },
    })
  } finally { await other.close() }
})

test('note conflicts preserve both versions and only write the merged draft explicitly', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'The protocol is covered once across independent browser sessions.')
  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await Promise.all([enter(page, 'Irena'), enter(second, 'Marek')])
    const name = 'Konflikt ' + randomUUID().slice(0, 6)
    await create(page, name)
    await page.route('**/api/notes/file?*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue())
    await replaceText(page, 'Wersja Ireny')
    await expect(page.locator('#note-status')).toHaveText('Brak połączenia z serwerem.')
    await choose(second, name)
    await second.getByRole('button', { name: 'Edytuj', exact: true }).click()
    await replaceText(second, 'Wersja Marka')
    await expect(second.locator('#note-status')).toHaveText('Zapisano')
    await page.unroute('**/api/notes/file?*')
    await expect(page.locator('#note-status')).toHaveText('Konflikt')
    await expect(page.locator('#note-message')).toContainText('Wersja Ireny')
    await expect(page.locator('#note-message')).toContainText('Wersja Marka')
    await page.getByRole('button', { name: 'Scal ręcznie' }).click()
    await expect(page.locator('#merge-reference')).toContainText('Wersja Marka')
    await replaceText(page, 'Wersja Ireny i Marka')
    await expect(page.locator('#note-status')).toHaveText('Niezapisane')
    await page.locator('#note-more summary').click()
    await page.getByRole('button', { name: 'Zapisz teraz', exact: true }).click()
    await expect(second.locator('.cm-content')).toContainText('Wersja Ireny i Marka')
  } finally { await other.close() }
})

test('confirmed note deletion removes the shared note and preserves the other player’s draft', async ({ page, browser, baseURL }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers Chromium and WebKit/mobile.')
  const other = await browser.newContext({ baseURL })
  try {
    const second = await other.newPage()
    await Promise.all([enter(page, 'Irena'), enter(second, 'Marek')])
    const name = 'Kosz ' + randomUUID().slice(0, 6)
    await create(page, name)
    await replaceText(page, 'Wersja wspólna')
    await expect(page.locator('#note-status')).toHaveText('Zapisano')
    await page.getByRole('button', { name: 'Gotowe', exact: true }).click()
    const remove = page.getByRole('button', { name: 'Usuń notatkę', exact: true })
    await page.locator('#note-more summary').click()
    page.once('dialog', (dialog) => dialog.dismiss())
    await remove.click()
    await expect(page.locator('#note-preview')).toContainText('Wersja wspólna')

    await choose(second, name)
    await second.getByRole('button', { name: 'Edytuj', exact: true }).click()
    await second.route('**/api/notes/file?*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue())
    await replaceText(second, 'Niezapisany szkic Marka')
    await second.locator('#note-more summary').click()
    await expect(second.getByRole('button', { name: 'Usuń notatkę', exact: true })).toBeDisabled()

    await page.locator('#note-more summary').click()
    page.once('dialog', (dialog) => dialog.accept())
    await remove.click()
    await expect(page.locator('#note-status')).toHaveText('Notatka została przeniesiona do kosza.')
    const url = '/api/notes/file?path=' + encodeURIComponent(name + '.md')
    expect((await page.request.get(url)).status()).toBe(404)
    await expect(second.getByRole('button', { name: 'Pobierz szkic' })).toBeVisible()
    await expect(second.locator('.cm-content')).toContainText('Niezapisany szkic Marka')
    await catalog(second)
    await expect(second.locator('#notes-list section')).toContainText(name)
  } finally { await other.close() }
})

test('the same browser restores the last saved profile across tabs and stale local copies', async ({ page }) => {
  const second = await page.context().newPage()
  const currentProfile = (tab: Page) => tab.evaluate(() => ({
    device: JSON.parse(localStorage.getItem('atlas.device') ?? 'null'),
    player: JSON.parse(localStorage.getItem('atlas.player') ?? 'null'),
  }))
  try {
    await second.goto('/')
    await expect(second.getByLabel('Twój nick')).toBeVisible()
    await enter(page, 'Irena')
    await expect(second.locator('#nick-name')).toHaveText('Irena')
    const original = await currentProfile(page)
    expect(original.device).toBeTruthy()
    expect(await currentProfile(second)).toEqual(original)

    await page.getByRole('button', { name: 'Profil gracza' }).click()
    await page.getByLabel('Twój nick').fill('Irka')
    await page.locator('#profile-color').fill('#5fdbe3')
    await page.getByRole('button', { name: 'Zapisz profil' }).click()
    await second.bringToFront()
    await expect(second.locator('#nick-name')).toHaveText('Irka')
    await expect(second.locator('#nick-show .profile-dot')).toHaveCSS('background-color', 'rgb(95, 219, 227)')
    const saved = { device: original.device, player: { id: original.player.id, name: 'Irka', color: '#5fdbe3' } }
    expect(await currentProfile(second)).toEqual(saved)

    await second.evaluate(() => localStorage.setItem('atlas.player', JSON.stringify({
      id: '5a68b295-07d7-4545-bacb-137f82a0afeb', name: 'Inny profil', color: '#000000',
    })))
    await second.reload()
    await expect(second.locator('#nick-name')).toHaveText('Irka')
    await expect(second.getByLabel('Twój nick')).toBeHidden()
    await expect(second.locator('#nick-show .profile-dot')).toHaveCSS('background-color', 'rgb(95, 219, 227)')
    expect(await currentProfile(second)).toEqual(saved)
  } finally { await second.close() }
})

test('player colors preview, restore and identify changes across browsers', async ({ page, browser, baseURL }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers Chromium and mobile WebKit.')
  const other = await browser.newContext({ baseURL })
  const second = await other.newPage()
  async function join(tab: Page, name: string, color: string) {
    await tab.goto('/')
    await tab.getByLabel('Twój nick').fill(name)
    await tab.getByRole('button', { name: color, exact: true }).click()
    await expect(tab.locator('#profile-preview-name')).toHaveText(name)
    await tab.getByRole('button', { name: 'Wejdź' }).click()
    await expect(tab.locator('#map-title')).toHaveText('Centralne miasto')
  }
  try {
    await Promise.all([join(page, 'Irena', 'Cyjan'), join(second, 'Marek', 'Malina')])
    await expect(page.locator('#nick-show .profile-dot')).toHaveCSS('background-color', 'rgb(95, 219, 227)')
    await page.evaluate(() => localStorage.removeItem('atlas.player'))
    await page.reload()
    await expect(page.locator('#nick-name')).toHaveText('Irena')
    await expect(page.locator('#profile-swatches button')).toHaveCount(18)
    const name = 'Profil ' + randomUUID().slice(0, 6)
    await create(page, name)
    await replaceText(page, 'Znaleziono ślad')
    await expect(page.locator('#note-status')).toHaveText('Zapisano')
    await choose(second, name)
    await second.getByRole('button', { name: 'Edytuj', exact: true }).click()
    await replaceText(second, 'Drzwi otwarte')
    await expect(second.locator('#note-status')).toHaveText('Zapisano')
    await page.locator('#note-more summary').click()
    await page.getByRole('button', { name: 'Historia', exact: true }).click()
    const history = page.locator('#note-history-list')
    await expect(history).toContainText('Marek')
    await expect(history).toContainText('Irena')
    await expect(history.locator('details').first()).toHaveCSS('border-inline-start-color', 'rgb(241, 99, 129)')
    await expect(history.locator('.note-history-text').first()).toHaveText('Znaleziono ślad')
    await expect(history.locator('.note-history-text').nth(1)).toHaveText('Drzwi otwarte')
    await page.locator('#note-history-close').click()

    await page.getByRole('button', { name: 'Mapy', exact: true }).click()
    await page.locator('#map-draw').click()
    await page.locator('#draw-tools').getByRole('button', { name: 'Pinezka' }).click()
    await mapTap(page, info.project.name === 'iphone' ? 0.73 : 0.48, 0.55)
    const createdPin = page.locator('.atlas-pin').last()
    await expect(createdPin.locator('.map-pin')).toHaveCSS('background-color', 'rgb(95, 219, 227)')
    const pinId = await createdPin.getAttribute('data-feature-id')
    const pinSelector = `.atlas-pin[data-feature-id="${pinId}"]`
    const pin = page.locator(pinSelector)
    const secondPin = second.locator(pinSelector)
    await second.getByRole('button', { name: 'Mapy', exact: true }).click()
    await secondPin.click()
    await second.getByRole('button', { name: 'Edytuj', exact: true }).click()
    await second.getByLabel('Podpis').fill('Wejście')
    await second.getByRole('button', { name: 'Zapisz zaznaczenie' }).click()
    await expect(pin).toHaveAccessibleName('Wejście')
    await expect(pin.locator('.map-pin')).toHaveCSS('background-color', 'rgb(95, 219, 227)')
    await pin.click()
    await expect(page.locator('#feature-panel')).toContainText('Marek')

    await second.getByRole('button', { name: 'Edytuj', exact: true }).click()
    await second.getByRole('button', { name: 'Zmień kolor', exact: true }).click()
    const colors = second.getByRole('dialog', { name: 'Kolor zaznaczenia' })
    await colors.getByRole('button', { name: 'Lilia', exact: true }).click()
    await expect(colors.locator('.profile-dot')).toHaveCSS('background-color', 'rgb(201, 152, 240)')
    await colors.getByRole('button', { name: 'Zastosuj kolor' }).click()
    await expect(secondPin.locator('.map-pin')).toHaveCSS('background-color', 'rgb(201, 152, 240)')
    await second.getByRole('button', { name: 'Zapisz zaznaczenie' }).click()
    await expect(pin.locator('.map-pin')).toHaveCSS('background-color', 'rgb(201, 152, 240)')

    await second.getByRole('button', { name: 'Profil gracza' }).click()
    await second.locator('#profile-color').fill('#bded5a')
    await expect(second.locator('#profile-preview .profile-dot')).toHaveCSS('background-color', 'rgb(189, 237, 90)')
    await second.getByRole('button', { name: 'Zapisz profil' }).click()
    await expect(page.locator('#feature-panel .player-badge').last()).toHaveAttribute('style', /#bded5a/)
    await expect(pin.locator('.map-pin')).toHaveCSS('background-color', 'rgb(201, 152, 240)')

    await page.locator('#map-draw').click()
    await page.getByRole('button', { name: 'Kolor rysowania', exact: true }).click()
    const drawColors = page.getByRole('dialog', { name: 'Kolor zaznaczenia' })
    await drawColors.getByRole('button', { name: 'Mandarynka', exact: true }).click()
    await drawColors.getByRole('button', { name: 'Zastosuj kolor' }).click()
    await page.locator('#draw-tools').getByRole('button', { name: 'Pinezka' }).click()
    await mapTap(page, 0.32, 0.62)
    await expect(page.locator('.atlas-pin').last().locator('.map-pin')).toHaveCSS('background-color', 'rgb(246, 153, 82)')
    await page.locator('#map-draw').click()
    await expect(page.locator('#map-draw-color .profile-dot')).toHaveCSS('background-color', 'rgb(95, 219, 227)')
    await expect(page.locator('#map-status')).toHaveText('Warstwa zsynchronizowana')
  } finally { await other.close() }
})

test('a pinch zooms the map without adding a vertex in drawing mode', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'android', 'Uses Chromium touch input through CDP.')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enter(page, 'Olek')
  const map = page.locator('.map-source')
  const client = await context.newCDPSession(page)
  const overlay = async () => (await page.request.get('/api/maps/katedra/overlay')).json()

  async function pinch() {
    const canvas = (await page.locator('#map-canvas').boundingBox())!
    const x = canvas.x + canvas.width / 2
    const y = canvas.y + canvas.height / 2
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x - 38, y, id: 1 }, { x: x + 38, y, id: 2 }] })
    for (const delta of [53, 70, 87]) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - delta, y, id: 1 }, { x: x + delta, y, id: 2 }] })
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  const before = (await map.boundingBox())!.width
  const revision = (await overlay()).revision
  await pinch()
  await expect.poll(async () => (await map.boundingBox())!.width).toBeGreaterThan(before * 1.25)
  await page.locator('#map-draw').click()
  await page.locator('#draw-tools').getByRole('button', { name: 'Pinezka' }).click()
  await page.getByRole('button', { name: 'Dopasuj mapę' }).click()
  const drawWidth = (await map.boundingBox())!.width
  await pinch()
  await expect.poll(async () => (await map.boundingBox())!.width).toBeGreaterThan(drawWidth * 1.25)
  await expect(page.locator('#draw-actions')).toContainText('wstawić pinezkę')
  expect((await overlay()).revision).toBe(revision)
})

test('players can attach a photo and paste an image into either note editor', async ({ page }, info) => {
  test.skip(!['desktop', 'iphone'].includes(info.project.name), 'Covers desktop and touch photo insertion.')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6ioAAAAASUVORK5CYII=', 'base64')
  const name = 'Zdjęcia ' + info.project.name
  await enter(page, 'Fotograf ' + info.project.name)
  await create(page, name)
  await page.getByRole('button', { name: 'Wstaw', exact: false }).first().click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Zdjęcie', exact: false }).click()
  await (await chooser).setFiles({ name: 'Ręczny szkic.png', mimeType: 'image/png', buffer: png })
  await expect(page.locator('.cm-content')).toContainText('Ręczny szkic')
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page.locator('.cm-content').evaluate((editor, bytes) => {
    const data = new DataTransfer()
    data.items.add(new File([Uint8Array.from(bytes)], 'Wklejony szkic.png', { type: 'image/png' }))
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [...png])
  await expect(page.locator('.cm-content')).toContainText('Wklejony szkic')
  await page.getByRole('button', { name: 'Gotowe', exact: true }).click()
  for (const label of ['Ręczny szkic', 'Wklejony szkic']) {
    const image = page.locator('#note-preview').getByRole('img', { name: label })
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1)
  }
  await expect.poll(async () => {
    const result = await page.request.get('/api/notes/file', { params: { path: name + '.md' } })
    return (await result.json()).text
  }).toMatch(/!\[Wklejony szkic\]\(\.\/Za%C5%82%C4%85czniki\//u)
})
