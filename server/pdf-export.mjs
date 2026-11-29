import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path/posix'
import { fileURLToPath } from 'node:url'
import { CORE_SCHEMA, load } from 'js-yaml'
import { md, escape, fragmentKey, splitFrontmatter } from '../shared/markdown.mjs'
import { colorOwner } from '../shared/map-colors.mjs'
import { featureLayerId, markerIcons, playerLayer, shapeNames } from '../shared/map-layers.mjs'
import { downloadName, productName } from '../shared/brand.mjs'
import { HttpError } from './files.mjs'

const stylesheet = new URL('./pdf-export.css', import.meta.url)
const coverIcon = new URL('../shared/dark-heresy-2-icon.png', import.meta.url)
const worker = fileURLToPath(new URL('./pdf-render.py', import.meta.url))
const sort = new Intl.Collator('pl', { numeric: true }).compare
const noteName = (path) => basename(path).replace(/\.md$/iu, '')
const xml = (value) => escape(String(value))
const dateFormat = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'long', timeZone: 'Europe/Warsaw' })
const filenameDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' })
const link = (id, title) => `<a href="#${id}">${xml(title)}</a>`
const tocEntry = (id, title) => `<li>${link(id, title)}</li>`

function tags(yaml) {
  try {
    const values = load(yaml, { schema: CORE_SCHEMA })?.tags
    return (Array.isArray(values) ? values : [values]).filter((value) => typeof value === 'string').slice(0, 20)
      .map((tag) => `<span class="tag">${xml(tag.startsWith('#') ? tag : '#' + tag)}</span>`).join(' ')
  } catch { return '' }
}

function atlasMap(map, notes, players, image, id, usedIcons) {
  const { width, height, title, features } = map
  const center = ([x, y]) => [x, height - y]
  const shapes = []
  const markers = []
  const layers = map.layers ?? [playerLayer]
  const entries = new Map(layers.map((layer) => [layer.id, []]))
  const occupied = []
  const order = new Map(layers.map((layer, index) => [layer.id, index]))
  const ordered = [...features].sort((a, b) => order.get(featureLayerId(a)) - order.get(featureLayerId(b)))
  ordered.forEach((feature, index) => {
    const n = index + 1
    const entry = `${id}-shape-${n}`
    const owner = colorOwner(feature)
    const requested = (owner && (players.get(owner.id)?.color ?? owner.color)) || feature.color
    const color = /^#[\da-f]{6}$/iu.test(requested) ? requested : '#875231'
    const points = (feature.kind === 'pin' || feature.kind === 'text' ? [feature.coordinates] : feature.coordinates).map(center)
    const xs = points.map(([x]) => x)
    const ys = points.map(([, y]) => y)
    const left = Math.min(...xs), top = Math.min(...ys)
    const boxWidth = Math.max(...xs) - left, boxHeight = Math.max(...ys) - top
    const drawing = []
    if (feature.kind === 'pin' || feature.kind === 'text') drawing.push(`<circle cx="${left}" cy="${top}" r="${width * .008}" fill="${color}"/>`)
    else if (feature.kind === 'rectangle') drawing.push(`<rect x="${left}" y="${top}" width="${boxWidth}" height="${boxHeight}" stroke="${color}" fill="${color}"/>`)
    else {
      const tag = feature.kind === 'area' ? 'polygon' : 'polyline'
      drawing.push(`<${tag} points="${points.map(([x, y]) => `${x},${y}`).join(' ')}" stroke="${color}" fill="${feature.kind === 'area' ? color : 'none'}"/>`)
    }
    const routeMidpoint = feature.kind === 'route' ? points[Math.floor(points.length / 2)] : undefined
    const anchor = routeMidpoint ?? [left + boxWidth / 2, top + boxHeight / 2]
    const [x, y] = anchor.map((v, i) => v / [width, height][i] * 100)
    const clamp = (v) => Math.max(3, Math.min(97, v))
    let position = [clamp(x), clamp(y)]
    for (const [dx, dy] of [[0, 0], [4, 0], [0, 4], [-4, 0], [0, -4], [4, 4], [-4, -4], [8, 0], [0, 8]]) {
      const candidate = [clamp(x + dx), clamp(y + dy)]
      if (occupied.some(([px, py]) => Math.hypot(px - candidate[0], py - candidate[1]) < 3.8)) continue
      position = candidate
      break
    }
    occupied.push(position)
    const [px, py] = position
    if (Math.hypot(x - px, y - py) > 1) {
      drawing.push(`<line x1="${anchor[0]}" y1="${anchor[1]}" x2="${px * width / 100}" y2="${py * height / 100}" stroke-dasharray="4 3"/>`)
    }
    shapes.unshift(drawing.join(''))
    const note = notes.get(feature.notePath)
    const label = feature.label || (note ? noteName(feature.notePath) : shapeNames[feature.kind])
    markers.push(`<a class="map-number" href="#${entry}" style="left:${px}%;top:${py}%;border-color:${color}">${n}</a>`)
    const destination = note ? ` · ${link(note.id, noteName(feature.notePath))}`
      : feature.notePath ? ' · Notatka niedostępna' : ''
    const icon = feature.kind === 'pin' && feature.iconId !== 'classic' && Object.hasOwn(markerIcons, feature.iconId) ? feature.iconId : ''
    if (icon) usedIcons.add(icon)
    const glyph = icon ? `<img class="legend-marker" src="atlas-image:marker-${icon}" alt="${xml(markerIcons[icon])}"> ` : ''
    const description = feature.description ? `<p class="legend-description">${xml(feature.description)}</p>` : ''
    entries.get(featureLayerId(feature))?.push(`<li id="${entry}"><span class="legend-index">${n}.</span>${glyph}<strong>${xml(label)}</strong> <span class="subtle">${xml(shapeNames[feature.kind])}${destination}</span>${description}</li>`)
  })
  const legend = layers.map(({ id: key, name }) => {
    const items = entries.get(key)
    return items.length ? `<h3 class="legend-layer">${xml(name)}</h3><ol class="legend">${items.join('')}</ol>` : ''
  }).join('')
  const frameWidth = Math.min(168, 158 * width / height)
  return `<section class="map-sheet"><h2 id="${id}">${xml(title)}</h2>
    <div class="map-frame" style="width:${frameWidth}mm;height:${frameWidth * height / width}mm">
      <img src="${image}" alt="${xml(title)}">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%">
        <g stroke="#fff3d4" stroke-width="${width * .003}" fill-opacity=".3">${shapes.join('')}</g>
      </svg>${markers.join('')}
    </div>
    ${legend || '<p class="subtle">Mapa bez zaznaczeń.</p>'}
    ${link('spis', 'Wróć do spisu treści')}</section>`
}

export function formatExport(index, saved, maps, players, origin, date, css) {
  const images = new Map()
  const picture = (path) => {
    if (!images.has(path)) images.set(path, { id: `ilustracja-${images.size + 1}`, placed: false })
    return images.get(path)
  }
  const notes = new Map(saved.map((note, indexInBook) => {
    const id = `notatka-${indexInBook + 1}`
    const { body, yaml } = splitFrontmatter(note.text)
    const anchors = new Map()
    const ids = new Map()
    for (const [i, token] of md.parse(body, { path: note.path, index }).entries()) {
      const anchor = token.attrGet('id')
      if (!anchor) continue
      const target = `${id}-${i}`
      ids.set(i, target)
      if (!anchors.has(anchor)) anchors.set(anchor, target)
    }
    return [note.path, { id, body, yaml, anchors, ids }]
  }))
  const portable = {
    note({ path, fragment }) {
      const note = notes.get(path)
      const section = fragment && note.anchors.get(fragmentKey(fragment))
      return { href: '#' + (section || note.id), hint: fragment && !section ? 'sekcja niedostępna' : '' }
    },
    asset(path) {
      if (/\.pdf$/iu.test(path)) {
        return { href: `${origin}/api/assets?path=${encodeURIComponent(path)}`, hint: 'wymaga połączenia z Atlasem' }
      }
      return { href: '#' + picture(path).id }
    },
    image(path) {
      const item = picture(path)
      const id = item.placed ? undefined : item.id
      item.placed = true
      return { src: 'atlas-image:' + item.id, id }
    },
  }
  const folders = new Map()
  const root = { children: new Map(), notes: [] }
  for (const [path, note] of notes) {
    let folder = root
    const parent = dirname(path)
    if (parent !== '.') {
      for (const name of parent.split('/')) {
        if (!folder.children.has(name)) {
          const entry = { name, id: `folder-${folders.size + 1}`, children: new Map(), notes: [] }
          folders.set(entry.id, entry)
          folder.children.set(name, entry)
        }
        folder = folder.children.get(name)
      }
    }
    folder.notes.push([path, note])
  }
  const ordered = (entries) => [...entries].sort(([a], [b]) => sort(a, b))
  function chapter(folder, level) {
    const heading = Math.min(level, 5)
    const children = ordered(folder.children).map(([, child]) => chapter(child, level + 1))
    const records = ordered(folder.notes)
    const toc = records.map(([path, note]) => tocEntry(note.id, noteName(path))).join('') + children.map((child) => child.toc).join('')
    const body = records.map(([path, note]) => {
      const env = { path, index, portable }
      const tokens = md.parse(note.body, env)
      const duplicate = tokens[0]?.type === 'heading_open' && tokens[1]?.content?.trim() === noteName(path)
      for (const [i, token] of tokens.entries()) {
        if (note.ids.has(i)) token.attrSet('id', note.ids.get(i))
        if (token.type === 'heading_open' || token.type === 'heading_close') {
          token.tag = 'h' + Math.min(6, heading + Number(token.tag.slice(1)) + 1)
        }
      }
      // Keep the heading anchor even when the title is repeated in the Markdown.
      const content = md.renderer.render(duplicate ? tokens.slice(3) : tokens, md.options, env)
      const start = duplicate && note.ids.has(0) ? `<span id="${note.ids.get(0)}"></span>` : ''
      return `<article class="note"><h${heading + 1} id="${note.id}">${start}${xml(noteName(path))}</h${heading + 1}>${tags(note.yaml)}${content || '<p class="subtle">Pusta notatka.</p>'}</article>`
    }).join('') + children.map((child) => child.body).join('')
    if (!folder.name) return { toc, body }
    return {
      toc: `<li>${link(folder.id, folder.name)}<ol>${toc}</ol></li>`,
      body: `<section class="note-folder"><h${heading} id="${folder.id}">${xml(folder.name)}</h${heading}>${body}</section>`,
    }
  }
  const general = root.notes.length ? chapter({ ...root, children: new Map(), name: 'Notatki ogólne', id: 'ogolne' }, 2) : { toc: '', body: '' }
  const rest = chapter({ ...root, notes: [] }, 1)
  const imageOnly = [...images].filter(([, item]) => !item.placed)
  const figures = imageOnly.length ? `<section id="ilustracje"><h2>Ilustracje</h2>${imageOnly.map(([path, item]) =>
    `<figure id="${item.id}"><img src="atlas-image:${item.id}" alt="${xml(basename(path))}"><figcaption>${xml(basename(path))}</figcaption></figure>`).join('')}</section>` : ''
  const mapToc = maps.map((map, i) => tocEntry(`mapa-${i + 1}`, map.title)).join('')
  const usedIcons = new Set()
  const atlas = maps.map((map, i) => atlasMap(map, notes, players, `atlas-image:mapa-${i + 1}`, `mapa-${i + 1}`, usedIcons)).join('')
  const html = `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>${xml(productName)}</title><style>${css}</style></head><body>
    <header class="cover"><img class="cover-mark" src="atlas-image:cover-icon" alt=""><h1>${xml(productName)}</h1>
    <p>Notatki graczy i mapy Platformy</p><p class="cover-date">${xml(dateFormat.format(date))}</p></header>
    <nav id="spis"><h1>Spis treści</h1><ol>${general.toc}${rest.toc}${figures ? tocEntry('ilustracje', 'Ilustracje') : ''}
    ${mapToc ? `<li>${link('mapy', 'Mapy Platformy')}<ol>${mapToc}</ol></li>` : ''}</ol></nav>
    <main>${general.body}${rest.body}${figures}
    ${atlas ? `<section class="map-chapter"><h1 id="mapy">Mapy Platformy</h1>${atlas}</section>` : ''}</main></body></html>`
  return { html, images, usedIcons }
}

async function resource({ handle, type }) {
  try {
    const { size } = await handle.stat()
    if (size > 32 * 1024 * 1024) throw new HttpError(413, 'Obraz jest zbyt duży do eksportu.')
    return { type, data: (await handle.readFile()).toString('base64') }
  } finally { await handle.close() }
}

function renderPdf(input, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [worker], { stdio: ['pipe', 'pipe', 'pipe'], signal })
    const chunks = []
    let stderr = ''
    child.stdout.on('data', (part) => chunks.push(part))
    child.stderr.on('data', (part) => { stderr = (stderr + part.toString()).slice(-4000) })
    child.stdin.on('error', () => {})
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks))
      else reject(new Error(stderr || `Nieudane renderowanie PDF (${code}).`))
    })
    child.stdin.end(JSON.stringify(input))
  })
}

export function knowledgeExport(notes, maps, profiles) {
  let busy = false
  return async (origin, cancelled) => {
    if (busy) throw new HttpError(503, 'Atlas przygotowuje już PDF. Spróbuj ponownie za chwilę.')
    busy = true
    const date = new Date()
    try {
      const signal = AbortSignal.any([cancelled, AbortSignal.timeout(60_000)])
      const [index, mapList, css, mark] = await Promise.all([notes.list(), maps.list(), readFile(stylesheet, 'utf8'), readFile(coverIcon)])
      const saved = []
      for (const path of index.notes) {
        signal.throwIfAborted()
        saved.push(await notes.get(path))
      }
      const allMaps = []
      const resources = { 'cover-icon': { type: 'image/png', data: mark.toString('base64') } }
      for (const [i, map] of mapList.entries()) {
        signal.throwIfAborted()
        const { features, layers } = await maps.overlay(map.id)
        resources[`mapa-${i + 1}`] = await resource({ ...await maps.image(map.id), type: 'image/png' })
        allMaps.push({ ...map, features, layers })
      }
      const currentPlayers = new Map()
      for (const player of profiles.list()) {
        for (const id of [player.id, ...(player.aliases ?? [])]) currentPlayers.set(id, player)
      }
      const { html, images, usedIcons } = formatExport(index, saved, allMaps, currentPlayers, origin, date, css)
      for (const [path, image] of images) {
        signal.throwIfAborted()
        resources[image.id] = await resource(await notes.asset(path))
      }
      for (const icon of usedIcons) {
        const bytes = await readFile(new URL(`../shared/map-icons/${icon}.png`, import.meta.url))
        resources[`marker-${icon}`] = { data: bytes.toString('base64'), type: 'image/png' }
      }
      signal.throwIfAborted()
      const pdf = await renderPdf({ html, resources }, signal)
      return { pdf, filename: `${downloadName}-${filenameDate.format(date)}.pdf` }
    } catch (error) {
      if (cancelled.aborted || error instanceof HttpError && error.status === 413) throw error
      if (error instanceof HttpError && error.status === 404) {
        throw new HttpError(409, 'Plik zmienił się lub zniknął podczas eksportu. Spróbuj ponownie.')
      }
      console.error('Eksport PDF nie powiódł się.', error.message)
      throw new HttpError(500, 'Atlas nie mógł przygotować PDF. Spróbuj ponownie.')
    } finally { busy = false }
  }
}
