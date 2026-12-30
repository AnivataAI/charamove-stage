// A voice whose sound breaks off on its way (the network, not the service saying no) is an outage like one that never
// answered: AI 直播 waits it out instead of stopping after three (src/sessions/errors.ts, policies/live.ts).
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const kept = new Map([['livliv-stage:locale', 'zh-Hans']])
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) } })
Object.assign(globalThis, { location: { search: '', pathname: '/', hostname: 'localhost', origin: 'http://localhost', href: 'http://localhost/' }, addEventListener: () => {}, window: globalThis, BroadcastChannel: undefined, document: { activeElement: null, documentElement: {}, addEventListener: () => {} } })
registerHooks({ load(url, context, next) { const r = next(url, context); return url.includes('/stage/src/') && String(r.source).includes('import.meta.env') ? { ...r, source: String(r.source).replaceAll('import.meta.env', '({ BASE_URL: "/" })') } : r } })
const { speakApi, speakLive } = await import('../src/voiceApi'), { failureKind, VoiceFailed } = await import('../src/sessions/errors')

/** an answer whose first piece comes, then the network goes, as a browser says it */
const broken = () => { let sent = false; return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (sent) c.error(new TypeError('network error')); else { sent = true; c.enqueue(new Uint8Array(2000)) } } }), { headers: { 'content-type': 'audio/wav' } }) }
const api = (provider: string) => ({ provider, base: 'http://voice.test/v1', key: 'k', model: 'm', voice: 'v', asr: '' }) as never

test('a voice broken off half way is an outage, whole or as it is made', async () => {
  const fetch = globalThis.fetch; globalThis.fetch = (async () => broken()) as typeof fetch
  try {
    for (const provider of ['openai', 'qwen']) await assert.rejects(speakApi(api(provider), '你好', 'v', 'neutral', 1), (e) => failureKind(new VoiceFailed('x', { cause: e })) === 'outage', provider)
    const live = await speakLive(api('openai'), '你好', 'v', 'neutral', 1)
    await assert.rejects(live.whole, (e: Error) => failureKind(new VoiceFailed('x', { cause: e })) === 'outage' && /声音传输中断/.test(e.message))
    // stopped by you is neither
    globalThis.fetch = (async () => new Response('', { headers: { 'content-type': 'audio/wav' } })) as typeof fetch
    await assert.rejects((await speakLive(api('openai'), '你好', 'v', 'neutral', 1)).whole, (e) => failureKind(e) === null)
  } finally { globalThis.fetch = fetch }
})
