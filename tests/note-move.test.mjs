import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { notesStore } from '../server/notes.mjs'
import { mapsStore } from '../server/maps.mjs'
import { md, splitFrontmatter } from '../shared/markdown.mjs'

const actor = { id: randomUUID(), color: '#ab9876', name: 'Kartograf' }
const noMaps = async () => {}
async function campaign(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'notatki-rpg-move-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const playerRoot = path.join(root, 'notes')
  const mapRoot = path.join(root, 'maps')
  for (const directory of [playerRoot, mapRoot, ...['Stare', 'Nowe', 'Zdjęcia'].map((folder) => path.join(playerRoot, folder))]) {
    await mkdir(directory)
  }
  const config = { vaultPrefix: 'Gracze', assetDirectories: ['Zdjęcia'] }
  return { playerRoot, mapRoot, config, notes: notesStore(playerRoot, config) }
}

test('renaming and moving a note preserves its backlinks, outgoing relative links, map pins and history', async (t) => {
  const { playerRoot, mapRoot, config, notes } = await campaign(t)
  const first = await notes.create({ folder: 'Stare', name: 'Katedra' }, actor)
  const contents = '\uFEFF---\r\ntags: [trop]\r\n---\r\n## Drzwi\r\n\r\n[[Sąsiad]] ![Zdjęcie](../Zdjęcia/szkic.png) [Sąsiad](S%C4%85siad.md) [[#Drzwi]]'
  const source = await notes.update(first.path, { text: contents, baseRevision: first.revision }, actor)
  const history = await notes.activity(source.path)
  const links = [
    '[[Katedra#Drzwi|brama]] ![[Gracze/Stare/Katedra#Drzwi]]',
    '[wskazówka](<Stare/Katedra.md#Drzwi> "tytuł") [ref][k]',
    '',
    '[k]: Stare/Katedra.md#Drzwi',
    '',
    '`[[Katedra]]` %% [[Katedra]] %%',
    '',
    '%%',
    '',
    '[[Katedra]]',
    '%%',
    '',
    '~~~md',
    '[[Katedra]]',
    '~~~',
  ].join('\n')
  await Promise.all([
    writeFile(path.join(playerRoot, 'Stare/Sąsiad.md'), ''),
    writeFile(path.join(playerRoot, 'Nowe/Sąsiad.md'), ''),
    writeFile(path.join(playerRoot, 'Raport.md'), links),
    writeFile(path.join(playerRoot, 'Zdjęcia/szkic.png'), ''),
  ])

  const configMap = [{ id: 'katedra', title: 'Mapa', source: 'Mapa.png', width: 100, height: 100 }]
  const maps = await mapsStore(playerRoot, mapRoot, configMap, notes.get)
  const pin = { kind: 'pin', coordinates: [40, 20], color: actor.color, label: 'Brama', notePath: source.path }
  const created = await maps.mutate('katedra', 'create', randomUUID(), { feature: pin, operationId: randomUUID() }, actor)
  const form = { folder: 'Nowe', name: 'Nowa katedra', baseRevision: source.revision }
  const moved = await notes.move(source.path, form, actor, maps.relinkNote)
  assert.equal(moved.path, 'Nowe/Nowa katedra.md')
  assert.equal(moved.text, contents.replace('[[Sąsiad]]', '[[Gracze/Stare/Sąsiad.md]]')
    .replace('(S%C4%85siad.md)', '(../Stare/S%C4%85siad.md)'))
  assert.equal(await readFile(path.join(playerRoot, moved.path), 'utf8'), moved.text)
  const report = (await notes.get('Raport.md')).text
  assert.equal(report, links.replace('[[Katedra#', '[[Gracze/Nowe/Nowa katedra.md#')
    .replace('Gracze/Stare/Katedra#', 'Gracze/Nowe/Nowa katedra.md#')
    .replaceAll('Stare/Katedra.md#', './Nowe/Nowa%20katedra.md#'))
  const index = await notes.list()
  assert(!index.notes.includes(source.path))
  assert.match(md.render(splitFrontmatter(report).body, { path: 'Raport.md', index }), /data-note="Nowe\/Nowa katedra.md" data-fragment="Drzwi"/u)
  assert.deepEqual(index.redirects, [[source.path, moved.path]])
  assert.deepEqual(await notes.get(source.path), moved)
  assert.deepEqual(await notes.move(source.path, form, actor, maps.relinkNote), moved)
  const overlay = await maps.overlay('katedra')
  assert.equal(overlay.features[0].notePath, moved.path)
  assert.equal(overlay.features[0].version, created.features[0].version + 1)
  assert.equal(overlay.history[0].changes[0], 'Powiązana notatka')
  assert.equal((await notes.activity(moved.path)).at(-1).id, history.at(-1).id)
  await assert.rejects(notes.create({ folder: 'Stare', name: 'Katedra' }, actor), { status: 409 })
  await assert.rejects(notes.update(source.path, { text: 'stary szkic', baseRevision: source.revision }, actor), { status: 404 })

  const next = await notesStore(playerRoot, config).move(moved.path,
    { folder: 'Stare', name: 'Katedra', baseRevision: moved.revision }, actor, maps.relinkNote)
  assert.equal(next.path, source.path)
  assert.equal((await notesStore(playerRoot, config).get(moved.path)).path, source.path)
  assert.equal((await maps.overlay('katedra')).features[0].notePath, source.path)
})

test('moves check revisions and collisions, and retry a partially completed operation after restart', async (t) => {
  const { playerRoot, config, notes } = await campaign(t)
  const start = await notes.create({ name: 'Gwiazda' }, actor)
  const edited = await notes.update(start.path, { text: 'Treść', baseRevision: start.revision }, actor)
  await notes.create({ folder: 'Nowe', name: 'Wpis' }, actor)
  await assert.rejects(notes.move(start.path, { folder: 'Nowe', name: 'WPIS', baseRevision: edited.revision }, actor, noMaps), { status: 409 })
  await assert.rejects(notes.move(start.path, { folder: 'Nowe', name: 'Nowa', baseRevision: start.revision }, actor, noMaps), { status: 409 })
  await assert.rejects(notes.move(start.path, { folder: 'Zdjęcia', name: 'Nowa', baseRevision: edited.revision }, actor, noMaps), { status: 404 })

  const form = { name: 'GWIAZDA', baseRevision: edited.revision }
  await assert.rejects(notes.move(start.path, form, actor, async () => { throw new Error('Przerwana aktualizacja map') }),
    /Przerwana aktualizacja map/u)
  const restarted = notesStore(playerRoot, config)
  const calls = []
  const relink = async (...args) => { calls.push(args) }
  await restarted.recover(relink)
  const moved = await restarted.move(start.path, form, actor, relink)
  assert.equal(moved.path, 'GWIAZDA.md')
  assert.equal(moved.text, 'Treść')
  assert.deepEqual(calls, [[start.path, moved.path, actor]])
  assert.equal((await restarted.activity(moved.path)).length, 2)
})
