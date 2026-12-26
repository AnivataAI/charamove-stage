// Multi-character Project AIRI: per-character perspective flip, co-star trailing turn input, adaptive memory budget,
// expressive <|ACT|> + smart gaze/handoff/listener reactions, and addressed co-star follow-up in chatPolicy.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAiriMarkers } from '../src/airiMarkers'
import { AIRI_MEMORIES, AIRI_MULTI_MEMORIES, airiMemoryLimit, airiUtterance, buildAiriTurn as airiTurnOf, priorMessages } from '../src/brains/airiTurn'
import { once, type Engine, type TurnRequest } from '../src/brains/engines/types'
import { airiCastPrompt, airiIdentityWithCast as identity, personaOf } from '../src/brains/persona'
import type { Line } from '../src/core/lines'
import { namedIn } from '../src/core/names'
import { setLocale } from '../src/i18n'
import type { ModelConfig } from '../src/brain'
import type { CharacterItem, Talk } from '../src/scene'
import type { ConvState } from '../src/sessions/state'
import { spend } from '../src/sessions/budget'
import { setChance } from '../src/sessions/chance'
import { clock, setClock } from '../src/sessions/clock'
import { nextSpeaker } from '../src/sessions/order'
import { Inbox } from '../src/sessions/queue'
import { current, order, Run } from '../src/sessions/run'
import { handOver, runSession, type Env } from '../src/sessions/runner'
import { Wake } from '../src/sessions/wake'
import { chatPolicy } from '../src/sessions/policies/chat'

const model: ModelConfig = { kind: 'openai', provider: 'custom', base: 'http://model.test/v1', key: 'k', model: 'm' }
const actor = (id: string, name: string, over: Partial<CharacterItem> = {}): CharacterItem => ({
  id, kind: 'character', name, persona: `${name} loves lively debates.`, lines: 'ai', chatty: 1, length: 'short',
  x: 0, y: 0, w: 100, h: 100, z: 0, scale: 1, flip: false, hidden: false, locked: false, muted: false,
  driver: 'idle', gaze: 'people', readAloud: false, voice: { source: 'api', id: '' },
  reactions: { enabled: true, intensity: 0.8, listen: true },
  ...over,
} as CharacterItem)

const nana = actor('nana', 'Nana', { x: 0, persona: '海边插画师，喜欢猫和雨天。', stance: '支持手绘' })
const kai = actor('kai', 'Kai', { x: 300, persona: '安静的程序员，喜欢复古游戏和手冲咖啡。', tagline: '总在修 bug 的游戏宅' })
const sena = actor('sena', 'Sena', { x: 600, persona: '元气偶像练习生，最怕早起。' })

const line = (id: string, who: string, name: string, text: string, over: Partial<Line> = {}): Line => ({
  id, who, name, text, emotion: 'neutral', action: 'none', to: null, ...over,
})

function makeRequest(speaker: CharacterItem, others: CharacterItem[], lines: Line[], over: Partial<TurnRequest['context']> = {}, constraints: Partial<TurnRequest['constraints']> = {}): TurnRequest {
  return {
    speaker,
    persona: personaOf(speaker, 'zh', 'private'),
    cast: { others, humans: [], layout: [speaker, ...others].map((c) => c.name), role: null },
    context: {
      sessionId: 's1', scope: 'private', topic: '周末去哪里', lines, memories: [],
      viewer: null, replyToOwner: false, mode: 'conversation', ...over,
    },
    constraints: { language: 'zh', depth: 'casual', cutIn: false, allowBatch: true, ...constraints },
  }
}

test('per-character perspective: only the current speaker\'s lines become assistant turns; co-stars\' lines are user context', () => {
  const transcript: Line[] = [
    line('l1', 'me', '我', '你们周末想去哪？', { human: true }),
    line('l2', 'nana', 'Nana', '我想去海边画日落！'),
    line('l3', 'nana', 'Nana', '顺便看海鸥。'),
    line('l4', 'nana', 'Nana', '这句被打断不算', { cut: true }),
    line('l5', 'kai', 'Kai', '海边风太大了，不如去咖啡馆。'),
    line('l6', 'sena', 'Sena', '只要不用早起去哪都行！'),
  ]
  // When Kai speaks next after Sena, Sena's trailing turn becomes Kai's immediate input, while Nana's lines are user turns and Kai's own line is assistant.
  const kaiTurn = airiTurnOf(makeRequest(kai, [nana, sena], transcript), model)
  assert.equal(kaiTurn.input, 'Sena: 只要不用早起去哪都行！')
  const kaiHistory = priorMessages(kaiTurn)
  assert.deepEqual(kaiHistory.map((m) => [m.role, m.content]), [
    ['user', '我: 你们周末想去哪？'],
    ['user', 'Nana: 我想去海边画日落！'],
    ['user', 'Nana: 顺便看海鸥。'],
    ['assistant', '海边风太大了，不如去咖啡馆。'],
  ])
  assert.ok(kaiHistory.filter((m) => m.role === 'user').every((m) => typeof (m as { createdAt?: number }).createdAt === 'number'))

  // When Sena speaks after Nana's 2-sentence turn, both of Nana's trailing sentences combine into Sena's input without duplicating in history.
  const senaTurn = airiTurnOf(makeRequest(sena, [nana, kai], transcript.slice(0, 4)), model)
  assert.equal(senaTurn.input, 'Nana: 我想去海边画日落！ 顺便看海鸥。')
  assert.deepEqual(priorMessages(senaTurn).map((m) => [m.role, m.content]), [
    ['user', '我: 你们周末想去哪？'],
  ])
})

test('single-character identity stays byte-for-byte unchanged while multi-character identity adds co-stars, layout and banter rules', () => {
  const solo = identity(nana, 'zh', 'private')
  assert.equal(solo.includes('Co-stars sharing the stage'), false)
  const multi = identity(nana, 'zh', 'private', {
    others: [kai, sena], humans: ['Mei'], layout: ['Nana', 'Kai', 'Sena', 'Mei'], role: 'host',
    depth: 'discussion', cutIn: true, gameLead: 'Kai', seesScreen: false,
  })
  assert.ok(multi.startsWith(solo + '\n'))
  assert.match(multi, /Co-stars sharing the stage: "Kai": 总在修 bug 的游戏宅; "Sena": 元气偶像练习生，最怕早起。; "Mei" \(human performer\)\./)
  assert.match(multi, /Stage positions from left to right: Nana, Kai, Sena, Mei \(you are "Nana"\)\./)
  assert.match(multi, /You are the host:/)
  assert.match(multi, /You cut in before the previous speaker finished:/)
  assert.match(multi, /"Kai" is operating the game screen;/)
})

test('memory cap scales from 48 for a solo character to 24 per character for multi-character casts', () => {
  assert.equal(airiMemoryLimit(1), AIRI_MEMORIES)
  assert.equal(airiMemoryLimit(2), AIRI_MULTI_MEMORIES)
  assert.equal(airiMemoryLimit(3), 24)
})

test('airiUtterance resolves explicit and inferred look, turn handoff (to) and at-most-once co-star listener reactions', () => {
  const req = makeRequest(nana, [kai, sena], [])
  const state = { listenerReacted: false }

  // Sentence 1: explicit marker with listener reaction
  const cue1 = parseAiriMarkers('<|ACT {"emotion":"amused","motion":"tilt","look":"Kai","to":"Kai","listener":{"who":"Kai","emotion":"shy","motion":"shy"}}|>x').cues[0]
  const u1 = airiUtterance({ text: 'Nana: 呐，Kai 你今天又喝了三杯咖啡吧？', cue: cue1 }, req, state)
  assert.equal(u1.text, '呐，Kai 你今天又喝了三杯咖啡吧？', 'strips accidental self-name prefix in multi-cast')
  assert.equal(u1.look, 'Kai')
  assert.equal(u1.to, 'Kai')
  assert.equal(u1.listeners?.[0]?.who, 'kai')
  assert.equal(u1.listeners?.[0]?.cue.feeling, 'shy')

  // Sentence 2 in same turn without explicit listener: does not spam a second auto-listener reaction
  const cue2 = parseAiriMarkers('<|ACT {"emotion":"happy"}|>x').cues[0]
  const u2 = airiUtterance({ text: 'Sena，你觉得呢？', cue: cue2 }, req, state)
  assert.equal(u2.look, 'Sena', 'inferred gaze from unique mention')
  assert.equal(u2.to, 'Sena', 'inferred turn handoff from addressed question')
  assert.equal(u2.listeners, undefined, 'capped at one listener reaction per turn unless explicitly marked')

  // Fresh turn with basic emotion marker only: synthesizes a subtle listener reaction for the addressed co-star
  const freshState = { listenerReacted: false }
  const u3 = airiUtterance({ text: 'Kai，你觉得这个方案怎么样？', cue: parseAiriMarkers('<|ACT {"emotion":"curious"}|>x').cues[0] }, req, freshState)
  assert.equal(u3.to, 'Kai')
  assert.equal(u3.listeners?.[0]?.who, 'kai')
  assert.equal(u3.listeners?.[0]?.cue.action, 'tilt')
})

test('one AI character is asked as before, also once you have spoken: no cast block, the same inputs', () => {
  const mine = line('l1', 'me', '我', '你好', { human: true }), reply = line('l2', 'nana', 'Nana', '你好呀。')
  const solo = (lines: Line[], over: Partial<TurnRequest['context']> = {}) => {
    const request = makeRequest(nana, [], lines, { mode: 'chat', ...over })
    return airiTurnOf({ ...request, cast: { ...request.cast, humans: ['我'] } }, model)
  }
  assert.equal(solo([mine], { replyToOwner: true }).cast, undefined)
  assert.equal(airiCastPrompt(nana, { others: [], humans: ['我'], layout: ['Nana'], role: null }), '')
  assert.equal(solo([mine], { replyToOwner: true }).input, '你好')
  assert.equal(solo([mine, reply]).input, 'Start a short conversation with the user.')
  assert.deepEqual(solo([mine]).lines.map((l) => l.id), ['l1'], 'a line of yours no turn answers stays in the history')
  assert.equal(solo([mine, reply], { mode: 'live' }).input, 'The livestream is quiet. Start a short conversation about the show.')
})

test('a handover marked on the first sentence holds to the end of the turn: the one asked speaks next', () => {
  const request = makeRequest(nana, [kai, sena], []), state = { listenerReacted: false }
  const [cue] = parseAiriMarkers('<|ACT {"emotion":"happy","to":"Sena"}|>x').cues
  const said = [airiUtterance({ text: '这个我想听听别人怎么说。', cue }, request, state), airiUtterance({ text: '我先说到这里。' }, request, state)]
  assert.deepEqual(said.map((u) => u.to), ['Sena', 'Sena'])
  const lines = said.map((u, i) => line(String(i), 'nana', 'Nana', u.text, { to: u.to }))
  assert.equal(nextSpeaker({ order: 'free', host: null }, [nana, kai, sena], { lines, lastTurn: 'nana', skipped: null, forced: null }, () => 0)?.id, 'sena')
  assert.equal(airiUtterance({ text: 'Kai，你先来？' }, request, state).to, 'Kai', 'a later one takes over')
  assert.equal(airiUtterance({ text: '我先说到这里。' }, request).to, null, 'the next turn starts with none')
})

test('cutting in, a character is told whose words it stops: the one cut off, not the last to finish a sentence', () => {
  const cutIn = (lines: Line[]) => airiTurnOf(makeRequest(sena, [nana, kai], lines, {}, { cutIn: true }), model)
  const rain = line('l1', 'nana', 'Nana', '我喜欢下雨天。'), sun = line('l3', 'kai', 'Kai', '我倒觉得出太阳的时候最好，因为', { cut: true })
  const turn = cutIn([rain, sun])
  assert.match(turn.input, /Kai/); assert.doesNotMatch(turn.input, /Nana/)
  assert.deepEqual(priorMessages(turn).map((m) => m.content), ['Nana: 我喜欢下雨天。'], 'what Nana said stays in the history')
  // the one cut off had finished a sentence before: that is what is answered
  assert.equal(cutIn([rain, line('l2', 'kai', 'Kai', '是吗。'), sun]).input, '[Cut in while Kai was talking] Kai: 是吗。')
  // you said something since: that is answered, and nobody is said to have cut you off
  assert.equal(cutIn([rain, sun, line('l4', 'me', '我', '等一下！', { human: true })]).input, '我: 等一下！')
})

test('names are matched whole, the longest first', () => {
  const names = ['Nana', 'Nana 2', 'Nanami', 'ナナ', 'ナナミ', 'Kai', 'Al', '小林', '小林同学']
  const cases: [string, string[]][] = [['Nana 2, what do you think?', ['Nana 2']], ['Nanami is hungry.', ['Nanami']], ['Nana and Nana 2', ['Nana', 'Nana 2']], ['ナナミはどう？', ['ナナミ']], ['呐，Kai你说呢', ['Kai']], ["Kai's turn, also Kaiser", ['Kai']], ['小林同学，你说', ['小林同学']], ['nobody', []]]
  for (const [text, found] of cases) assert.deepEqual([...namedIn(text, names)].sort(), [...found].sort(), text)
})

test('whom a line is for: in every language of Stage, the label for you and the speaker\'s own name are nobody\'s name', () => {
  const nanami = actor('nanami', 'Nanami'), second = actor('nana-2', 'Nana 2')
  const to = (text: string, speaker: CharacterItem, others: CharacterItem[], humans: string[] = [], cue?: Parameters<typeof airiUtterance>[0]['cue']) => {
    const request = makeRequest(speaker, others, []), said = airiUtterance({ text, cue }, { ...request, cast: { ...request.cast, humans } })
    return [said.to, said.look ?? null]
  }
  try {
    setLocale('en')
    assert.deepEqual(to('Kai, want to go to Mexico with us?', nana, [kai], ['Me']), ['Kai', 'Kai'])
    assert.deepEqual(to('Merry Christmas, right? Me too.', nana, [kai], ['Me']), [null, null])
    assert.deepEqual(to('Nanami is hungry, right?', nanami, [nana, kai]), [null, null])
    assert.deepEqual(to('Nana 2, what do you think?', kai, [nana, second]), ['Nana 2', 'Nana 2'])
    // said by the model on purpose, you are still someone to talk to; and so is a character you play
    assert.equal(to('So?', nana, [kai], ['Me'], parseAiriMarkers('<|ACT {"to":"Me"}|>x').cues[0])[0], 'Me')
    assert.equal(to('Mei, what do you think?', nana, [kai], ['Mei', 'Me'])[0], 'Mei')
    assert.deepEqual(to('阳光真好，对吧？', nana, [actor('hikari', '光')]), [null, null], 'a name of one character is a word too')
    setLocale('ja'); assert.deepEqual(to('Kai、それ自分で作ったの？', nana, [kai], ['自分']), ['Kai', 'Kai'])
  } finally { setLocale('zh-Hans') }
})

test('a chat: the character your line names answers, not one whose name is part of it', () => {
  const second = actor('nana-2', 'Nana 2'), asked = (text: string) => {
    const lines = [line('u', 'me', '我', text, { human: true })], cast = [nana, second, kai, actor('hikari', '光')]
    const env = { state: () => ({ lines, scope: 'private' }), set() {}, cast: () => cast, inbox: new Inbox() } as unknown as Env
    const policy = chatPolicy(new Run('chat'), env, { until: Infinity, close() {} }); policy.heard?.(1)
    return (policy.next() as { speak?: CharacterItem }).speak?.name
  }
  order.forced = null
  assert.deepEqual([asked('Nana 2，你在吗？'), asked('Nana，你在吗？'), asked('Kai 呢？'), asked('光，你在吗？')], ['Nana 2', 'Nana', 'Kai', '光'])
})

test('one AI character\'s lines are marked as before: for nobody by name, whatever is said or marked', () => {
  const request = { ...makeRequest(nana, [], []), cast: { others: [], humans: ['Mei', '我'], layout: ['Nana', 'Mei'], role: null } }
  const said = (raw: string) => { const { speech, cues } = parseAiriMarkers(raw); return airiUtterance({ text: speech, cue: cues[0] }, request) }
  assert.deepEqual([said('Mei，你觉得呢？').to, said('Mei，你觉得呢？').look], [null, undefined])
  assert.deepEqual([said('<|ACT {"emotion":"happy","to":"Mei","look":"Mei"}|>好呀').to, said('<|ACT {"emotion":"happy","to":"Mei","look":"Mei"}|>好呀').look], [null, undefined])
  assert.equal(said('<|ACT {"emotion":"think"}|>让我想想').look, 'away')
})

test('an event\'s turn keeps what a co-star just said in its history: nothing else carries it', () => {
  const lines = [line('e1', 'external:minecraft', 'minecraft', '天黑了', { human: true, audience: true }), line('l1', 'nana', 'Nana', '我去找床。')]
  const turn = airiTurnOf(makeRequest(kai, [nana], lines, { mode: 'live', event: { id: 'e1', source: 'minecraft', message: '天黑了', reply: 'always' } }), model)
  assert.deepEqual(priorMessages(turn).map((m) => m.content), ['minecraft: 天黑了', 'Nana: 我去找床。'])
})

test('multi-character AIRI chatPolicy: an addressed co-star follows up once before waiting for the user', async () => {
  let now = 1_000_000, timerId = 0
  const timers = new Map<number, { at: number; f: () => void }>()
  setClock({ now: () => now, timeout: (f, ms) => { timers.set(++timerId, { at: now + ms, f }); return timerId }, clear: (i) => { if (i !== undefined) timers.delete(i) } })
  setChance(() => 0)
  order.lastTurn = order.skipped = order.forced = null
  try {
    const said: string[] = []
    const state = {
      running: true, mode: 'chat', scope: 'private', paused: false,
      lines: [line('0', 'nana', 'Nana', '你好！')] as Line[],
      turns: 0, limit: 12, gap: 0.6, generations: 0, generationLimit: 10,
      error: '', ended: '', waitingInput: false, waitingAudience: false, retryAt: 0, needModel: false,
    } as ConvState
    // Nana tosses to Kai ("to": "Kai"); Kai tosses back to Nana ("to": "Nana"), which must NOT loop endlessly (capped at 1 follow-up).
    const engine: Engine = {
      id: 'airi', caps: { stream: true, vision: true, tools: true, multiCast: true },
      reply: (req) => once(async () => ({
        text: req.speaker.id === 'nana' ? 'Kai，你说周末是不是该去海边？' : 'Nana，我还是投咖啡馆一票。',
        emotion: 'amused', action: 'none',
        to: req.speaker.id === 'nana' ? 'Kai' : 'Nana',
      })),
    }
    const env: Env = {
      engine: () => engine, follow: () => {}, letGo: () => {},
      state: () => state, set: (patch) => { Object.assign(state, patch) },
      cast: () => [nana, kai],
      talk: () => ({ order: 'free', danmaku: 0, interrupt: 0, proactiveSeconds: 0 }) as Talk,
      demo: () => null, inbox: new Inbox(), wake: new Wake(),
      held: () => state.paused, epoch: () => 0, blocked: () => false,
      async consume(_run, item) { state.lines = [...state.lines, item.line]; said.push(`you: ${item.line.text}`) },
      nextEpoch: () => {}, openPublic: async () => {},
      async yourTurn() { return null }, async sayYours() {},
      async speak(run, who, signal, viewer, replyToOwner) {
        Object.assign(state, spend(state))
        for await (const u of (run.engine ?? engine).reply({ speaker: who, context: { viewer, replyToOwner } } as never, signal)) {
          const delivered = line(String(state.lines.length + 1), who.id, who.name, u.text, { to: u.to })
          state.lines = [...state.lines, delivered]
          said.push(`${who.name}: ${u.text}`)
          order.lastTurn = who.id
        }
        state.turns++
        return true
      },
      ahead: () => null, lineLimit: () => 12, cutting: () => false,
      waitingForYou: () => {}, interrupt: () => {}, silence: () => {}, lookAround: () => {},
    }
    const run = new Run('chat')
    run.bound = { actorIds: ['nana', 'kai'], airi: { model, actorId: 'nana', windowId: '' } }
    handOver(run, env, model)
    const done = runSession(chatPolicy(run, env, { until: now + 600_000, close: () => {} }), run, env)
    const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)) }
    await settle()
    assert.equal(state.waitingInput, true)
    env.inbox.push({ kind: 'typed', line: line('u1', 'me', '我', 'Nana，周末去哪好？', { human: true }) })
    env.wake.wake()
    await settle()
    assert.deepEqual(said, [
      'you: Nana，周末去哪好？',
      'Nana: Kai，你说周末是不是该去海边？',
      'Kai: Nana，我还是投咖啡馆一票。',
    ], 'Kai follows up once to Nana\'s handoff, then both wait for the user')
    assert.equal(state.waitingInput, true)
    assert.equal(state.generations, 2)
    run.controller.abort()
    await done
  } finally {
    current()?.controller.abort()
    setClock()
    setChance()
  }
})
