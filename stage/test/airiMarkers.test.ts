import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAiriMarkers } from '../src/airiMarkers.ts'

test('ACT markers become timed feelings and motions, and plain text stays unchanged', () => {
  const raw = '<|ACT {"emotion":{"name":"happy","intensity":0.8}}|>Hi! I am a LivLiv character. <|ACT {"emotion":"surprised","motion":"nod"}|>Oh, you came back!'
  const parsed = parseAiriMarkers(raw)
  assert.equal(parsed.speech.includes('<|ACT'), false)
  assert.match(parsed.speech, /Hi!/)
  assert.equal(parsed.cues[0]?.feeling, 'happy')
  assert.equal(parsed.cues[0]?.strength, 0.8)
  assert.equal(parsed.cues[0]?.at, 0)
  assert.equal(parsed.cues[1]?.feeling, 'surprised')
  assert.equal(parsed.cues[1]?.action, 'nod')
  assert.ok((parsed.cues[1]?.at ?? 0) > 0)
  const think = parseAiriMarkers('<|ACT {"emotion":"think","motion":"wave"}|>Hmm.')
  assert.equal(think.cues[0]?.feeling, 'thoughtful')
  assert.equal(think.cues[0]?.look, 'away')
  assert.equal(think.cues[0]?.action, undefined)
  const curious = parseAiriMarkers('<|ACT {"emotion":"question"}|>Really?')
  assert.equal(curious.cues[0]?.feeling, 'confused')
  assert.equal(curious.cues[0]?.action, 'tilt')
  const plain = parseAiriMarkers('Hi! I am a LivLiv character.')
  assert.equal(plain.speech, 'Hi! I am a LivLiv character.')
  assert.deepEqual(plain.cues, [])
  assert.deepEqual(parseAiriMarkers('<|ACT not-json|>Still spoken.').cues, [])
})

test('multi-character ACT markers parse amused/proud feelings, gaze target, turn handoff and co-star listener reactions', () => {
  const raw = '<|ACT {"emotion":"amused","motion":"tilt","look":"Kai","to":"Kai","listener":{"who":"Kai","emotion":"shy","motion":"shy","intensity":0.6}}|>Kai, you have been fixing that bug all weekend!'
  const parsed = parseAiriMarkers(raw)
  assert.equal(parsed.speech, 'Kai, you have been fixing that bug all weekend!')
  const cue = parsed.cues[0]
  assert.equal(cue?.feeling, 'amused')
  assert.equal(cue?.action, 'tilt')
  assert.equal(cue?.target, 'Kai')
  assert.equal(cue?.look, undefined, 'ReactionCue.look stays camera/away while target carries co-star gaze')
  assert.equal(cue?.to, 'Kai')
  assert.deepEqual(cue?.listener, { who: 'Kai', feeling: 'shy', action: 'shy', strength: 0.6 })

  const proud = parseAiriMarkers('<|ACT {"emotion":"proud","look":"观众"}|>Watch this!')
  assert.equal(proud.cues[0]?.feeling, 'proud')
  assert.equal(proud.cues[0]?.look, 'camera')
  assert.equal(proud.cues[0]?.target, 'camera')
})
