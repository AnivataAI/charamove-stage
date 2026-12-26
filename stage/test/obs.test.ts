import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ObsState } from '../../protocol/src/obs'

const kept = new Map<string, string>([['livliv-stage:obs-scenes', '{"gone":"Old"}']])
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) } })
Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '', pathname: '/' } })
globalThis.addEventListener ??= () => {}
Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} })
Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined })  // one left open keeps Node running
const { goInObs, obsFor, obsState, pair, readPairs, stageFor, watchObs } = await import('../src/obs')
const { store } = await import('../src/scene')

test('pairs as they were kept; anything else is none', () => {
  assert.deepEqual(readPairs('{"a":"Game","b":3,"c":""}'), { a: 'Game' })
  for (const bad of [null, '', '[]', '"x"', '{broken']) assert.deepEqual(readPairs(bad), {}, String(bad))
})

test('which scene the other side takes: none when it goes with the one shown already', () => {
  const pairs = { a: 'Game', b: 'Game', c: 'Break' }, on = { status: 'on', scenes: ['Game', 'Break'] } as const
  assert.deepEqual([stageFor(pairs, 'Game', 'b', ['a', 'b', 'c']), stageFor(pairs, 'Game', 'c', ['a', 'b', 'c']), stageFor(pairs, 'Other', 'a', ['a'])], [null, 'a', null])
  assert.deepEqual([obsFor(pairs, 'c', { ...on, scenes: [...on.scenes] }), obsFor(pairs, 'd', { ...on, scenes: [...on.scenes] }), obsFor(pairs, 'c', { ...on, scenes: ['Game'] }), obsFor(pairs, 'c', { status: 'waiting', scenes: ['Break'] })], ['Break', null, null, null])
})

/** the app beside the page, as desktop/src/obs.ts is to it: what is asked for, and what it tells. Whether OBS is there already, and what
 *  is on its way, is the app's to know; `pick`: the scene changed in OBS */
function app(first: string, status: ObsState['status'] = 'on') {
  let tell = (_: ObsState) => {}, picked = 0, scene = first, now = status
  const asked: string[] = [], state = (): ObsState => ({ address: '', password: true, status: now, version: '33', scenes: ['Game', 'Break', 'Ad'], scene, picked, own: null, stream: { state: 'off', time: 0, dropped: 0, failed: false } })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(globalThis, { livlivDesktop: { obs: { get: async () => state(), onState: (f: typeof tell) => { tell = f; return () => {} }, scene: async (name: string) => { if (name) asked.push(name); return true } } } }) })
  return { asked, pick: (name: string) => { scene = name; picked++; tell(state()) }, says: (name: string, status: ObsState['status'] = 'on') => { scene = name; now = status; tell(state()) }, close: () => Reflect.deleteProperty(globalThis, 'window') }
}

test('a switch on either side brings the other, once; connecting moves neither', async () => {
  const obs = app('', 'waiting'), { asked } = obs, first = store.get().id, off = watchObs(); await new Promise((r) => setImmediate(r))
  assert.deepEqual(obsState().pairs, { gone: 'Old' })
  const second = store.addScene(true)!; store.switchScene(first); pair(first, 'Game'); pair(second, 'Break')
  // the app tells that it is connected first, and OBS's scene once it has read it (desktop/src/obs.ts greet)
  obs.says(''); obs.says('Break'); assert.equal(store.get().id, first, 'as it connects, each stays')
  obs.says('', 'waiting'); obs.says(''); obs.says('Break'); assert.equal(store.get().id, first, 'and as OBS comes back')
  store.switchScene(second); assert.deepEqual([asked, store.get().id], [['Break'], second])
  obs.says('Break'); assert.equal(store.get().id, second, 'done as asked'); asked.length = 0
  obs.pick('Game'); assert.equal(store.get().id, first); assert.deepEqual(asked, [], 'not sent back')
  // there and back before OBS says a word: both are asked for, in order; a scene with no pair asks for nothing, and what OBS then says moves nothing
  store.switchScene(second); store.switchScene(first); assert.deepEqual(asked, ['Break', 'Game']); obs.says('Break'); obs.says('Game'); assert.equal(store.get().id, first)
  const third = store.addScene(true)!; store.switchScene(second); asked.length = 0; store.switchScene(third); obs.says('Break'); assert.deepEqual([store.get().id, asked], [third, []])
  // picked in OBS, the one that was on already: Stage had gone on, and comes back
  store.switchScene(second); obs.pick('Game'); assert.equal(store.get().id, first)
  // the panel's button: the scene here that goes with it comes along, or OBS goes alone
  asked.length = 0; goInObs('Break'); assert.deepEqual([store.get().id, asked], [second, ['Break']]); goInObs('Ad'); assert.deepEqual([store.get().id, asked], [second, ['Break', 'Ad']])
  store.switchScene(first); pair(second, ''); asked.length = 0; store.switchScene(second); assert.deepEqual([asked, JSON.parse(kept.get('livliv-stage:obs-scenes')!)], [[], { gone: 'Old', [first]: 'Game' }])
  off(); store.switchScene(first); obs.close()
})

test('a switch in OBS while a curtain closes here is the last word; OBS telling what it was asked for is not', async () => {
  const { goTo, outputBy, keepTime } = await import('../src/cut')
  const obs = app('Game'), { asked } = obs, first = store.get().id, second = store.addScene(true)!, third = store.addScene(true)!
  const wipe = { wall: '#ffffff', paper: '#ffffff', line: '#333333', fill1: '#ffcccc', fill2: '#ccccff', stickers: [] }
  for (const id of [first, second, third]) { store.switchScene(id); store.set({ wipe }) }
  store.switchScene(first); outputBy(() => true)
  const off = watchObs(); await new Promise((r) => setImmediate(r)); for (const id of Object.keys(obsState().pairs)) pair(id, '')
  pair(first, 'Game'); pair(second, 'Break'); pair(third, '')
  const covered = () => keepTime(Date.now() + 1000)
  goTo(second); obs.pick('Ad'); covered(); assert.deepEqual([store.get().id, asked], [first, []], 'gone to the ad in OBS: it stays there')
  goTo(second); obs.pick('Game'); covered(); assert.deepEqual([store.get().id, asked], [first, []], 'back to the one shown here: no longer to the other')
  goTo(second); covered(); assert.deepEqual([store.get().id, asked], [second, ['Break']])
  goTo(third); obs.says('Break'); covered(); assert.equal(store.get().id, third, 'OBS has only done as asked')
  obs.pick('Game'); assert.equal(store.get().id, first)
  goTo(third); obs.pick('Break'); covered(); assert.equal(store.get().id, second, 'picked there by hand: a choice like any other')
  off(); outputBy(() => false); store.switchScene(first); obs.close()
})
