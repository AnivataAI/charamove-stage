// An engine that streams and remembers by itself, given to a session of two characters: each one's turn is asked with the
// conversation's lines and nothing of the memories or the summary kept here (src/sessions/speak.ts recalled); one that
// doesn't remember gets them. stream-engine.mjs checks the same in a browser, with one character.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { Engine, TurnRequest } from '../src/brains/engines/types'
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
const { actors } = await import('../src/actors'), { chatHistory } = await import('../src/chatHistory'), { memory } = await import('../src/memory')
const { emptyScene, newCharacter, store } = await import('../src/scene'), { castKey } = await import('../src/sessions/context'), { conversation, set } = await import('../src/sessions/state')

test('each character bound: an engine that remembers by itself is given the lines, and no memory or summary kept here', async () => {
  store.replace(emptyScene())
  const cast = ['Nana', 'Kai'].map((name) => {
    const character = Object.assign(newCharacter(store.get(), name, { kind: 'samples', id: name } as never, ''), { lines: 'ai', muted: true })
    store.add(character); return character as CharacterItem
  })
  for (const item of cast) actors.set(item.id, { item, status: 'ready', prepare: async (text: string) => ({ text, seconds: .01, clip: null, aloud: false }), perform: async () => {}, setPhase() {}, silence() {}, react() {}, look() {} } as never)
  memory.context = (async () => ({ memories: [{ id: 'm1', text: '这里记着的暗号是木瓜' }], revision: 1, enabled: true, exclusions: [] })) as never
  const lines = [{ id: 'l1', who: 'me', name: '我', text: '你们好', emotion: 'neutral', action: 'none', to: null, human: true }] as never
  chatHistory.current = { id: 's1', profileIds: [], scope: 'private', title: '', updatedAt: 0, revision: 0, lines, summary: { text: '之前聊过木瓜', sourceIds: ['l1'], memoryIds: [], memoryRevision: 1 } }
  set({ running: true, mode: 'chat', scope: 'private', sessionId: 's1', lines, generations: 0, generationLimit: 9, turns: 0, error: '' }, false)

  const ask = async (ownMemory: boolean) => {
    const asked: TurnRequest[] = [], run = new Run('chat')
    run.engine = { id: 'pretend', caps: { stream: true, vision: false, tools: false, multiCast: true, ownMemory }, async *reply(request) { asked.push(request); yield { text: '嗯。', emotion: 'neutral', action: 'none', to: null } } } as Engine
    run.bound = { actorIds: cast.map((c) => c.id) }; run.boundProfiles = castKey(); begin(run)
    for (const character of cast) assert.equal(await speakTurn(run, character, run.signal, null, true), true)
    return asked.map(({ speaker, context }) => [speaker.name, context.lines[0].text, context.memories.map((m) => m.text), context.summary?.text ?? null])
  }
  try {
    assert.deepEqual(await ask(true), [['Nana', '你们好', [], null], ['Kai', '你们好', [], null]])
    assert.deepEqual(await ask(false), [['Nana', '你们好', ['这里记着的暗号是木瓜'], '之前聊过木瓜'], ['Kai', '你们好', ['这里记着的暗号是木瓜'], '之前聊过木瓜']])
    assert.equal(conversation().generations, 4)
  } finally { clearCurrent(); actors.clear() }
})
