import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { liveMap } from '../server/live-map.mjs'
import { liveIdleDuration, liveStrokeLimit } from '../shared/live-map.mjs'

const map = { id: 'miasto', width: 1024, height: 768 }
const view = [[0, 0], [1024, 768]]
const actor = (name) => ({ id: randomUUID(), name, color: '#e9be7e' })

function watch(live, t) {
  const events = []
  const response = Object.assign(new EventEmitter(), {
    set() {}, flushHeaders() {},
    write(frame) {
      if (frame.startsWith('data: ')) events.push(JSON.parse(frame.slice(6)))
      return true
    },
  })
  live.stream({}, response)
  t.after(() => response.emit('close'))
  return events
}

test('any profile can present, with a single controller and clean handover', (t) => {
  const live = liveMap([map])
  const first = actor('Irena')
  const second = actor('Marek')
  const tab = randomUUID()
  const other = randomUUID()
  const events = watch(live, t)
  const start = (tab) => ({ type: 'start', tab, map: map.id, view })
  assert.deepEqual(events.at(-1), { type: 'snapshot', live: null })
  assert.throws(() => live.update(start(tab)), { status: 403 })
  const { id } = live.update(start(tab), first)
  assert.equal(live.update(start(tab), first).id, id)
  assert.equal(events.at(-1).live.actor.name, 'Irena')
  assert.equal(events.at(-1).live.tab, undefined)
  assert.throws(() => live.update(start(other), second), { status: 409 })
  assert.throws(() => live.update({ type: 'clear', id, tab: other }, first), { status: 403 })
  assert.throws(() => live.update({ type: 'end', id, tab }, second), { status: 403 })
  live.update({ type: 'end', id, tab }, first)
  assert.deepEqual(events.at(-1), { type: 'snapshot', live: null })
  const next = live.update(start(other), second).id
  assert.notEqual(next, id)
  assert.throws(() => live.update({ type: 'end', id, tab }, first), { status: 409 })
  live.update({ type: 'end', id: next, tab: other }, second)
})

test('input is bounded, repeatable, and included in a late viewer snapshot', (t) => {
  const live = liveMap([map])
  const player = actor('Irena')
  const tab = randomUUID()
  const events = watch(live, t)
  const { id } = live.update({ type: 'start', map: map.id, view, tab }, player)
  const input = (data) => live.update({ type: 'input', tab, id, ...data }, player)
  const stroke = { id: randomUUID(), offset: 0, points: [[10, 20], [20, 30]] }
  input({ point: [100, 200], strokes: [stroke] })
  input({ strokes: [stroke, { ...stroke, offset: 2, points: [[30, 40]] }] })
  assert.deepEqual(events.at(-1).strokes, [{ ...stroke, offset: 2, points: [[30, 40]] }])
  assert.throws(() => input({ point: [100, 900] }), { status: 400 })
  assert.throws(() => input({ strokes: [{ ...stroke, points: [] }] }), { status: 400 })
  assert.deepEqual(watch(live, t)[0].live.strokes, [{ id: stroke.id, points: [[10, 20], [20, 30], [30, 40]] }])
  for (let i = 0; i < liveStrokeLimit; i++) input({ strokes: [{ ...stroke, id: randomUUID() }] })
  assert.deepEqual(events.at(-1).dropped, [stroke.id])
  const snapshot = watch(live, t)[0].live
  assert.equal(snapshot.strokes.length, liveStrokeLimit)
  assert.deepEqual(snapshot.point, [100, 200])
  live.update({ type: 'clear', id, tab }, player)
  assert.deepEqual(watch(live, t)[0].live.strokes, [])
  assert.equal(watch(live, t)[0].live.point, undefined)
  live.update({ type: 'end', id, tab }, player)
})

test('changing the presented map keeps the session and clears drawing coordinates', (t) => {
  const next = { id: 'slumsy', title: 'Slumsy', width: 200, height: 150 }
  const live = liveMap([map, next])
  const player = actor('Irena')
  const tab = randomUUID()
  const events = watch(live, t)
  const { id } = live.update({ type: 'start', map: map.id, view, tab }, player)
  const update = (body, author = player) => live.update({ ...body, id, tab }, author)
  const stroke = { id: randomUUID(), offset: 0, points: [[10, 20]] }
  update({ type: 'input', point: [100, 200], strokes: [stroke] })
  const change = { type: 'map', map: next.id, view: [[10, 20], [180, 120]] }
  assert.throws(() => update(change, actor('Marek')), { status: 403 })
  assert.throws(() => update({ ...change, view }), { status: 400 })
  assert.equal(watch(live, t)[0].live.map, map.id)
  assert.deepEqual(watch(live, t)[0].live.point, [100, 200])
  update(change)
  assert.deepEqual(events.at(-1), {
    type: 'snapshot', live: { id, map: next.id, mapTitle: next.title, actor: player, view: change.view, strokes: [] },
  })
  update({ type: 'input', strokes: [stroke] })
  const eventCount = events.length
  update(change)
  assert.equal(events.length, eventCount)
  assert.deepEqual(watch(live, t)[0].live.strokes, [{ id: stroke.id, points: stroke.points }])
  update({ type: 'end' })
})

test('an abandoned live session can be replaced after it expires', (t) => {
  t.mock.timers.enable({ apis: ['Date'] })
  const live = liveMap([map])
  const first = actor('Irena')
  const second = actor('Marek')
  const tab = randomUUID()
  const { id } = live.update({ type: 'start', map: map.id, view, tab }, first)
  t.mock.timers.tick(liveIdleDuration - 1)
  live.update({ type: 'heartbeat', id, tab }, first)
  t.mock.timers.tick(2)
  const next = { type: 'start', map: map.id, view, tab: randomUUID() }
  assert.throws(() => live.update(next, second), { status: 409 })
  t.mock.timers.tick(liveIdleDuration)
  const event = live.update(next, second)
  assert.notEqual(event.id, id)
  live.update({ type: 'end', id: event.id, tab: next.tab }, second)
})
