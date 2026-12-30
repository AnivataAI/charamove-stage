import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { onThisComputer, readObsAddress, type ObsState } from '#protocol/obs'
import { ANSWER, answer, obsHost, RETRY, type ObsSocket } from '../obs'
import type { OutputWindow } from '../obsSetup'

type Input = { kind: string; settings: Record<string, unknown>; muted: boolean; shown?: unknown }
type Fake = { port: number; asked: [string, Record<string, unknown>][]; identified: number; scenes: Map<string, { sourceName: string; sceneItemId: number; transform?: Record<string, unknown> }[]>; scene: string; transition: number; studio: boolean; dumb: boolean; inputs: Map<string, Input>; live: boolean; crashed: boolean
  event(type: string, data?: object): void; to(name: string): void; switchTo(name: string): void; stream(state: string): void; names(type: string): [string, Record<string, unknown>][]; close(): Promise<void> }
const { fakeObs } = require(join(__dirname, '../../test/fake-obs.cjs')) as { fakeObs(options?: object): Promise<Fake> }
const { WebSocket } = require('ws') as { WebSocket: new (url: string) => ObsSocket }

/** a tenth of the times it has, but for an answer's */
const QUICK = { RETRY: 400, NUMBERS: 200, SOON: 50, STARTS: 500 }
async function beside(t: TestContext, options: { platform?: string; [key: string]: unknown } = {}) {
  const obs = await fakeObs(options), told: ObsState[] = [], saved: string[] = []
  const at = { settings: { address: '', on: false }, secret: null as string | null, window: { id: 42, title: 'Stage: #1 · 输出', exe: 'Stage.exe' } as OutputWindow | null }
  const host = obsHost({
    connect: (url) => new WebSocket(url), settings: () => at.settings, keep: (s) => { at.settings = s }, load: () => at.secret,
    save: async (text) => { saved.push(text); at.secret = text || null; return true }, window: async () => at.window,
    platform: options.platform ?? 'darwin', name: 'Stage', times: QUICK, tell: (s) => told.push(s),
  })
  t.after(async () => { host.close(); await obs.close() })
  const until = async (what: (s: ObsState) => boolean) => { for (let i = 0; i < 1000; i++) { if (what(host.state())) return host.state(); await new Promise((r) => setTimeout(r, 5)) } assert.fail('never: ' + what + ' in ' + JSON.stringify(host.state())) }
  return { obs, host, told, saved, at, until, on: async () => { await host.connect('127.0.0.1:' + obs.port, 'pass'); return until((s) => s.status === 'on' && s.scenes.length > 0) } }
}

test('an address: a host, its port or OBS\'s own; and whether it is this computer', () => {
  for (const [typed, address] of [['', '127.0.0.1:4455'], [' ws://192.168.1.5 ', '192.168.1.5:4455'], ['Desk.local:4460', 'desk.local:4460'], ['[::1]:4455', '[::1]:4455']]) assert.equal(readObsAddress(typed), address, typed)
  for (const bad of ['a b', 'host:0', 'host:99999', 'http://x/y', 'user@host', 'x:1:2', '192.168.1.300', '192.168.1', '1.2.3.4.5', null, 4]) assert.equal(readObsAddress(bad), null, String(bad))
  assert.deepEqual(['127.0.0.1:4455', 'localhost:1', '[::1]:2', '192.168.1.5:4455', '127.0.0.1.evil.example:4455'].map(onThisComputer), [true, true, true, false, false])
})

test('the password answers the challenge, is kept for its address alone, and is never told', async (t) => {
  const { obs, host, told, saved, at, until, on } = await beside(t)
  // as the protocol describes it
  assert.equal(answer('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='), '1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=')
  await host.connect('127.0.0.1:' + obs.port, null); await until((s) => s.status === 'password')
  await host.connect('127.0.0.1:' + obs.port, 'secret-wrong'); await until((s) => s.status === 'password'); assert.equal(obs.identified, 0)
  const now = await on(); assert.deepEqual([now.version, now.scenes, now.scene, now.password], ['33.0.3', ['Mine'], 'Mine', true])
  assert.deepEqual(JSON.parse(saved.at(-1)!), { address: '127.0.0.1:' + obs.port, password: 'pass' })
  assert.ok(!JSON.stringify(told).includes('secret-wrong') && !JSON.stringify([...told, at.settings]).includes('"pass"'))
  // another address: the one kept is not tried there
  const other = await fakeObs(); t.after(() => other.close())
  await host.connect('127.0.0.1:' + other.port, null); await until((s) => s.status === 'password'); assert.equal(host.state().password, false)
  await assert.rejects(host.connect('not an address!', 'x'))
  assert.equal((await host.forget()).status, 'off'); assert.deepEqual([at.secret, at.settings.on], [null, false])
})

test('one that takes the connection and never greets is given up and looked for again, not waited for without end', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let lines = 0, open = 0
  const silent = (): ObsSocket => { lines++; open++; return { on() {}, send() {}, terminate() { open-- } } }
  const host = obsHost({ connect: silent, settings: () => ({ address: '', on: true }), keep() {}, load: () => null, save: async () => true, window: async () => null, platform: 'darwin', name: 'Stage', tell() {} })
  host.resume(); assert.equal(host.state().status, 'connecting')
  t.mock.timers.tick(ANSWER); assert.deepEqual([host.state().status, lines, open], ['waiting', 1, 0])
  t.mock.timers.tick(RETRY); assert.deepEqual([lines, open], [2, 1]); host.close(); assert.equal(open, 0)
})

test('the scene, on macOS: made once with the window in it, found again however it is renamed, the streamer\'s own untouched', async (t) => {
  const { obs, host, at, on, until } = await beside(t, { notReady: 3 }); await on()
  // the streamer's: a scene of the same name with something in it, and a window capture
  obs.scenes.set('Stage', [{ sourceName: 'Cat', sceneItemId: 900 }]); obs.inputs.set('Cat', { kind: 'screen_capture', settings: { type: 1, window: 7 }, muted: false })
  const before = JSON.stringify([obs.scenes.get('Mine'), obs.scenes.get('Stage'), obs.inputs.get('Cat')])
  assert.deepEqual(await host.setUp(), { ok: true, scene: 'Stage 2', sound: 'with' })
  const [item] = obs.scenes.get('Stage 2')!, source = obs.inputs.get(item.sourceName)!
  assert.deepEqual([source.kind, source.settings.type, source.settings.window], ['screen_capture', 1, 42])
  assert.deepEqual([item.transform?.boundsType, item.transform?.boundsWidth, item.transform?.boundsHeight], ['OBS_BOUNDS_SCALE_INNER', 1280, 720])
  assert.equal(obs.scene, 'Mine', 'what is on air stays')
  // moved by the streamer, the source renamed, Stage's window opened anew, set up again: the same one, where it was put
  item.transform = { mine: true }; obs.inputs.delete(item.sourceName); item.sourceName = 'My avatar'; obs.inputs.set('My avatar', source)
  at.window = { ...at.window!, id: 43 }; await host.windowOpened(); assert.deepEqual([source.settings.window, source.shown], [43, 43])
  at.window = { ...at.window!, id: 44 }
  assert.deepEqual(await host.setUp(), { ok: true, scene: 'Stage 2', sound: 'with' })
  assert.deepEqual([source.settings.window, obs.scenes.size, obs.inputs.size, item.transform], [44, 3, 2, { mine: true }])
  // taken out of its scene by the streamer, but used in another: put back, not made again
  obs.scenes.set('Stage 2', []); obs.scenes.get('Mine')!.push({ sourceName: 'My avatar', sceneItemId: 901 })
  await host.setUp(); assert.equal(obs.inputs.size, 2)
  obs.scenes.get('Mine')!.pop(); assert.equal(JSON.stringify([obs.scenes.get('Mine'), obs.scenes.get('Stage'), obs.inputs.get('Cat')]), before)
  // found again by the next start
  host.resume(); await until((s) => s.status === 'on' && s.own !== null)
  at.window = null; assert.deepEqual(await host.setUp(), { ok: false, why: 'no-window' })
  assert.ok(!obs.crashed && !obs.asked.some(([type]) => /^Remove/.test(type)), 'nothing removed, no list that crashes OBS asked for')
})

test('a setup cut short after its source was made is finished by the next one; one the streamer has moved is left', async (t) => {
  const { obs, host, on } = await beside(t); await on(); assert.deepEqual(await host.setUp(), { ok: true, scene: 'Stage', sound: 'with' })
  const item = obs.scenes.get('Stage')![0]; delete item.transform; await host.setUp(); assert.equal(obs.scenes.get('Stage')![0].transform?.boundsWidth, 1280)
  item.transform = { positionX: 40, positionY: 0, scaleX: .5, scaleY: .5, boundsType: 'OBS_BOUNDS_NONE' }; await host.setUp(); assert.equal(obs.scenes.get('Stage')![0].transform?.positionX, 40)
})

test('on Windows: the window by its title and the program\'s sound, unless OBS takes the whole computer\'s already', async (t) => {
  const a = await beside(t, { platform: 'win32' }); await a.on()
  assert.deepEqual(await a.host.setUp(), { ok: true, scene: 'Stage', sound: 'made' }); await a.host.setUp()
  assert.deepEqual([...a.obs.inputs.values()].map((i) => [i.kind, i.settings.window, i.settings.priority]), [
    ['window_capture', 'Stage#3A #221 · 输出:Chrome_WidgetWin_1:Stage.exe', 1], ['wasapi_process_output_capture', 'Stage#3A #221 · 输出:Chrome_WidgetWin_1:Stage.exe', 1]])
  const b = await beside(t, { platform: 'win32', desktopAudio: true }); await b.on()
  assert.deepEqual(await b.host.setUp(), { ok: true, scene: 'Stage', sound: 'already' }); assert.equal(b.obs.inputs.size, 2)
  b.obs.inputs.get('Desktop Audio')!.muted = true; assert.deepEqual(await b.host.setUp(), { ok: true, scene: 'Stage', sound: 'made' })
  const old = await beside(t, { platform: 'win32', kinds: ['window_capture'] }); await old.on(); assert.deepEqual(await old.host.setUp(), { ok: true, scene: 'Stage', sound: 'manual' })
  const none = await beside(t, { kinds: ['window_capture'] }); await none.on(); assert.deepEqual(await none.host.setUp(), { ok: false, why: 'unsupported' }); assert.equal(none.obs.scenes.size, 1)
})

test('scenes are switched by name, followed as they change, and OBS closing is waited out', async (t) => {
  const { obs, host, on, until } = await beside(t); await on()
  obs.scenes.set('Break', []); obs.event('SceneListChanged'); await until((s) => s.scenes.includes('Break'))
  assert.deepEqual([await host.scene('Break'), await host.scene('Nowhere'), await host.scene(3)], [true, false, false]); await until((s) => s.scene === 'Break')
  const asked = obs.names('SetCurrentProgramScene').length; await host.scene('Break'); assert.equal(obs.names('SetCurrentProgramScene').length, asked, 'already on')
  // one at a time: the last one wanted is gone to once the transition under way is over, in studio mode too, where OBS lets
  // one begun before that go; pressed again meanwhile, nothing more is asked
  const sent = () => obs.names('SetCurrentProgramScene').map(([, d]) => d.sceneName), picked = () => host.state().picked, over = () => new Promise((r) => setTimeout(r, 260))
  for (const studio of [false, true]) {
    Object.assign(obs, { transition: 80, studio }); obs.asked.length = 0; const before = picked()
    assert.deepEqual(await Promise.all(['Mine', 'Break', 'Mine', 'Break'].map((name) => host.scene(name))), [true, true, true, true]); await over()
    assert.deepEqual([obs.scene, host.state().scene, sent(), picked() - before], ['Break', 'Break', ['Mine', 'Break'], 0], 'studio mode ' + studio)
  }
  // picked in OBS while one asked for here is under way: the last word, also when it is the one that was on
  obs.studio = false; obs.asked.length = 0; let count = picked(); await host.scene('Mine'); void host.scene('Break'); obs.to('Break'); await over()
  assert.deepEqual([obs.scene, host.state().scene, sent(), picked() - count], ['Break', 'Break', ['Mine'], 1])
  // picked in OBS, and then something here before its transition is over: what was last. One asked for by a page that has yet to hear
  // of a pick is not
  obs.asked.length = 0; count = picked(); obs.to('Mine'); await new Promise((r) => setTimeout(r, 20)); assert.equal(await host.scene('Break'), true); await over()
  assert.deepEqual([obs.scene, host.state().scene, sent(), picked() - count], ['Break', 'Break', ['Break'], 0]); assert.equal(await host.scene('Mine', count - 1), false)
  // gone on here to a scene with none in OBS while it changes there: not pulled back
  count = picked(); obs.to('Mine'); await new Promise((r) => setTimeout(r, 20)); assert.equal(await host.scene('', count), true); await over(); assert.deepEqual([host.state().scene, picked() - count], ['Mine', 0]); obs.to('Break'); await over(); assert.equal(picked() - count, 1)
  // from here, in OBS, from here; and in OBS, from here, in OBS: the last each time
  const soon = () => new Promise((r) => setTimeout(r, 15))
  await host.scene('Mine'); await soon(); obs.to('Mine'); await soon(); await host.scene('Break'); await over(); await over(); assert.deepEqual([obs.scene, host.state().scene], ['Break', 'Break'])
  obs.to('Mine'); await soon(); await host.scene('Break'); await soon(); obs.to('Mine'); await over(); await over(); assert.deepEqual([obs.scene, host.state().scene], ['Mine', 'Mine'])
  obs.to('Break'); await over()
  // a list read while the scene changes doesn't bring the old one back
  obs.transition = 0; obs.event('SceneListChanged'); await host.scene('Mine'); await until((s) => s.scene === 'Mine'); await over(); assert.equal(host.state().scene, 'Mine')
  count = picked(); obs.to('Break'); await until((s) => s.scene === 'Break'); assert.equal(picked(), count + 1)
  obs.event('ExitStarted'); await until((s) => s.status === 'waiting'); assert.deepEqual([host.state().scenes, await host.scene('Break'), await host.setUp()], [[], false, { ok: false, why: 'failed' }])
  assert.equal(host.disconnect().status, 'off')
})

test('on air: only as asked, with its time and lost frames; one OBS can\'t start is said', async (t) => {
  const { obs, host, on, until } = await beside(t); await on()
  assert.equal(await host.stream(false), false, 'nothing to stop')
  assert.equal(await host.stream(true), true); await until((s) => s.stream.state === 'live'); assert.equal(await host.stream(true), false, 'on already')
  const live = await until((s) => s.stream.time > 0); assert.deepEqual([live.stream.time, live.stream.dropped], [3_723_000, 0.02])
  obs.stream('RECONNECTING'); await until((s) => s.stream.state === 'reconnecting'); obs.stream('RECONNECTED'); await until((s) => s.stream.state === 'live')
  await host.stream(false); await until((s) => s.stream.state === 'off'); assert.equal(host.state().stream.failed, false)
  obs.stream('STARTING'); await until((s) => s.stream.state === 'starting'); obs.stream('STOPPED'); await until((s) => s.stream.failed)
  assert.deepEqual([obs.names('StartStream').length, obs.names('StopStream').length], [1, 1])
})

test('a stream ended soon after it was started, or before it was on, is no start that failed', async (t) => {
  const { obs, host, on, until } = await beside(t); await on()
  assert.equal(await host.stream(true), true); await until((s) => s.stream.state === 'live'); await host.stream(false); await until((s) => s.stream.state === 'off')
  const early = Date.now(); await new Promise((r) => setTimeout(r, QUICK.STARTS + 100)); assert.equal(host.state().stream.failed, false, `after ${Date.now() - early} ms`)
  // stopped before it is up: OBS turns that down until it is, so it is asked again then
  await host.stream(true); await until((s) => s.stream.state === 'starting'); obs.asked.length = 0; assert.equal(await host.stream(false), true); assert.equal(host.state().stream.state, 'stopping')
  await until((s) => s.stream.state === 'off'); assert.deepEqual([host.state().stream.failed, obs.live, obs.names('StopStream').length], [false, false, 2], 'taken back')
  // one that OBS itself gives up is
  obs.stream('STARTING'); await until((s) => s.stream.state === 'starting'); obs.stream('STOPPED'); await until((s) => s.stream.failed)
})

test('OBS gone silent with the connection still open: said, looked for again, and nothing is stopped or switched', async (t) => {
  const { obs, host, told, on, until } = await beside(t); await on()
  await host.stream(true); await until((s) => s.stream.state === 'live'); await until((s) => s.stream.time > 0)
  const asked = () => obs.asked.filter(([type]) => /^(Start|Stop|Set|Create)/.test(type)).length, before = asked()
  obs.dumb = true; const lost = await until((s) => s.status !== 'on'); assert.deepEqual([lost.status, lost.lost, lost.stream.state], ['waiting', true, 'off'])
  await new Promise((r) => setTimeout(r, 300)); assert.equal(host.state().lost, true)
  obs.dumb = false; told.length = 0; const back = await until((s) => s.status === 'on' && s.stream.state === 'live')
  assert.deepEqual([back.scene, back.lost, obs.live, asked()], ['Mine', undefined, true, before])
  assert.ok(told.filter((s) => s.status !== 'on').every((s) => s.lost), 'said all the while')
  // OBS closed by hand is waited for as before
  obs.event('ExitStarted'); assert.equal((await until((s) => s.status === 'waiting')).lost, undefined)
})

test('this computer\'s clock moved, or the app busy for long, is no silence of OBS', async (t) => {
  const { host, told, on } = await beside(t); await on(); told.length = 0
  const real = Date.now; Date.now = () => real() + 3_600_000
  try { await new Promise((r) => setTimeout(r, 500)); const until = performance.now() + 1200; while (performance.now() < until); await new Promise((r) => setTimeout(r, 300)) } finally { Date.now = real }
  assert.deepEqual([host.state().status, told.filter((s) => s.lost || s.status !== 'on').length], ['on', 0])
})

test('a start OBS takes but doesn\'t make (no stream key) is said too', async (t) => {
  const { host, on, until } = await beside(t, { streamKey: false }); await on()
  assert.equal(await host.stream(true), true); await until((s) => s.stream.failed)
})
