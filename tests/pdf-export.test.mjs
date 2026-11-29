import assert from 'node:assert/strict'
import test from 'node:test'
import { formatExport } from '../server/pdf-export.mjs'

test('PDF marks link to unique exported destinations and use the map coordinates', () => {
  const texts = [
    { path: 'Odprawa.md', text: '# Odprawa\n\n[[Miejsca/Brama#Wieża|Ciąg dalszy]]\n\n[Blok](Miejsca/Brama.md#%5Etaras) [[Miejsca/Brama#Nie ma]]\n\n[[Brama]]\n\n![[Miejsca/Brama#Wieża]]\n\n[[Obrazy/Plan.png|Plan]]\n\n[PDF](Obrazy/Dokument.pdf)' },
    { path: 'Miejsca/Brama.md', text: '# Brama\n\n## Wieża\n\nSkład. ^taras' },
    { path: 'Zapisy/Brama.md', text: '# Inna brama\n\n## Wieża\n\nKorytarz.' },
  ]
  const index = { notes: texts.map((note) => note.path), assets: ['Obrazy/Plan.png', 'Obrazy/Dokument.pdf'] }
  const maps = [{
    id: 'platforma', title: 'Centralne miasto', width: 1000, height: 1000,
    features: [{ color: '#aabbcc', kind: 'route', coordinates: [[50, 250], [200, 500]], label: 'Trasa z wieży', notePath: 'Miejsca/Brama.md' }],
  }]
  const { html, images } = formatExport(index, texts, maps, new Map(), 'http://atlas.lan:3316', new Date('2026-11-29'), '')
  const ids = Array.from(html.matchAll(/ id="([^"]+)"/gu), (match) => match[1])
  assert.equal(new Set(ids).size, ids.length)
  for (const [, target] of html.matchAll(/ href="#([^"]+)"/gu)) assert.ok(ids.includes(target), target)
  assert.match(html, /href="#notatka-2-\d+">Ciąg dalszy<\/a>/u)
  assert.match(html, /href="#notatka-2-\d+">Blok<\/a>/u)
  assert.match(html, /href="#notatka-2">Miejsca\/Brama#Nie ma<\/a> .*sekcja niedostępna/u)
  assert.match(html, /\(niedostępne\)<\/small>/u)
  assert.match(html, /Osadzenie: Miejsca\/Brama#Wieża/u)
  assert.match(html, /http:\/\/atlas\.lan:3316\/api\/assets\?path=Obrazy%2FDokument\.pdf/u)
  assert.match(html, /polyline points="50,750 200,500" stroke="#aabbcc"/u)
  assert.match(html, /href="#mapa-1-shape-1"/u)
  assert.deepEqual([...images.keys()], ['Obrazy/Plan.png'])
})
