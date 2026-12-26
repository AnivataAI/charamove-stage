import assert from 'node:assert/strict'
import { test } from 'node:test'
import { airiFits, chooseEngine, engineReason, SEVERAL, type Show } from '../src/brains/select'
import type { BrainConfig } from '../src/brain'

// AIRI chosen for several AI characters too, but where a test says otherwise
const model: BrainConfig = { kind: 'openai', provider: 'custom', base: 'http://model.test/v1', key: 'k', model: 'm', airiCast: true }
const desktop = { airi: true, vision: true }, site = { airi: true, vision: false }, web = { airi: false, vision: false }
const nana = { id: 'nana', remote: false, muted: false }, kai = { id: 'kai', remote: false, muted: false }, sena = { id: 'sena', remote: false, muted: false }
const chat: Show = { kind: 'chat' }
const choose = (over: { brain?: BrainConfig; cast?: { id: string; remote?: boolean; muted: boolean }[]; show?: Show; features?: { airi: boolean; vision: boolean } } = {}) =>
  chooseEngine(over.brain ?? model, over.cast ?? [nana], over.show ?? chat, over.features ?? desktop)

test('AIRI wherever it fits: the desktop app, a model of one\'s own or livliv.ai\'s text, one or more local AI characters, AIRI on', () => {
  assert.deepEqual(choose(), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ cast: [nana, kai] }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ cast: [nana, kai, sena], show: { kind: 'conversation' } }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ cast: [nana, kai], show: { kind: 'live' } }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ brain: { kind: 'livliv', airiCast: true }, cast: [nana, kai] }), { engine: 'airi', reason: 'airi' }, 'livliv.ai\'s text runs multi-character AIRI too')
  assert.deepEqual(choose({ show: { kind: 'test' }, cast: [nana, kai] }), { engine: 'airi', reason: 'airi' }, 'the model card\'s test asks no voice')
})

test('several AI characters run on AIRI only where that is chosen; one, a game or a window, and the model card\'s test ask nothing of it', () => {
  for (const brain of [{ ...model, airiCast: undefined }, { kind: 'livliv' }] as BrainConfig[]) for (const show of [chat, { kind: 'conversation' }, { kind: 'live' }] as Show[]) {
    assert.deepEqual(choose({ brain, show, cast: [nana, kai] }), SEVERAL ? { engine: 'airi', reason: 'airi' } : { engine: 'standard', reason: 'several' })
    assert.equal(choose({ brain: { ...brain, airiCast: false } as BrainConfig, show, cast: [nana, kai] }).reason, 'several')
    assert.equal(choose({ brain: { ...brain, airiCast: false } as BrainConfig, show }).engine, 'airi', 'one')
  }
  assert.equal(choose({ brain: { ...model, airiCast: false } as BrainConfig, show: { kind: 'live', needsAiri: true }, cast: [nana, kai] }).engine, 'airi')
  assert.equal(airiFits(choose({ brain: { ...model, airiCast: false } as BrainConfig, cast: [nana, kai] })), true)
})

test('a page without AIRI (a desktop bridge without window capture): the standard engine', () => {
  assert.deepEqual(choose({ features: web }), { engine: 'standard', reason: 'web' })
})

test('a web page (livliv.ai/stage, a copy hosted elsewhere): AIRI for chat and conversation (single or multi-character); AI 直播 on the standard engine', () => {
  assert.deepEqual(choose({ features: site }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ features: site, cast: [nana, kai] }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ features: site, cast: [nana, kai], show: { kind: 'conversation' } }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ features: site, brain: { kind: 'livliv', airiCast: true }, cast: [nana, kai] }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ features: site, show: { kind: 'live' } }), { engine: 'standard', reason: 'web' })
  assert.deepEqual(choose({ features: site, cast: [nana, kai], show: { kind: 'live', needsAiri: true } }), { engine: 'standard', reason: 'web' })
  assert.equal(engineReason(choose({ features: site, show: { kind: 'live' } }), 1), '网页版')
})

test('the demo (no model) or an empty AI cast: the standard engine', () => {
  assert.deepEqual(choose({ brain: { kind: 'demo' } }), { engine: 'standard', reason: 'model' })
  assert.deepEqual(choose({ cast: [] }), { engine: 'standard', reason: 'none' })
})

test('a friend\'s character (好友联播) anywhere in the cast: the standard engine', () => {
  assert.deepEqual(choose({ cast: [{ ...nana, remote: true }] }), { engine: 'standard', reason: 'remote' })
  assert.deepEqual(choose({ cast: [nana, { ...kai, remote: true }] }), { engine: 'standard', reason: 'remote' })
})

test('AIRI switched off (own model or livliv): the standard engine, unless a game or a window asks for AIRI', () => {
  const off: BrainConfig = { ...model, airi: false }
  const livlivOff: BrainConfig = { kind: 'livliv', airi: false }
  assert.deepEqual(choose({ brain: off }), { engine: 'standard', reason: 'off' })
  assert.deepEqual(choose({ brain: off, cast: [nana, kai], show: { kind: 'conversation' } }), { engine: 'standard', reason: 'off' })
  assert.deepEqual(choose({ brain: livlivOff, cast: [nana, kai] }), { engine: 'standard', reason: 'off' })
  assert.deepEqual(choose({ brain: off, show: { kind: 'test' } }), { engine: 'standard', reason: 'off' })
  assert.deepEqual(choose({ brain: off, show: { kind: 'live' } }), { engine: 'standard', reason: 'off' })
  assert.deepEqual(choose({ brain: off, cast: [nana, kai], show: { kind: 'live', needsAiri: true } }), { engine: 'airi', reason: 'airi' })
})

test('持续聊天 asked of a target character: AIRI when the target is in the AI cast, standard otherwise', () => {
  assert.deepEqual(choose({ cast: [nana], show: { kind: 'chat', target: 'kai' } }), { engine: 'standard', reason: 'target' })
  assert.deepEqual(choose({ cast: [nana, kai], show: { kind: 'chat', target: 'kai' } }), { engine: 'airi', reason: 'airi' })
  assert.deepEqual(choose({ cast: [nana, kai], show: { kind: 'chat', target: 'sena' } }), { engine: 'standard', reason: 'target' })
})

test('whether AIRI could run the cast and model at all, whatever the switch or the voice', () => {
  assert.equal(airiFits(choose()), true)
  assert.equal(airiFits(choose({ cast: [nana, kai, sena] })), true)
  assert.equal(airiFits(choose({ brain: { ...model, airi: false } as BrainConfig, cast: [nana, kai] })), true)
  assert.equal(airiFits(choose({ brain: { kind: 'livliv', airiCast: true }, cast: [nana, kai] })), true)
  for (const over of [{ features: web }, { brain: { kind: 'demo' } as BrainConfig }, { cast: [] }, { cast: [{ ...nana, remote: true }] }, { cast: [nana, { ...kai, remote: true }] }]) {
    assert.equal(airiFits(choose(over)), false)
  }
})

test('every reason has words for the status line', () => {
  for (const reason of ['airi', 'web', 'model', 'none', 'cast', 'remote', 'off', 'several', 'target'] as const) {
    const text = engineReason({ engine: reason === 'airi' ? 'airi' : 'standard', reason }, 2)
    assert.ok(text && !text.includes('{0}'), reason)
  }
  assert.equal(engineReason({ engine: 'airi', reason: 'airi' }, 1), '由 Project AIRI 驱动')
  assert.equal(engineReason({ engine: 'standard', reason: 'cast' }, 2), '2 个 AI 角色')
})
