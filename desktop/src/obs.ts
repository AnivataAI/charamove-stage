// OBS beside Stage, through the WebSocket server it has built in (OBS 28 and later; protocol 5: github.com/obsproject/
// obs-websocket, docs/generated/protocol.md). Stage puts its output window into a scene of its own there (obsSetup.ts),
// switches its scenes, and starts and stops the stream when the streamer presses the button. The password stays here: it
// answers OBS's challenge and is never sent, logged or given to the page. Plain Node: main.ts gives it `ws`, the place
// the password is kept and the output window.
import { createHash } from 'node:crypto'
import { onThisComputer, OBS_ADDRESS, readObsAddress, type ObsSetup, type ObsState, type ObsStream } from '#protocol/obs'
import { followWindow, ObsError, ownScene, setUpObs, type Ask, type Json, type OutputWindow } from './obsSetup'

export type ObsSocket = {
  on(event: 'message', listener: (data: unknown) => void): void
  on(event: 'close', listener: (code: number) => void): void
  on(event: 'error', listener: (error: Error) => void): void
  send(data: string): void
  terminate(): void
}
export type ObsDeps = {
  connect(url: string): ObsSocket
  /** the address and whether to look for OBS as Stage starts; and the password, as it was saved: JSON with its address */
  settings(): { address: string; on: boolean }
  keep(settings: { address: string; on: boolean }): void
  load(): string | null
  save(text: string): Promise<boolean>
  /** the output window once it is named, or null; wait: one is being opened */
  window(wait: boolean): Promise<OutputWindow | null>
  platform: string
  name: string
  /** the times below, shorter in a test */
  times?: Partial<typeof TIMES>
  tell(state: ObsState): void
}
/** how often OBS is looked for, a request's longest wait, how often a stream's numbers are read, how often an OBS
 *  still loading (207) is asked again, how soon a start that OBS took must show, how many times it is asked, every NUMBERS,
 *  without a word back before its connection counts as gone, and the longest a transition is waited for */
const TIMES = { RETRY: 4_000, ANSWER: 8_000, NUMBERS: 2_000, SOON: 500, STARTS: 5_000, SILENT: 4, MOVES: 30_000 }
export const { RETRY, ANSWER } = TIMES
const GENERAL = 1, SCENES = 4, TRANSITIONS = 16, OUTPUTS = 64, WRONG_PASSWORD = 4009, NOT_READY = 207, NOT_LIVE = 501
const OFF: ObsStream = { state: 'off', time: 0, dropped: 0, failed: false }

const hash = (text: string) => createHash('sha256').update(text).digest('base64')
/** the answer to OBS's challenge */
export const answer = (password: string, salt: string, challenge: string) => hash(hash(password + salt) + challenge)
const object = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {}
const string = (value: unknown) => typeof value === 'string' ? value : ''
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

export function obsHost(deps: ObsDeps) {
  const { platform, name } = deps, { RETRY, ANSWER, NUMBERS, SOON, STARTS, SILENT, MOVES } = { ...TIMES, ...deps.times }
  /** typed this session: where the system can't encrypt it is all there is */
  let typed: { address: string; password: string } | null = null
  const address = () => readObsAddress(deps.settings().address) ?? OBS_ADDRESS
  /** one typed for another address is not this one's: an answer made with it could be guessed at there */
  const password = () => {
    let kept: Json = {}
    try { kept = object(JSON.parse(deps.load() ?? 'null')) } catch { /* none kept */ }
    const one = [typed, kept].find((p) => p?.address === address())
    return string(one?.password)
  }
  let live: Pick<ObsState, 'status' | 'version' | 'scenes' | 'scene' | 'picked' | 'own' | 'stream' | 'lost'> = { status: 'off', version: '', scenes: [], scene: '', picked: 0, own: null, stream: OFF }
  const state = (): ObsState => ({ address: address(), password: !!password(), ...live })
  const set = (change: Partial<typeof live>) => { live = { ...live, ...change }; deps.tell(state()) }
  /** scenes are switched one at a time: OBS says its scene changed when its transition is over, and one asked for before
   *  that is let go in studio mode although OBS answers yes. moving: the switch under way ('' as its scene: one made in
   *  OBS; passed: Stage went on to a scene with none in OBS since); next: the scene wanted after it */
  let moving: { to: string; begun: boolean; passed: boolean; late: ReturnType<typeof setTimeout> } | null = null, next = ''
  const still = () => { clearTimeout(moving?.late); moving = null; next = '' }
  function move(to: string) { const mine = moving = { to, begun: false, passed: false, late: setTimeout(() => { if (moving === mine) there() }, MOVES) }; return mine }
  function go(sceneName: string): Promise<boolean> {
    const mine = move(sceneName)
    // turned down (not merely unanswered), it isn't waited for
    return ask('SetCurrentProgramScene', { sceneName }).then(() => true, (error) => { if (moving === mine && error instanceof ObsError && error.code) there(); return false })
  }
  /** that switch is over: on to the one wanted meanwhile */
  function there() {
    const to = next
    still()
    if (to && to !== live.scene && live.scenes.includes(to)) void go(to)
  }
  /** it went silent and isn't back yet */
  let lost = false
  /** a start that has yet to show; and a stream being ended from here, which is no start that failed */
  let starts: ReturnType<typeof setTimeout> | undefined, ending = false
  const gone = (status: ObsState['status']) => { still(); ending = false; clearTimeout(starts); set({ status, version: '', scenes: [], scene: '', own: null, stream: OFF, lost: lost || undefined }) }

  type Line = { ask: Ask; end(): void }
  let line: Line | null = null, timer: ReturnType<typeof setTimeout> | undefined, turn = 0
  function leave() { turn++; clearTimeout(timer); const now = line; line = null; now?.end() }

  function open() {
    leave(); const mine = turn
    const secret = password(), socket = deps.connect('ws://' + address()), waiting = new Map<string, { done(v: Json): void; no(e: Error): void; late: ReturnType<typeof setTimeout> }>()
    let asked = 0, ended = false, numbers: ReturnType<typeof setInterval> | undefined, wants = false, unheard = 0, changes = 0
    const end = (code = 0) => {
      if (ended) return
      ended = true; clearInterval(numbers); clearTimeout(greeted); socket.terminate()
      for (const one of waiting.values()) { clearTimeout(one.late); one.no(new ObsError(0)) }
      waiting.clear()
      if (mine !== turn) return
      line = null
      if (code === WRONG_PASSWORD || wants) gone('password')
      else if (code >= 4000 && code !== 4011) gone('refused')  // 4011: let go by the streamer, in OBS
      else { gone('waiting'); timer = setTimeout(open, RETRY) }
    }
    // it may take the connection and say nothing
    const greeted = setTimeout(end, ANSWER)
    const ask: Ask = (requestType, requestData = {}) => new Promise((done, no) => {
      if (ended) { no(new ObsError(0)); return }
      const requestId = String(++asked)
      waiting.set(requestId, { done, no, late: setTimeout(() => { waiting.delete(requestId); no(new ObsError(0)) }, ANSWER) })
      socket.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }))
    })
    /** OBS answers before it has loaded its scenes */
    const ready: Ask = async (request, data) => {
      for (let tries = 0; ; tries++) {
        try { return await ask(request, data) } catch (error) { if (!(error instanceof ObsError) || error.code !== NOT_READY || tries === 40) throw error }
        await new Promise((resolve) => setTimeout(resolve, SOON))
      }
    }
    async function readScenes() {
      const before = changes, now = await ready('GetSceneList')
      // OBS lists them from the bottom of its own list up
      const scenes = (Array.isArray(now.scenes) ? now.scenes : []).map((s) => string(object(s).sceneName)).filter(Boolean).reverse()
      const own = await ownScene(ready, name, platform, scenes)
      // changed, or being changed, while this was read: what OBS said last stays
      if (!ended) set({ scenes, own, ...(before === changes && !moving ? { scene: string(now.currentProgramSceneName) } : {}) })
    }
    async function readStream() {
      const now = await ready('GetStreamStatus'), total = count(now.outputTotalFrames), on = now.outputActive === true
      if (ended) return
      const was = live.stream.state, between = was === 'starting' || was === 'stopping'
      if (between) return
      set({ stream: { ...live.stream, state: !on ? 'off' : now.outputReconnecting === true ? 'reconnecting' : 'live', time: on ? count(now.outputDuration) : 0, dropped: on && total ? Math.min(1, count(now.outputSkippedFrames) / total) : 0 } })
    }
    const quietly = (what: Promise<unknown>) => { what.catch(() => { /* it went away, or said no: what is shown stays */ }) }
    async function greet() {
      const version = string((await ready('GetVersion')).obsVersion)
      if (ended) return
      line = { ask: ready, end }
      lost = false; set({ status: 'on', version, stream: OFF, lost: undefined })
      await readScenes(); await readStream()
      if (ended) return
      // nothing said for long: a cable, a network gone. The connection alone is given up and made again: what OBS does goes on
      numbers = setInterval(() => {
        if (unheard++ >= SILENT) { lost = true; end(); return }
        quietly(live.stream.state !== 'off' ? readStream() : ready('GetVersion'))
      }, NUMBERS)
      quietly(follow())
    }
    function event(type: string, data: Json) {
      if (type === 'CurrentProgramSceneChanged') {
        // the one asked for; or one made in OBS that something was wanted here after. Any other is the last word, whatever was
        // wanted from here
        const scene = string(data.sceneName), asked = !!moving && (moving.to === scene || (!moving.to && (moving.passed || !!next)))
        changes++
        if (!asked) still()
        set({ scene, ...(asked ? {} : { picked: live.picked + 1 }) })
        if (asked) there()
      } else if (type === 'SceneTransitionStarted') {
        // the one asked for begins; any other is made in OBS, and what was wanted here before it is over
        if (moving?.to && !moving.begun) moving.begun = true; else { still(); move('') }
      }
      else if (type === 'SceneListChanged' || type === 'SceneNameChanged' || type === 'CurrentSceneCollectionChanged') quietly(readScenes())
      else if (type === 'StreamStateChanged') {
        clearTimeout(starts)
        const was = live.stream, failed = was.state === 'starting' && !ending
        const turns: Record<string, ObsStream> = {
          OBS_WEBSOCKET_OUTPUT_STARTING: { ...OFF, state: 'starting' }, OBS_WEBSOCKET_OUTPUT_STARTED: { ...OFF, state: 'live' },
          OBS_WEBSOCKET_OUTPUT_RECONNECTING: { ...was, state: 'reconnecting' }, OBS_WEBSOCKET_OUTPUT_RECONNECTED: { ...was, state: 'live' },
          OBS_WEBSOCKET_OUTPUT_STOPPING: { ...was, state: failed ? 'starting' : 'stopping' }, OBS_WEBSOCKET_OUTPUT_STOPPED: { ...OFF, failed },
        }
        const now = turns[string(data.outputState)]
        if (now && !(ending && now.state === 'live')) set({ stream: now })
        // ended from here before it was up: OBS takes that only now
        if (ending && now?.state === 'live') quietly(stop())
        if (now?.state === 'off') ending = false
      } else if (type === 'ExitStarted') { lost = false; end() }
    }
    line = { ask: () => Promise.reject(new ObsError(0)), end }
    socket.on('error', () => end()); socket.on('close', end)
    socket.on('message', (raw) => {
      if (ended) return
      unheard = 0
      let message: Json
      try { message = object(JSON.parse(String(raw))) } catch { return }
      const data = object(message.d)
      if (message.op === 0) {
        const challenge = data.authentication ? object(data.authentication) : null
        if (challenge && !secret) { wants = true; end(); return }
        socket.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: GENERAL | SCENES | TRANSITIONS | OUTPUTS, ...(challenge ? { authentication: answer(secret, string(challenge.salt), string(challenge.challenge)) } : {}) } }))
      } else if (message.op === 2) { clearTimeout(greeted); greet().catch(() => end()) }
      else if (message.op === 5) event(string(data.eventType), object(data.eventData))
      else if (message.op === 7) {
        const one = waiting.get(string(data.requestId)), status = object(data.requestStatus)
        if (!one) return
        waiting.delete(string(data.requestId)); clearTimeout(one.late)
        if (status.result === true) one.done(object(data.responseData)); else one.no(new ObsError(Number(status.code) || 0))
      }
    })
  }
  const ask: Ask = (request, data) => line ? line.ask(request, data) : Promise.reject(new ObsError(0))
  /** turned down until the stream is up, it is asked again the moment it is (event); for any other reason the stream goes on */
  const stop = () => ask('StopStream').then(() => true, (error) => {
    if (error instanceof ObsError && error.code === NOT_LIVE) return true
    ending = false
    if (live.stream.state === 'stopping') set({ stream: { ...live.stream, state: 'live' } })
    return false
  })
  /** Stage's sources there show the output window open now: macOS numbers each one anew */
  async function follow() {
    if (live.status !== 'on' || !onThisComputer(address())) return
    const window = await deps.window(false)
    if (window) await followWindow(ask, platform, window)
  }

  return {
    state,
    /** as Stage starts: looked for again if it was in use */
    resume() { if (deps.settings().on) { set({ status: 'connecting' }); open() } },
    /** password: null keeps the one kept */
    async connect(where: unknown, secret: unknown): Promise<ObsState> {
      const at = readObsAddress(where)
      if (!at) throw new Error('Not an address')
      if (typeof secret === 'string' && secret && secret.length <= 500) { typed = { address: at, password: secret }; await deps.save(JSON.stringify(typed)) }
      deps.keep({ address: at, on: true }); lost = false; gone('connecting'); open()
      return state()
    },
    disconnect(): ObsState { leave(); lost = false; deps.keep({ address: address(), on: false }); gone('off'); return state() },
    /** the password forgotten, here and on disk */
    async forget(): Promise<ObsState> { typed = null; await deps.save(''); return this.disconnect() },
    async setUp(): Promise<ObsSetup> {
      if (!onThisComputer(address())) return { ok: false, why: 'elsewhere' }
      const window = await deps.window(true)
      if (!window) return { ok: false, why: 'no-window' }
      try {
        const done = await setUpObs(ask, name, platform, window)
        if (done.ok) set({ own: done.scene })
        return done
      } catch { return { ok: false, why: 'failed' } }
    },
    windowOpened: () => follow().catch(() => {}),
    /** '': Stage went to one that has none in OBS. seen: the last pick in OBS the page knew of (ObsState.picked) as it asked; one made since is about to move the page */
    async scene(sceneName: unknown, seen?: unknown): Promise<boolean> {
      if (sceneName === '' && moving && !moving.to && seen === live.picked) { next = ''; moving.passed = true; return true }
      if (typeof sceneName !== 'string' || !live.scenes.includes(sceneName) || (typeof seen === 'number' && seen !== live.picked)) return false
      if (moving) { next = sceneName === moving.to ? '' : sceneName; return true }
      return sceneName === live.scene || go(sceneName)
    },
    /** on air, and off: only ever from the streamer's own press (preload.ts) */
    async stream(on: boolean): Promise<boolean> {
      const { state } = live.stream
      if (live.status !== 'on' || on !== (state === 'off')) return false
      ending = !on; clearTimeout(starts)
      if (!on) { set({ stream: { ...live.stream, state: 'stopping' } }); return stop() }
      return ask('StartStream').then(() => {
        // with no stream key OBS says yes, then asks for one in a window of its own and starts nothing
        if (live.stream.state === 'off') starts = setTimeout(() => { if (live.status === 'on' && live.stream.state === 'off' && !live.stream.failed) set({ stream: { ...OFF, failed: true } }) }, STARTS)
        return true
      }, () => { set({ stream: { ...live.stream, failed: true } }); return false })
    },
    close() { leave(); still(); clearTimeout(starts) },
  }
}
export type ObsHost = ReturnType<typeof obsHost>
