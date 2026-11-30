import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { mapsStore } from '../server/maps.mjs'
import { notesStore } from '../server/notes.mjs'
import { noteImageUploader } from '../server/note-images.mjs'
import { profilesStore } from '../server/profiles.mjs'
import { revision } from '../server/files.mjs'
import { resolveLink } from '../shared/links.mjs'
import { fixturePng } from '../scripts/fixtures.mjs'

async function vault(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'notatki-rpg-unit-')))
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

test('note search finds public titles and precise body matches across Unicode forms', async (t) => {
  const { root, players } = await vault(t)
  const notes = notesStore(players, {
    assetDirectories: ['Załączniki'],
    templates: [{ id: 'report', title: 'Raport', source: '_templates/Raport.md' }],
  })
  const decomposed = 'RYGIEL ŁĄCZNOŚCI'.normalize('NFD')
  await Promise.all([
    writeFile(path.join(players, 'Rygiel Łączności.md'), ''),
    writeFile(path.join(players, 'Publiczne', 'Raport.md'), `# Próba\r\nDwa: ${decomposed}, rygiel łączności.`),
    writeFile(path.join(players, '_templates', 'Raport.md'), decomposed),
    writeFile(path.join(players, 'Załączniki', 'Ukryty.md'), decomposed),
    writeFile(path.join(root, 'Prywatne.md'), decomposed),
  ])
  await symlink(path.join(root, 'Prywatne.md'), path.join(players, 'Delegacja.md'))
  const result = await notes.search('  rygiel lacznosci  ')
  assert.equal(result.total, 2)
  assert.deepEqual(result.notes.map(({ path }) => path), ['Rygiel Łączności.md', 'Publiczne/Raport.md'])
  assert.deepEqual(result.notes[0].titleMatch, { from: 0, to: 'Rygiel Łączności'.length })
  assert.deepEqual(result.notes[1].hits.map(({ line, column, term }) => ({ line, column, term })), [
    { line: 1, column: 5, term: decomposed },
    { line: 1, column: 7 + decomposed.length, term: 'rygiel łączności' },
  ])
  await writeFile(path.join(players, 'Publiczne', 'Raport.md'), 'Treść zmieniona przez Obsidian.')
  assert.equal((await notes.search('rygiel')).total, 1)
})

test('players can create empty folders and nested notes only within the public tree', async (t) => {
  const { root, players } = await vault(t)
  const notes = notesStore(players, { assetDirectories: ['Załączniki'] })
  const candidates = await Promise.allSettled([
    notes.createFolder({ name: 'Łączność' }),
    notes.createFolder({ name: 'ŁĄCZNOŚĆ'.normalize('NFD') }),
  ])
  assert.deepEqual(candidates[0], { status: 'fulfilled', value: { path: 'Łączność' } })
  assert.equal(candidates[1].reason.status, 409)
  const { path: child } = await notes.createFolder({ name: 'Raporty', folder: 'Łączność' })
  assert.equal(child, 'Łączność/Raporty')
  assert.ok((await lstat(path.join(players, child))).isDirectory())
  assert.ok((await notes.list()).directories.includes(child))
  const note = await notes.create({ name: 'Ślad', folder: child })
  assert.equal(note.path, `${child}/Ślad.md`)
  await assert.rejects(notes.createFolder({ name: 'ślad.MD', folder: child }), { status: 409 })
  await assert.rejects(notes.createFolder({ name: 'Dwa/Nazwy', folder: child }), { status: 400 })
  await assert.rejects(notes.createFolder({ name: '_map-overlays' }), { status: 400 })
  await assert.rejects(notes.createFolder({ name: '.atlas-trash' }), { status: 400 })
  await assert.rejects(notes.createFolder({ name: 'Prywatne', folder: '../' }), { status: 400 })
  await assert.rejects(notes.createFolder({ name: 'Nowy', folder: 'Załączniki' }), { status: 404 })
  await symlink(root, path.join(players, 'Obcy'))
  await assert.rejects(notes.createFolder({ name: 'Nowy', folder: 'Obcy' }), { status: 404 })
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

test('note authors follow unchanged lines and require a matching file revision', async (t) => {
  const { players } = await vault(t)
  const first = { id: randomUUID(), name: 'Irena', color: '#5fdbe3' }
  const second = { id: randomUUID(), name: 'Marek', color: '#f16381' }
  const store = notesStore(players)
  const note = await store.create({ name: 'Autorzy' }, first)
  const draft = await store.update(note.path, { text: 'Most\r\nTaras\r\nBrama\r\n', baseRevision: note.revision }, first)
  const latest = await store.update(note.path, { text: 'Odprawa\nMost\nTaras\nWieża', baseRevision: draft.revision }, second)
  const loaded = await notesStore(players).authors(note.path)
  assert.equal(loaded.revision, latest.revision)
  const names = new Map(loaded.changes.map((change) => [change.id, change.actor.name]))
  assert.deepEqual(loaded.runs.map(({ from, to, change }) => [from, to, names.get(change)]),
    [[1, 1, 'Marek'], [2, 3, 'Irena'], [4, 4, 'Marek']])
  await writeFile(path.join(players, note.path), 'Zmiana poza Atlasem\n' + latest.text)
  const outside = await store.authors(note.path)
  assert.deepEqual(outside.runs, [])
  assert.equal(outside.changes[0].actor.name, 'Marek')
})

test('consecutive saves keep one net change and restore authorship for reverted lines', async (t) => {
  const { players } = await vault(t)
  const first = { id: randomUUID(), name: 'Irena', color: '#5fdbe3' }
  const second = { id: randomUUID(), name: 'Marek', color: '#f16381' }
  const store = notesStore(players)
  const created = await store.create({ name: 'Scalanie' }, first)
  const baseline = await store.update(created.path, { baseRevision: created.revision, text: 'Brama\n' }, first)
  const interim = await store.update(created.path, { baseRevision: baseline.revision, text: 'Wstęp\n' }, second)
  const initialGroup = (await store.activity(created.path))[0]
  const restarted = notesStore(players)
  const done = await restarted.update(created.path, { baseRevision: interim.revision, text: 'Brama\nRygiel\n' }, second)
  const [last, ...previous] = await restarted.activity(created.path)
  assert.equal(last.id, initialGroup.id)
  assert.equal(last.saves, 2)
  assert.deepEqual(last.lines, [{ sign: '+', line: 2, text: 'Rygiel' }])
  assert.equal(previous.length, 2)
  const authors = await restarted.authors(created.path)
  assert.deepEqual(authors.runs.map(({ from, change }) => [from, authors.changes.find(({ id }) => id === change)?.actor.name]),
    [[1, 'Irena'], [2, 'Marek']])
  assert.deepEqual(await restarted.update(created.path, { baseRevision: interim.revision, text: done.text }, second), done)
  assert.equal((await restarted.activity(created.path))[0].saves, 2)

  await writeFile(path.join(players, created.path), 'Brama\nObsidian\n')
  const outside = await restarted.get(created.path)
  await restarted.update(created.path, { baseRevision: outside.revision, text: 'Brama\nTrasa\n' }, second)
  const [newest, older] = await restarted.activity(created.path)
  assert.notEqual(newest.id, older.id)
  assert.deepEqual(newest.lines, [{ sign: '−', line: 2, text: 'Obsidian' }, { sign: '+', line: 2, text: 'Trasa' }])
})

test('legacy updates group retroactively and preserve excerpts when a full diff cannot be recovered', async (t) => {
  const { players } = await vault(t)
  const store = notesStore(players)
  const created = await store.create({ name: 'Stara historia' })
  const latest = await store.update(created.path, { baseRevision: created.revision, text: 'Rygiel\nBrama\n' })
  const actor = { id: randomUUID(), name: 'Nerva', color: '#6ea900' }
  const edit = (old, text, at) => ({
    id: randomUUID(), action: 'update', actor, at, added: 1, removed: 1, truncated: false,
    lines: [{ sign: '−', line: 1, text: old }, { sign: '+', line: 1, text }],
  })
  const older = edit('Kamień', 'Ryg', '2026-11-29T12:10:00.000Z')
  const newer = edit('Ryg', 'Rygiel', '2026-11-29T12:10:04.000Z')
  const earlier = edit('Mur', 'Kamień', '2026-11-29T12:01:00.000Z')
  await mkdir(path.join(players, '.atlas-history'))
  const file = path.join(players, '.atlas-history', revision(created.path) + '.json')
  const write = (entries) => writeFile(file, JSON.stringify({ entries, authorship: { revision: latest.revision, runs: [] } }))
  await write([newer, older, earlier])
  const [card, separate] = await store.activity(created.path)
  assert.deepEqual(card.changeIds, [newer.id, older.id])
  assert.equal(card.saves, 2)
  assert.deepEqual(card.lines, [{ sign: '−', line: 1, text: 'Kamień' }, { sign: '+', line: 1, text: 'Rygiel' }])
  assert.equal(separate.id, earlier.id)
  await write([newer, { ...older, removed: 2, truncated: true }, earlier])
  const [excerpt] = await store.activity(created.path)
  assert.equal(excerpt.saves, 2)
  assert.deepEqual(excerpt.parts.map(({ id }) => id), [newer.id, older.id])
  assert.deepEqual(excerpt.lines, [])

  const long = 'Opis wyprawy. '.repeat(24)
  const expanded = await store.update(created.path, { baseRevision: latest.revision, text: `${long}\nBrama\n` })
  const clipped = { ...edit('Ryg', long.slice(0, 240), newer.at), truncated: true }
  await writeFile(file, JSON.stringify({ entries: [clipped, older], authorship: { revision: expanded.revision, runs: [] } }))
  const [combined] = await store.activity(created.path)
  assert.equal(combined.saves, 2)
  assert.equal(combined.parts, undefined)
  assert.deepEqual(combined.lines, [{ sign: '−', line: 1, text: 'Kamień' }, { sign: '+', line: 1, text: long }])
})

test('history restores exact bytes from either side as a standalone and reversible save', async (t) => {
  const { players } = await vault(t)
  const first = { id: randomUUID(), name: 'Irena', color: '#5fdbe3' }
  const second = { id: randomUUID(), name: 'Marek', color: '#f16381' }
  const store = notesStore(players)
  const created = await store.create({ name: 'Przywracanie' }, first)
  const text = '\uFEFF---\r\ntags: [ślad]\r\n---\n' + 'Dawna trasa i opis okolicy. '.repeat(24) + '\r\n'
    + Array.from({ length: 74 }, (_, i) => `Punkt ${i}`).join('\n')
  const before = await store.update(created.path, { baseRevision: created.revision, text }, first)
  const intermediate = await store.update(created.path, { baseRevision: before.revision, text: 'Pierwsza wersja trasy' }, second)
  const after = await store.update(created.path, { baseRevision: intermediate.revision, text: '**Druga wersja trasy**\n' }, second)
  const restarted = notesStore(players)
  const [edit] = await restarted.activity(created.path)
  assert.equal(edit.saves, 2)
  assert.equal(edit.truncated, true)
  assert.deepEqual(edit.versions, { before: before.revision, after: after.revision })

  await writeFile(path.join(players, created.path), 'Zmiana w Obsidianie.\r\n')
  const external = await restarted.get(created.path)
  const selection = { changeId: edit.id, side: 'before', targetRevision: before.revision, baseRevision: external.revision }
  await assert.rejects(restarted.restore(created.path, selection), { status: 403 })
  await assert.rejects(restarted.restore(created.path, { ...selection, baseRevision: after.revision }, second),
    { status: 409, data: { current: external } })
  await assert.rejects(restarted.restore(created.path, { ...selection, side: 'after' }, second), { status: 422 })
  assert.deepEqual(await restarted.restore(created.path, selection, second), before)
  assert.equal(await readFile(path.join(players, created.path), 'utf8'), text)
  const [restored, oldEdit] = await restarted.activity(created.path)
  assert.equal(restored.action, 'restore')
  assert.equal(restored.actor.id, second.id)
  assert.notEqual(restored.id, edit.id)
  assert.equal(restored.saves, undefined)
  assert.deepEqual(restored.versions, { before: external.revision, after: before.revision })
  assert.equal(oldEdit.id, edit.id)
  assert.deepEqual(await restarted.restore(created.path, selection, second), before)
  assert.equal((await restarted.activity(created.path))[0].id, restored.id)
  const restoredAuthors = await restarted.authors(created.path)
  assert.equal(restoredAuthors.runs[0].change, restored.id)
  assert.deepEqual(await restarted.restore(created.path, {
    changeId: edit.id, side: 'after', baseRevision: before.revision, targetRevision: after.revision,
  }, first), after)
  const [afterRestore] = await restarted.activity(created.path)
  assert.deepEqual(await restarted.restore(created.path, {
    changeId: afterRestore.id, side: 'before', baseRevision: after.revision, targetRevision: before.revision,
  }, first), before)
})

test('history verifies legacy revisions and refuses to restore clipped content', async (t) => {
  const { players } = await vault(t)
  const actor = (name) => ({ id: randomUUID(), name, color: '#6ea900' })
  const store = notesStore(players)
  const created = await store.create({ name: 'Starsze wersje' }, actor('Pierwszy'))
  const before = await store.update(created.path, { baseRevision: created.revision, text: 'Dawna brama\r\nWieża\r\n' }, actor('Drugi'))
  const after = await store.update(created.path, { baseRevision: before.revision, text: 'Taras\nWieża\n' }, actor('Trzeci'))
  const file = path.join(players, '.atlas-history', revision(created.path) + '.json')
  const { entries, authorship } = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ entries, authorship }))
  const [change] = await store.activity(created.path)
  assert.deepEqual(change.versions, { before: before.revision, after: after.revision })

  const clipped = { ...entries[0], truncated: true, lines: entries[0].lines.map((line) => line.sign === '−'
    ? { ...line, text: line.text.slice(0, 5), clipped: true } : line) }
  await writeFile(file, JSON.stringify({ entries: [clipped, ...entries.slice(1)], authorship }))
  const [excerpt] = await store.activity(created.path)
  assert.equal(excerpt.versions.before, undefined)
  assert.equal(excerpt.versions.after, after.revision)
  const selection = { changeId: change.id, side: 'before', baseRevision: after.revision, targetRevision: before.revision }
  const restorer = actor('Czytelnik')
  await assert.rejects(store.restore(created.path, selection, restorer), { status: 422 })
  assert.deepEqual(await store.get(created.path), after)

  await writeFile(file, JSON.stringify({ entries, authorship }))
  assert.deepEqual(await store.restore(created.path, selection, restorer), before)
})

test('browser profiles persist and note and map history track the actual player and changes', async (t) => {
  const { players, maps } = await vault(t)
  const firstDevice = randomUUID()
  const secondDevice = randomUUID()
  const profiles = await profilesStore(players)
  const first = await profiles.save(firstDevice, { name: 'Irena', color: '#5fdbe3' })
  const second = await profiles.save(secondDevice, { name: 'Marek', color: '#f16381' })
  const changed = await profiles.save(firstDevice, { name: 'Irka', color: '#779ef0' })
  assert.equal(changed.id, first.id)
  assert.notEqual(first.id, firstDevice)
  const restarted = await profilesStore(players)
  assert.deepEqual(restarted.identify(firstDevice), changed)
  assert.deepEqual(restarted.identify(secondDevice), second)
  assert.equal(restarted.identify(randomUUID()), null)
  assert.deepEqual(restarted.list().map(Object.keys), [['id', 'name', 'color'], ['id', 'name', 'color']])

  const notes = notesStore(players)
  const note = await notes.create({ name: 'Ślad' }, first)
  const firstEdit = await notes.update(note.path, { text: 'Znaleziono ślad\nBez zmian\n', baseRevision: note.revision }, first)
  const next = { text: 'Drzwi otwarte\nBez zmian\n', baseRevision: firstEdit.revision }
  const updated = await notes.update(note.path, next, second)
  assert.deepEqual(await notes.update(note.path, next, second), updated)
  await assert.rejects(notes.update(note.path, { ...next, text: 'Stara treść' }, first), { status: 409 })
  const history = await notes.activity(note.path)
  assert.deepEqual(history.map(({ actor, action }) => [actor.name, action]), [['Marek', 'update'], ['Irena', 'update'], ['Irena', 'create']])
  assert.deepEqual(history[0].lines, [{ sign: '−', line: 1, text: 'Znaleziono ślad' }, { sign: '+', line: 1, text: 'Drzwi otwarte' }])

  const store = await mapsStore(players, maps, config, notes.get)
  const id = randomUUID()
  const operationId = randomUUID()
  const operation = { operationId, author: 'Inny podpis', feature }
  const created = await store.mutate('katedra', 'create', id, operation, first)
  assert.equal(created.features[0].color, first.color)
  assert.deepEqual(created.features[0].createdBy, first)
  assert.equal(created.history.length, 1)
  const amended = await store.mutate('katedra', 'update', id, { operationId: randomUUID(), baseVersion: 1, feature: { ...feature, label: 'Nowy podpis' } }, second)
  assert.deepEqual(amended.features[0].editedBy, second)
  assert.equal(amended.features[0].color, second.color)
  assert.deepEqual(amended.history[0].changes, ['Podpis'])
  assert.deepEqual((await store.mutate('katedra', 'create', id, operation, first)).history, amended.history)
})

test('a managed roster keeps existing identities, binds more browsers and saves one color per player', async (t) => {
  const { players } = await vault(t)
  const legacy = await profilesStore(players)
  const zetDevice = randomUUID()
  const duplicateDevice = randomUUID()
  const merdelDevice = randomUUID()
  const zet = await legacy.save(zetDevice, { name: 'Zet', color: '#93cc66' })
  const duplicate = await legacy.save(duplicateDevice, { name: 'Zet', color: '#bed975' })
  const merdel = await legacy.save(merdelDevice, { name: 'Merdel (Karol)', color: '#f69952' })
  const managed = await profilesStore(players, [
    { name: 'Zet', color: '#000000' },
    { name: 'Merdel', previousNames: ['Merdel (Karol)'], color: '#000000' },
    { name: 'Farn', color: '#5fdbe3' },
  ])
  assert.deepEqual(managed.choices().map(({ name }) => name), ['Zet', 'Merdel', 'Farn'])
  assert.deepEqual(managed.list()[0], { ...zet, aliases: [duplicate.id] })
  assert.deepEqual(managed.identify(zetDevice), zet)
  assert.deepEqual(managed.identify(duplicateDevice), zet)
  assert.deepEqual(managed.identify(merdelDevice), merdel)
  const fresh = randomUUID()
  assert.equal(managed.identify(fresh), null)
  await assert.rejects(managed.save(fresh, { profileId: duplicate.id }), { status: 400 })
  assert.deepEqual(await managed.save(fresh, { profileId: zet.id }), zet)
  await assert.rejects(managed.save(fresh, { profileId: merdel.id }), { status: 409 })
  const changed = { ...zet, color: '#9abced' }
  assert.deepEqual(await managed.save(fresh, { color: '#9ABCED' }), changed)
  assert.deepEqual(managed.identify(zetDevice), changed)
  const restarted = await profilesStore(players)
  assert.deepEqual(restarted.identify(fresh), changed)
  assert.deepEqual(restarted.identify(duplicateDevice), changed)
  assert.deepEqual(restarted.choices(), managed.choices())
})

test('map colors follow profiles by default and explicit colors survive unrelated edits', async (t) => {
  const { players, maps } = await vault(t)
  const store = await mapsStore(players, maps, config, notesStore(players).get)
  const author = { id: randomUUID(), name: 'Irena', color: '#5fdbe3' }
  const editor = { id: randomUUID(), name: 'Marek', color: '#f16381' }
  const id = randomUUID()
  const created = await store.mutate('katedra', 'create', id, {
    operationId: randomUUID(), colorChoice: 'profile', feature,
  }, author)
  assert.equal(created.features[0].color, author.color)
  assert.deepEqual(created.features[0].colorBy, author)

  const renamed = await store.mutate('katedra', 'update', id, {
    operationId: randomUUID(), baseVersion: 1, colorChoice: 'keep', feature: { ...feature, label: 'Brama' },
  }, editor)
  assert.equal(renamed.features[0].color, author.color)
  assert.deepEqual(renamed.features[0].colorBy, author)
  assert.deepEqual(renamed.features[0].editedBy, editor)
  assert.deepEqual(renamed.history[0].changes, ['Podpis'])

  const custom = { ...feature, label: 'Brama', color: '#c998f0' }
  const recolored = await store.mutate('katedra', 'update', id, {
    operationId: randomUUID(), baseVersion: 2, colorChoice: 'custom', feature: custom,
  }, editor)
  assert.equal(recolored.features[0].color, custom.color)
  assert.equal(recolored.features[0].colorBy, null)
  assert.deepEqual(recolored.history[0].actor, editor)
  assert.deepEqual(recolored.history[0].changes, ['Kolor'])
  const legacyEdit = await store.mutate('katedra', 'update', id, {
    operationId: randomUUID(), baseVersion: 3, feature: { ...feature, label: 'Wejście' },
  }, author)
  assert.equal(legacyEdit.features[0].color, custom.color)
  assert.equal(legacyEdit.features[0].colorBy, null)
  const reset = await store.mutate('katedra', 'update', id, {
    operationId: randomUUID(), baseVersion: 4, colorChoice: 'profile', feature,
  }, editor)
  assert.deepEqual(reset.features[0].colorBy, editor)
  assert.equal(reset.features[0].color, editor.color)
})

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

test('map layers migrate existing marks and move their contents atomically on removal', async (t) => {
  const { players, maps } = await vault(t)
  const store = await mapsStore(players, maps, config, notesStore(players).get)
  const map = 'katedra'
  const oldId = randomUUID()
  const file = path.join(players, '_map-overlays', map + '.json')
  const stamp = new Date().toISOString()
  await writeFile(file, JSON.stringify({
    schemaVersion: 1, revision: 1, mapId: map, deleted: [],
    features: [{ ...feature, id: oldId, author: 'Anka', version: 1, createdAt: stamp, updatedAt: stamp,
      lastOperation: randomUUID(), createdOperation: randomUUID() }],
  }))
  assert.equal((await store.overlay(map)).features[0].layerId, 'players')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).schemaVersion, 1)
  const layer = randomUUID()
  const add = { action: 'create', id: layer, name: 'Patrol', baseLayerRevision: 0, operationId: randomUUID() }
  const created = await store.modifyLayers(map, add)
  assert.deepEqual((await store.modifyLayers(map, add)).layers, created.layers)
  const textId = randomUUID()
  const text = { ...feature, layerId: layer, kind: 'text', label: 'Bastion', description: 'Pierwsza\nDruga linia' }
  await store.mutate(map, 'create', textId, { operationId: randomUUID(), author: 'Anka', feature: text })
  const ordered = await store.modifyLayers(map, {
    action: 'reorder', order: ['players', layer], baseLayerRevision: 1, operationId: randomUUID(),
  })
  assert.deepEqual(ordered.layers.map(({ id }) => id), ['players', layer])
  await assert.rejects(store.modifyLayers(map, { ...add, operationId: randomUUID() }), { status: 409 })
  const removed = await store.modifyLayers(map, {
    action: 'delete', id: layer, baseLayerRevision: 2, operationId: randomUUID(),
  })
  assert.deepEqual(removed.layers.map(({ id }) => id), ['players'])
  assert.deepEqual(removed.features.map(({ layerId, version }) => [layerId, version]), [['players', 1], ['players', 2]])
  assert.equal(removed.features[1].description, text.description)
  await assert.rejects(store.mutate(map, 'create', randomUUID(), {
    operationId: randomUUID(), author: 'Anka', feature: text,
  }), (error) => error.status === 409 && error.data.layerMissing)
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

test('vault-relative links resolve from the configured public root and preserve heading fragments', () => {
  const files = ['Miasto.md', 'Frakcje/Miasto.md', 'Frakcje/Straż Miejska.md', 'Prywatne.md']
  const from = 'Frakcje/Straż Miejska.md'
  const vaultPrefix = 'Notatki graczy'
  const wiki = { wiki: true, vaultPrefix }
  assert.deepEqual(resolveLink('Notatki graczy/Miasto#Centralne Miasto', from, files, wiki), {
    path: 'Miasto.md', fragment: 'Centralne Miasto',
  })
  assert.deepEqual(resolveLink('NOTATKI GRACZY/Miasto#Wiszące Slumsy', from, files, wiki), {
    path: 'Miasto.md', fragment: 'Wiszące Slumsy',
  })
  assert.deepEqual(resolveLink('Notatki%20graczy/Miasto.md#Wisz%C4%85ce%20Slumsy', from, files, { vaultPrefix }), {
    path: 'Miasto.md', fragment: 'Wiszące Slumsy',
  })
  assert.deepEqual(resolveLink('Miasto#Wejście', from, files, wiki), { path: 'Frakcje/Miasto.md', fragment: 'Wejście' })
  assert.equal(resolveLink('Notatki graczy/../Prywatne', from, files, wiki), undefined)
  assert.equal(resolveLink('Prywatne/Miasto', from, files, wiki), undefined)
  assert.equal(resolveLink('Notatki graczy/Tajne', from, files, wiki), undefined)
  assert.equal(resolveLink('Notatki graczy/Miasto', from, files, { wiki: true }), undefined)
})

test('uploaded note images are deduplicated, indexed and restricted to the configured vault', async (t) => {
  const { root, players } = await vault(t)
  const config = { assetDirectories: ['Publiczne/Ilustracje'] }
  const notes = notesStore(players, config)
  const upload = noteImageUploader(players, config)
  const image = fixturePng(32, 32)
  const uploads = await Promise.all([upload(image), upload(image)])
  assert.deepEqual(uploads[0], uploads[1])
  const { path: attachment } = uploads[0]
  assert.match(attachment, /^Publiczne\/Ilustracje\/[a-f0-9]{64}\.png$/u)
  assert.deepEqual((await notes.list()).assets, [attachment])
  assert.deepEqual((await notes.list()).directories, ['Publiczne', 'Załączniki', '_templates'])
  const { handle, type } = await notes.asset(attachment)
  try {
    assert.equal(type, 'image/png')
    assert.deepEqual(await handle.readFile(), image)
  } finally {
    await handle.close()
  }

  await assert.rejects(upload(Buffer.from('<svg/>')), { status: 415 })
  await assert.rejects(upload(Buffer.alloc(10 * 1024 * 1024 + 1)), { status: 413 })
  await symlink(root, path.join(players, 'Poza'))
  await assert.rejects(noteImageUploader(players, { assetDirectories: ['Poza/Ilustracje'] })(image), { status: 404 })

  const defaults = notesStore(players)
  const { path: defaultUpload } = await noteImageUploader(players)(image)
  await writeFile(path.join(players, 'Załączniki RPG', 'Stara notatka.md'), 'tekst')
  assert.deepEqual((await defaults.list()).assets, [defaultUpload])
  assert.deepEqual((await defaults.list()).notes, ['Załączniki RPG/Stara notatka.md'])
})
