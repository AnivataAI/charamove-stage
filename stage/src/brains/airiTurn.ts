// Pure multi-character AIRI turn & perspective logic (Node-testable without DOM):
// - per-character perspective flip (priorMessages): only the current speaker's lines are assistant turns;
//   co-stars', human, viewer and event lines are user turns with stable first-seen timestamps;
// - trailing turn input resolution (buildAiriTurn): passes the previous speaker's just-said sentences as the
//   immediate turn input so characters directly bounce off each other instead of restarting small talk;
// - adaptive memory cap (48 solo, 24 per character in multi-cast);
// - expressive utterance assembly (airiUtterance): gaze target, turn handoff (to) and co-star listener reactions.
import type { Message } from '../../../vendor/airi-core/core.mjs'
import type { AiriGameFrame } from '../../../protocol/src/airiGame'
import type { ModelConfig } from '../brain'
import { conversationContext } from '../chatContext'
import { asEmotion, type Line } from '../core/lines'
import { namedIn } from '../core/names'
import type { ExternalEvent } from '../externalEvents'
import type { AiriMarkerCue } from '../airiMarkers'
import { tr } from '../i18n'
import type { MemoryRecord, MemoryScope } from '../memory'
import { readListenerReactions, type ListenerReaction, type ReactionCue, type ReactionFeeling } from '../reactions'
import type { CharacterItem, Talk } from '../scene'
import { firstSeen, historyText, windowStart } from './airiHistory'
import type { AiriStageCast, PersonaSpec } from './persona'
import type { TurnRequest, Utterance } from './engines/types'

export type AiriSentence = { text: string; cue?: AiriMarkerCue }
export type AiriTurn = {
  sessionId: string
  scope: MemoryScope
  actor: CharacterItem
  /** who the character is for this turn (brains/persona.ts); its card in the turn's language and scope when left out */
  persona?: PersonaSpec
  /** co-stars and stage roles when two or more AI characters share the stage */
  cast?: AiriStageCast
  model: ModelConfig
  lines: Line[]
  /** memories: the ones picked for the turn, most recent first; memoryCount: how many there are in all */
  context: { topic: string; game?: string; summary?: string; memories: MemoryRecord[]; memoryCount?: number }
  input: string
  language: Talk['language']
  event?: ExternalEvent
  frame?: AiriGameFrame
  allowBatch?: boolean
  signal: AbortSignal
  verifyMemory(): Promise<void>
}

/** the most memories an AIRI turn carries: 48 for a solo character, 24 per character when multiple characters share the stage */
export const AIRI_MEMORIES = 48, AIRI_MULTI_MEMORIES = 24
export const airiMemoryLimit = (aiCount: number) => aiCount > 1 ? AIRI_MULTI_MEMORIES : AIRI_MEMORIES

const ADDRESS_QUESTION = /[?？]|(?:呢|吗|吧|对不对|是不是|觉得|怎么看|说呢|right|think|agree|huh|どう|かな|よね|ね)[。！!？?”"」』]*$/i

const PARTNER_REACTION: Partial<Record<ReactionFeeling, Omit<ReactionCue, 'at'>>> = {
  amused: { feeling: 'shy', action: 'tilt', strength: 0.45, duration: 1.2 },
  happy: { feeling: 'happy', action: 'nod', strength: 0.45, duration: 1.2 },
  surprised: { feeling: 'surprised', action: 'none', strength: 0.5, duration: 1.1 },
  curious: { feeling: 'thoughtful', action: 'tilt', strength: 0.45, duration: 1.2 },
  confused: { feeling: 'confused', action: 'tilt', strength: 0.45, duration: 1.2 },
  angry: { feeling: 'surprised', action: 'shake', strength: 0.45, duration: 1.2 },
  shy: { feeling: 'amused', action: 'nod', strength: 0.45, duration: 1.2 },
}

/** the conversation as AIRI's history (brains/airiHistory.ts): a window trimmed a step at a time; only the current
 *  speaker's own lines are assistant turns, while co-stars', human and event lines are user turns with their first-seen
 *  timestamp so each character keeps its own perspective and cacheable prefix */
export function priorMessages(turn: Pick<AiriTurn, 'actor' | 'lines'>): Message[] {
  const lines = turn.lines.filter((line) => !line.cut)
  return lines.slice(windowStart(lines.length)).map((line) => {
    const own = !line.human && line.who === turn.actor.id
    return {
      id: line.id,
      role: own ? 'assistant' : 'user',
      content: own ? line.text : line.name + ': ' + historyText(line),
      ...(own ? {} : { createdAt: firstSeen(line.id) }),
    } as Message
  })
}

function matchStageName(raw: string | undefined, names: readonly string[]): string | null {
  if (!raw) return null
  const lower = raw.trim().toLowerCase()
  return names.find((name) => name.toLowerCase() === lower) ?? null
}

function cleanSpokenText(raw: string, speakerName: string): string {
  const escaped = speakerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const stripped = raw.replace(new RegExp(`^(?:${escaped}|\\[${escaped}\\])\\s*[:：]\\s*`, 'i'), '').trim()
  return stripped || raw
}

/** a streamed sentence as a line: its feeling, its move, whom it looks at or hands the turn to, and co-star listener reactions */
export function airiUtterance(
  { text: rawText, cue }: AiriSentence,
  request: Pick<TurnRequest, 'speaker' | 'cast'>,
  state: { listenerReacted: boolean; to?: string } = { listenerReacted: false },
): Utterance {
  const several = request.cast.others.length > 0, own = request.speaker.name
  const text = several ? cleanSpokenText(rawText, own) : rawText
  // a character with no other to talk to says its lines to nobody by name
  const stageNames = several ? [...request.cast.others.map((c) => c.name), ...request.cast.humans] : []
  // whom the words name: not the speaker itself, nor you by the label your lines carry, a word in any sentence (Me, 自分),
  // nor a name of one character, too short to tell from a word
  const mentioned = [...namedIn(text, [...stageNames.filter((name) => name.length > 1 && name !== tr('我')), own])].filter((name) => name !== own)
  const soloMention = mentioned.length === 1 ? mentioned[0] : null
  const explicitLook = cue?.target === 'camera' || cue?.target === 'away' ? cue.target : matchStageName(cue?.target, stageNames)
  const look = explicitLook ?? cue?.look ?? soloMention ?? undefined
  const explicitTo = matchStageName(cue?.to, stageNames)
  const inferredTo = !explicitTo && soloMention && (request.cast.role === 'host' || ADDRESS_QUESTION.test(text)) ? soloMention : null
  // whom a turn hands over to holds for the rest of it: AIRI marks it on the sentence it falls on, often the first, and
  // the turn after it goes by the last line (sessions/order.ts, policies/chat.ts)
  const to = explicitTo ?? inferredTo ?? state.to ?? null
  if (to) state.to = to
  const emotion = asEmotion(cue?.feeling)
  const eligible = request.cast.others.filter((c): c is CharacterItem =>
    c.lines === 'ai' && !c.remote && !c.hidden && c.reactions?.listen !== false && c.reactions?.enabled !== false,
  )
  let listeners: ListenerReaction[] = []
  if (cue?.listener && eligible.length) {
    const matched = matchStageName(cue.listener.who, eligible.map((c) => c.name))
    if (matched) {
      listeners = readListenerReactions([{
        who: matched, at: 0.4,
        ...(cue.listener.feeling ? { feeling: cue.listener.feeling } : {}),
        ...(cue.listener.action ? { action: cue.listener.action } : {}),
        ...(cue.listener.strength !== undefined ? { strength: cue.listener.strength } : {}),
        ...(cue.listener.duration !== undefined ? { duration: cue.listener.duration } : {}),
      }], eligible)
    }
  }
  if (!listeners.length && !state.listenerReacted && eligible.length && cue?.feeling) {
    const partnerName = to ?? (look && look !== 'camera' && look !== 'away' ? look : null) ?? soloMention
    const partner = partnerName ? eligible.find((c) => c.name === partnerName) : undefined
    const auto = partner ? PARTNER_REACTION[cue.feeling] : undefined
    if (partner && auto) listeners = [{ who: partner.id, cue: { at: 0.45, ...auto } }]
  }
  if (listeners.length) state.listenerReacted = true
  const cleanCue: ReactionCue | undefined = cue && (cue.feeling || cue.action || cue.look)
    ? { at: cue.at, ...(cue.feeling ? { feeling: cue.feeling } : {}), ...(cue.look ? { look: cue.look } : {}), ...(cue.strength !== undefined ? { strength: cue.strength } : {}), ...(cue.duration !== undefined ? { duration: cue.duration } : {}) }
    : undefined
  return {
    text, emotion, action: cue?.action ?? 'none', to, ...(look ? { look } : {}),
    ...(cleanCue ? { cues: [cleanCue] } : {}),
    ...(listeners.length ? { listeners } : {}),
  }
}

/** builds what this turn responds to and which lines were consumed as the turn's immediate input */
export function resolveAiriTurnInput({ speaker, cast, context, constraints }: TurnRequest): { input: string; excluded: Set<string> } {
  // an event is answered from the show's context, which has no input beside it (airiEngine.ts notify): every line stays
  if (context.event) return { input: '', excluded: new Set() }
  const viewer = context.viewer
  if (viewer) {
    if (viewer.id) firstSeen(viewer.id)
    return { input: `Viewer ${viewer.user}: ${viewer.text}`, excluded: new Set(viewer.id ? [viewer.id] : []) }
  }
  const active = context.lines.filter((line) => !line.cut)
  const latest = context.replyToOwner ? active.findLast((line) => line.human && !line.audience) : undefined
  if (latest) {
    firstSeen(latest.id)
    const namedHuman = cast.others.length > 0 && latest.who !== 'me' ? `${latest.name}: ${latest.text}` : latest.text
    return { input: namedHuman, excluded: new Set([latest.id]) }
  }
  // one AI character: asked as it was before several could share the stage
  if (!cast.others.length) return {
    input: context.mode === 'live' ? 'The livestream is quiet. Start a short conversation about the show.' : 'Start a short conversation with the user.',
    excluded: new Set(),
  }
  const last = active.at(-1), latestLine = context.lines.at(-1)
  // whom it cuts in on: the one whose words stop there (nobody, when a line of yours has come since)
  const cutOff = constraints.cutIn && latestLine?.cut && !latestLine.human && latestLine.who !== speaker.id ? latestLine : null
  if (cutOff && last?.who !== cutOff.who) return { input: `${cutOff.name} was speaking—cut in briefly and make your point.`, excluded: new Set() }
  if (last && (last.human || last.who !== speaker.id)) {
    const trailing: Line[] = []
    for (let i = active.length - 1; i >= 0 && active[i].who === last.who && active[i].human === last.human; i--) {
      trailing.unshift(active[i])
    }
    const excluded = new Set<string>()
    for (const line of trailing) { firstSeen(line.id); excluded.add(line.id) }
    const prefix = cutOff ? `[Cut in while ${last.name} was talking] ` : ''
    return { input: `${prefix}${last.name}: ${trailing.map((line) => historyText(line)).join(' ')}`, excluded }
  }
  const coStars = cast.others.map((other) => other.name).join(', ')
  if (active.length > 0) {
    return {
      input: context.mode === 'live'
        ? `The chat is quiet. Pull ${coStars} into a fresh angle on the show without repeating yourself.`
        : `Continue naturally with a fresh angle for ${coStars} without repeating yourself.`,
      excluded: new Set(),
    }
  }
  return {
    input: context.mode === 'live'
      ? `The livestream is starting. Kick off lively co-host banter with ${coStars}${context.topic ? ' about the topic.' : ' about the show.'}`
      : context.mode === 'conversation'
        ? `Open a lively conversation with ${coStars}${context.topic ? ' about the topic.' : '.'}`
        : `Start a short, lively conversation with the user and ${coStars}.`,
    excluded: new Set(),
  }
}

/** a turn request as AIRI's runtime reads it */
export function buildAiriTurn(request: TurnRequest, model: ModelConfig): Omit<AiriTurn, 'signal'> {
  const { speaker, persona, cast, context, constraints } = request
  const { input, excluded } = resolveAiriTurnInput(request)
  const used = conversationContext(context.lines, context.summary)
  // a cast is two AI characters or more: with one, the people on the stage (you, once you have spoken) change nothing
  const stageCast: AiriStageCast | undefined = cast.others.length
    ? {
      others: cast.others, humans: cast.humans, layout: cast.layout, role: cast.role,
      depth: constraints.depth, length: speaker.length, cutIn: constraints.cutIn,
      gameLead: context.gameLead, seesScreen: context.seesScreen,
    }
    : undefined
  return {
    sessionId: context.sessionId, scope: context.scope, actor: speaker, persona,
    ...(stageCast ? { cast: stageCast } : {}),
    model, input, verifyMemory: constraints.verifyMemory ?? (async () => {}),
    allowBatch: constraints.allowBatch, ...(context.frame ? { frame: context.frame } : {}), ...(context.event ? { event: context.event } : {}),
    lines: context.lines.filter((line) => !excluded.has(line.id)),
    language: constraints.language,
    context: { topic: context.topic, game: context.game, summary: used.earlier, memories: context.memories, memoryCount: context.memoryCount },
  }
}
