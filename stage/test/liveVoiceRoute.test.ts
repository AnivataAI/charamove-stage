// AI 直播 where a character's voice stops being there while it runs: its own speech service turned off, or livliv.ai's voices
// turned on in a session that started free (src/sessions/spend.ts voiceNow). Its lines are subtitles from there on, as its
// card says: no failure, so the stream goes on (src/sessions/speak.ts). A voice that was to be heard and failed still is one.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { Engine } from '../src/brains/engines/types'
import type { CharacterItem } from '../src/scene'

const kept = new Map([['livliv-stage:locale', 'zh-Hans']])
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) } })
Object.assign(globalThis, { location: { search: '', pathname: '/', hostname: 'localhost', origin: 'http://localhost', href: 'http://localhost/' }, addEventListener: () => {}, window: globalThis, BroadcastChannel: undefined, HTMLElement: class {}, document: { activeElement: null, documentElement: {}, addEventListener: () => {} } })
// what Vite does: its env (src/host.ts), a folder's index, a file as its address
registerHooks({
  resolve(spec, context, next) { try { return next(spec, context) } catch (error) { if (spec.startsWith('.')) return next(`${spec}/index.ts`, context); throw error } },
  load(url, context, next) {
    if (/\.(svg|png|jpg|webp|mp3|wav|css)(\?|$)|\?(url|worker|raw)$/.test(url)) return { format: 'module', source: `export default ${JSON.stringify(url)}`, shortCircuit: true }
    const r = next(url, context); return url.includes('/stage/src/') && String(r.source).includes('import.meta.env') ? { ...r, source: String(r.source).replaceAll('import.meta.env', '({ BASE_URL: "/" })') } : r
  },
})
const { speakTurn } = await import('../src/sessions/speak'), { begin, clearCurrent, Run } = await import('../src/sessions/run')
const { actors } = await import('../src/actors'), { chatHistory } = await import('../src/chatHistory'), { memory } = await import('../src/memory'), { sessionRoute } = await import('../src/voiceApi')
const { emptyScene, newCharacter, store } = await import('../src/scene'), { castKey } = await import('../src/sessions/context'), { conversation, set } = await import('../src/sessions/state')

test('a character with no voice left during a live stream: subtitles, and the stream goes on', async () => {
  store.replace(emptyScene())
  store.add(Object.assign(newCharacter(store.get(), 'Nana', { kind: 'samples', id: 'nana' } as never, ''), { lines: 'ai', muted: false }) as CharacterItem)
  const nana = store.get().items[0] as CharacterItem, voice = (source: 'api' | 'system') => { store.patch(nana.id, { voice: { ...nana.voice, source } }); return store.get().items[0] as CharacterItem }
  let said = ''
  // as Actor.prepare gives them: no sound, and why
  const actor = { item: nana, status: 'ready', voiceError: '', voiceCause: undefined as unknown, setPhase() {}, silence() {}, react() {}, look() {}, perform: async (take: { text: string }) => { said = take.text },
    prepare: async (text: string) => { actor.voiceError = '它没有声音的原因'; return { text, seconds: .01, clip: null, aloud: false, mute: true } } }
  actors.set(nana.id, actor as never)
  memory.context = (async () => ({ memories: [], revision: 1, enabled: true, exclusions: [] })) as never
  chatHistory.current = { id: 's1', profileIds: [], scope: 'public', title: '', updatedAt: 0, revision: 0, lines: [] }
  const run = new Run('live')
  run.engine = { id: 'pretend', caps: { stream: false, vision: false, tools: false, multiCast: true }, async *reply() { yield { text: '晚上好。', emotion: 'neutral', action: 'none', to: null } } } as Engine
  run.liveOptions = { minutes: 1, maxGenerations: 9, warmupSeconds: 0, textOnly: false }; run.boundProfiles = castKey(); begin(run)
  set({ running: true, mode: 'live', scope: 'public', sessionId: 's1', lines: [], generations: 0, generationLimit: 9, turns: 0, error: '' }, false)
  try {
    const gone = voice('api'); assert.equal(sessionRoute(gone), 'none')
    assert.equal(await speakTurn(run, gone, run.signal, null), true); assert.deepEqual([said, conversation().lines.map((l) => l.text)], ['晚上好。', ['晚上好。']])
    const heard = voice('system'); assert.equal(sessionRoute(heard), 'system'); await assert.rejects(speakTurn(run, heard, run.signal, null), /它没有声音的原因/)
  } finally { clearCurrent(); actors.clear() }
})
