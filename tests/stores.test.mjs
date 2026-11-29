import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { mapsStore } from '../server/maps.mjs'
import { notesStore } from '../server/notes.mjs'
import { resolveLink } from '../shared/links.mjs'
import { fixturePng } from '../scripts/fixtures.mjs'

async function vault(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'opacus-unit-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const players = path.join(root, 'players')
  const maps = path.join(root, 'maps')
  for (const folder of [players, maps, path.join(players, 'Publiczne'), path.join(players, 'Załączniki'), path.join(players, '_templates')]) {
    await mkdir(folder)
  }
  return { root, players, maps }
}

test('notes and attachments are isolated, even with symlinks and hidden directories', async (t) => {
  const { root, players } = await vault(t)
  await mkdir(path.join(players, '.obsidian'))
  await writeFile(path.join(players, '.obsidian', 'notatka.md'), 'technical')
  await writeFile(path.join(root, 'MG.md'), 'private')
  await writeFile(path.join(players, 'Publiczne', 'Żółć.md'.normalize('NFD')), 'public')
  await writeFile(path.join(players, 'Załączniki', 'karta.png'), fixturePng(32, 32))
  await writeFile(path.join(players, 'Załączniki', 'atak.svg'), '<svg/>')
  await writeFile(path.join(players, 'Załączniki', 'sekret.md'), 'attachment folder')
  await symlink(path.join(root, 'MG.md'), path.join(players, 'Cudza.md'))
  await symlink(root, path.join(players, 'Cudzy katalog'))
  await symlink(path.join(root, 'MG.md'), path.join(players, 'Załączniki', 'sekret.png'))
  const notes = notesStore(players, { assetDirectories: ['Załączniki'] })
  assert.deepEqual((await notes.list()).notes, ['Publiczne/Żółć.md'])
  assert.deepEqual((await notes.list()).assets, ['Załączniki/karta.png'])
  for (const value of ['../MG.md', '/MG.md', 'Publiczne/../Cudza.md', '.obsidian/notatka.md', '_map-overlays/katedra.md', 'Publiczne\\Żółć.md']) {
    await assert.rejects(notes.get(value), { status: 400 })
  }
  for (const value of ['Cudza.md', 'Cudzy katalog/MG.md', 'Załączniki/sekret.md', 'Publiczne/Żółć.txt']) {
    await assert.rejects(notes.get(value), { status: 404 })
  }
  for (const value of ['Załączniki/atak.svg', 'Załączniki/sekret.png', 'Publiczne/Żółć.md']) {
    await assert.rejects(notes.asset(value), { status: 404 })
  }
  await assert.rejects(notes.create({ folder: 'Cudzy katalog', name: 'Nowa' }), { status: 404 })
  assert.equal((await notes.get('Publiczne/Żółć.md')).text, 'public')
  const { handle, type } = await notes.asset('Załączniki/karta.png')
  await handle.close()
  assert.equal(type, 'image/png')
})

test('creating notes is exclusive and optional templates are private', async (t) => {
  const { players } = await vault(t)
  const sample = '\uFEFF---\r\ntags: [wyprawa]\r\n---\r\nTreść\r\n'
  await writeFile(path.join(players, '_templates', 'Raport.md'), sample)
  const notes = notesStore(players, { templates: [{ source: '_templates/Raport.md', title: 'Raport', id: 'r' }] })
  const candidates = await Promise.allSettled([
    notes.create({ name: 'Ślad', folder: 'Publiczne' }),
    notes.create({ name: 'ŚLAD'.normalize('NFD') + '.md', folder: 'Publiczne' }),
  ])
  const success = candidates.find(({ status }) => status === 'fulfilled')
  const rejected = candidates.find(({ status }) => status === 'rejected')
  assert.equal(success.value.text, '')
  assert.equal(rejected.reason.status, 409)
  assert.equal((await notes.create({ name: 'Raport', templateId: 'r' })).text, sample)
  await assert.rejects(notes.get('_templates/Raport.md'), { status: 404 })
  await assert.rejects(notes.create({ name: '../Nowa' }), { status: 400 })
  assert.equal((await notes.list()).notes.length, 2)
})

test('parallel note saves compare revisions and safely replay the same text', async (t) => {
  const { players } = await vault(t)
  const notes = notesStore(players)
  const note = await notes.create({ name: 'Wyprawa' })
  const yaml = '---\r\naliases: [Żółć]\r\n---\r\n'
  const [one, two] = await Promise.allSettled([
    notes.update(note.path, { text: yaml + 'Pierwszy\r\n', baseRevision: note.revision }),
    notes.update(note.path, { text: 'Drugi', baseRevision: note.revision }),
  ])
  assert.equal(one.status, 'fulfilled')
  assert.equal(two.reason.status, 409)
  assert.deepEqual(two.reason.data.current, one.value)
  assert.deepEqual(await notes.update(note.path, { text: one.value.text, baseRevision: note.revision }), one.value)
  assert.equal(await readFile(path.join(players, note.path), 'utf8'), yaml + 'Pierwszy\r\n')
  await writeFile(path.join(players, note.path), 'Obsidian')
  await assert.rejects(notes.update(note.path, { text: 'stary szkic', baseRevision: one.value.revision }), { status: 409 })
  assert.equal((await notes.get(note.path)).text, 'Obsidian')
})

test('deleting a note respects revisions and preserves its original path and bytes in a private trash', async (t) => {
  const { root, players } = await vault(t)
  const notes = notesStore(players)
  const note = await notes.create({ name: 'Ślad', folder: 'Publiczne' })
  const text = '\uFEFF---\r\ntags: [ślad]\r\n---\r\nTreść\r\n'
  const saving = notes.update(note.path, { text, baseRevision: note.revision })
  const staleDelete = notes.remove(note.path, { baseRevision: note.revision })
  const saved = await saving
  await assert.rejects(staleDelete, { status: 409, data: { current: saved } })
  await assert.rejects(notes.remove(note.path, {}), { status: 400 })
  await assert.rejects(notes.remove('../Prywatna.md', { baseRevision: saved.revision }), { status: 400 })
  const trash = path.join(players, '.atlas-trash')
  await symlink(root, trash)
  await assert.rejects(notes.remove(note.path, { baseRevision: saved.revision }), { status: 500 })
  assert.deepEqual(await notes.get(note.path), saved)
  await rm(trash)
  await notes.remove(note.path, { baseRevision: saved.revision })
  await assert.rejects(notes.get(note.path), { status: 404 })
  await assert.rejects(notes.update(note.path, { text: 'Opóźniony szkic', baseRevision: saved.revision }), { status: 404 })
  assert.deepEqual((await notes.list()).notes, [])
  const [entry] = await readdir(trash)
  const relativeArchive = `.atlas-trash/${entry}/${note.path}`
  const archived = path.join(players, relativeArchive)
  assert.equal(await readFile(archived, 'utf8'), text)
  await assert.rejects(notes.get(relativeArchive), { status: 400 })
  await rename(archived, path.join(players, note.path))
  assert.deepEqual(await notes.get(note.path), saved)
})

const config = [{ id: 'katedra', title: 'Katedra', source: 'Żółć.png', width: 1024, height: 1024 }]
const feature = { kind: 'pin', coordinates: [84, 19], color: '#ab9876', label: 'Wieża', notePath: null }

test('map features serialize, version independently and survive restart and request retries', async (t) => {
  const { players, maps } = await vault(t)
  const notes = notesStore(players)
  const store = await mapsStore(players, maps, config, notes.get)
  const mapId = 'katedra'
  const first = randomUUID()
  const second = randomUUID()
  const seed = { operationId: randomUUID(), author: 'Anka', feature }
  const rectangle = { ...feature, kind: 'rectangle', coordinates: [[32, 40], [200, 600]] }
  await Promise.all([
    store.mutate(mapId, 'create', first, seed),
    store.mutate(mapId, 'create', second, { ...seed, operationId: randomUUID(), feature: rectangle }),
  ])
  const created = await store.mutate(mapId, 'create', first, seed)
  assert.equal(created.revision, 2)
  assert.equal(created.features.length, 2)
  assert.deepEqual(created.features.find(({ id }) => id === second).coordinates, rectangle.coordinates)
  const update = { operationId: randomUUID(), baseVersion: 1, feature: { ...feature, label: 'Wejście' } }
  await store.mutate(mapId, 'update', first, update)
  const restarted = await mapsStore(players, maps, config, notes.get)
  assert.equal((await restarted.mutate(mapId, 'update', first, update)).revision, 3)
  await assert.rejects(restarted.mutate(mapId, 'update', first, { ...update, operationId: randomUUID() }), { status: 409 })
  const deletion = { baseVersion: 2, operationId: randomUUID() }
  const deletePending = restarted.mutate(mapId, 'delete', first, deletion)
  assert.equal((await restarted.overlay(mapId)).revision, 4)
  await deletePending
  assert.equal((await restarted.mutate(mapId, 'delete', first, deletion)).revision, 4)
  assert.equal((await restarted.mutate(mapId, 'create', first, seed)).features.length, 1)
  const overlayFile = path.join(players, '_map-overlays', mapId + '.json')
  await writeFile(overlayFile, '{broken')
  await assert.rejects(restarted.mutate(mapId, 'create', randomUUID(), seed), { status: 500 })
  assert.equal(await readFile(overlayFile, 'utf8'), '{broken')
})

test('map images are allowlisted and versioned independently of logical geometry', async (t) => {
  const { players, maps } = await vault(t)
  const store = await mapsStore(players, maps, config, notesStore(players).get)
  const mapFile = path.join(maps, 'Żółć.png'.normalize('NFD'))
  await writeFile(mapFile, fixturePng(128, 128))
  const [original] = await store.list()
  assert.ok(original.imageVersion)
  assert.equal(original.aspectWarning, false)
  await assert.rejects(store.image('inne'), { status: 404 })
  await writeFile(mapFile, fixturePng(128, 64, 1))
  const [changed] = await store.list()
  assert.notEqual(changed.imageVersion, original.imageVersion)
  assert.equal(changed.aspectWarning, true)
  assert.equal(changed.width, 1024)
  assert.equal(changed.height, 1024)
  const seed = { operationId: randomUUID(), author: 'Gracz', feature }
  await assert.rejects(store.mutate('katedra', 'create', randomUUID(), {
    ...seed, feature: { ...feature, coordinates: [1200, 2] },
  }), { status: 400 })
  await assert.rejects(store.mutate('katedra', 'create', randomUUID(), {
    ...seed, feature: { ...feature, kind: 'area', coordinates: [[0, 0], [1, 1], [2, 2]] },
  }), { status: 400 })
  await assert.rejects(store.mutate('katedra', 'create', randomUUID(), {
    ...seed, feature: { ...feature, kind: 'area', coordinates: [[0, 0], [80, 80], [80, 0], [0, 100]] },
  }), { status: 400 })
})

test('wikilinks, relative links, Unicode, anchors and ambiguity respect the public index', () => {
  const files = ['Miasto/Katedra.md', 'Grupa/Katedra.md', 'Grupa/Plan.md', 'Inne/Żółć.md', 'Dziennik.md']
  const wiki = { wiki: true }
  assert.deepEqual(resolveLink('Katedra#Wieża', 'Miasto/Plan.md', files, wiki), { path: 'Miasto/Katedra.md', fragment: 'Wieża' })
  assert.equal(resolveLink('katedra', 'Dziennik.md', files, wiki), undefined)
  assert.deepEqual(resolveLink('Żółć'.normalize('NFD'), 'Dziennik.md', files, wiki), { path: 'Inne/Żółć.md', fragment: '' })
  assert.deepEqual(resolveLink('../Grupa/Plan.md#%C5%BBuraw', 'Miasto/Plan.md', files), { path: 'Grupa/Plan.md', fragment: 'Żuraw' })
  assert.deepEqual(resolveLink('#^blok', 'Dziennik.md', files, wiki), { path: 'Dziennik.md', fragment: '^blok' })
  assert.equal(resolveLink('../../MG.md', 'Miasto/Plan.md', files, wiki), undefined)
  assert.equal(resolveLink('.obsidian/Tajna', 'Dziennik.md', files, wiki), undefined)
  assert.equal(resolveLink('https://example.com/map.png', 'Dziennik.md', ['map.png'], { note: false }), undefined)
})
