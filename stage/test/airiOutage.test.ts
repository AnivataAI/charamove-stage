// A model service that is down or busy, through Project AIRI's runtime (src/airiEngine.ts, vendor/airi-core): the turn
// fails as that service's failure, so AI 直播 waits it out (src/sessions/errors.ts, policies/live.ts), and never as a
// limit of Stage's own. A turn still asks twice at most, one character or several.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { AiriTurn } from '../src/brains/airiTurn'
import type { ModelConfig } from '../src/brain'
import type { CharacterItem } from '../src/scene'

const kept = new Map([['livliv-stage:locale', 'zh-Hans']])
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) } })
Object.assign(globalThis, { location: { search: '', pathname: '/', hostname: 'localhost', origin: 'http://localhost', href: 'http://localhost/' }, addEventListener: () => {}, window: globalThis, BroadcastChannel: undefined, document: { activeElement: null, documentElement: {}, addEventListener: () => {} } })
// what Vite puts in (src/host.ts)
registerHooks({ load(url, context, next) { const r = next(url, context); return url.includes('/stage/src/') && String(r.source).includes('import.meta.env') ? { ...r, source: String(r.source).replaceAll('import.meta.env', '({ BASE_URL: "/" })') } : r } })
const { streamAiriReply } = await import('../src/airiEngine'), { failureKind } = await import('../src/sessions/errors')

const model: ModelConfig = { kind: 'openai', provider: 'custom', base: 'http://model.test/v1', key: 'k', model: 'm' }
const actor = (id: string, name: string) => ({ id, name, kind: 'character', lines: 'ai', persona: '', length: 'short' }) as CharacterItem
const nana = actor('nana', 'Nana'), kai = actor('kai', 'Kai')
const cast = { others: [kai], humans: [], layout: ['Nana', 'Kai'], role: null }
const sse = (text: string) => new Response([{ choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
// retry-after 0: the runtime's own second try comes at once
const refusal = (status: number, error: object = { message: 'overloaded' }) => () => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', 'retry-after': '0' } })

/** one turn against a service that answers so, in this order (the last goes on): what was said, the error, the calls */
async function ask(answers: (() => Response)[], over: Partial<AiriTurn> = {}) {
  let calls = 0
  const fetch = globalThis.fetch, said: string[] = []
  globalThis.fetch = (async () => answers[Math.min(calls++, answers.length - 1)]()) as typeof fetch
  try {
    const reader = streamAiriReply({ sessionId: 's', scope: 'public', actor: nana, model, lines: [], context: { topic: '', memories: [] }, input: 'Hi', language: 'zh', allowBatch: true, signal: new AbortController().signal, verifyMemory: async () => {}, ...over }).getReader()
    for (;;) { const { done, value } = await reader.read(); if (done) break; said.push(value.text) }
    return { said, calls, error: null }
  } catch (error) { return { said, calls, error: error as Error } } finally { globalThis.fetch = fetch }
}

test('a service that is down or busy fails the turn as an outage, with its own words, after two calls', async () => {
  for (const over of [{}, { cast }, { cast, event: { id: 'e', source: 'game', message: 'x', reply: 'always' as const } }]) for (const status of [503, 500, 429, 408]) {
    const { error, calls, said } = await ask([refusal(status)], over)
    assert.deepEqual([failureKind(error), calls, said], [status === 408 ? null : 'outage', 2, []], `${status} ${Object.keys(over)}: ${error?.message}`)
    assert.doesNotMatch(error!.message, /已达上限/); assert.equal((error as Error & { status?: number }).status, status)
  }
})

test('a brief outage is ridden out within the turn; a quota that is gone is refused, not waited for', async () => {
  assert.deepEqual(await ask([refusal(503), () => sse('回来了。')], { cast }), { said: ['回来了。'], calls: 2, error: null })
  assert.equal(failureKind((await ask([refusal(429, { message: 'You exceeded your current quota', code: 'insufficient_quota' })], { cast })).error), 'refused')
})
