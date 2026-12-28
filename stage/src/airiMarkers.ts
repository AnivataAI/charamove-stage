// Decode an AIRI control marker into the gestures and multi-character stage cues supported by the Stage actor.
import type { ReactionCue, ReactionFeeling, ReactionMove } from './reactions'

export type AiriListenerAct = { who: string; feeling?: ReactionFeeling; action?: ReactionMove; strength?: number; duration?: number }
export type AiriMarkerCue = ReactionCue & { target?: string; to?: string; listener?: AiriListenerAct }

const ACT = /<\|ACT\s*([\s\S]*?)\|>/g
const MOTIONS = ['nod', 'shake', 'tilt', 'hop', 'shy'] as const

const FEELINGS: Record<string, { feeling: ReactionFeeling; action?: ReactionMove; look?: 'camera' | 'away' }> = {
  happy: { feeling: 'happy' },
  amused: { feeling: 'amused', action: 'nod' },
  laugh: { feeling: 'amused', action: 'nod' },
  tease: { feeling: 'amused', action: 'tilt' },
  proud: { feeling: 'proud', action: 'nod' },
  smug: { feeling: 'proud', action: 'nod' },
  sad: { feeling: 'sad' },
  angry: { feeling: 'angry' },
  surprised: { feeling: 'surprised' },
  think: { feeling: 'thoughtful', look: 'away' },
  thinking: { feeling: 'thoughtful', look: 'away' },
  thoughtful: { feeling: 'thoughtful', look: 'away' },
  curious: { feeling: 'curious', action: 'tilt' },
  question: { feeling: 'confused', action: 'tilt' },
  awkward: { feeling: 'shy' },
  shy: { feeling: 'shy' },
  neutral: { feeling: 'neutral' },
  confused: { feeling: 'confused', action: 'tilt' },
}

export function parseAiriMarkers(raw: string): { speech: string; cues: AiriMarkerCue[] } {
  if (!raw.includes('<|ACT')) return { speech: raw, cues: [] }
  const cues: AiriMarkerCue[] = []
  let speech = ''
  let cursor = 0
  for (const match of raw.matchAll(ACT)) {
    const index = match.index ?? 0
    speech += raw.slice(cursor, index)
    cursor = index + match[0].length
    const cue = cueFrom(match[1] ?? '', speech.length)
    if (cue) cues.push(cue)
  }
  speech += raw.slice(cursor)
  const length = Math.max(1, speech.length)
  return {
    speech: speech.replace(/\s+/g, ' ').trim(),
    cues: cues.map((cue) => ({ ...cue, at: Math.min(0.999, cue.at / length) })),
  }
}

function normalizeTarget(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const t = raw.trim()
  if (!t) return undefined
  if (/^(?:观众|镜头|大家|audience|camera|viewers?)$/i.test(t)) return 'camera'
  if (/^(?:别处|旁边|下面|away|aside)$/i.test(t)) return 'away'
  return t
}

function readListener(raw: unknown): AiriListenerAct | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const record = raw as { who?: unknown; emotion?: unknown; feeling?: unknown; motion?: unknown; action?: unknown; intensity?: unknown; strength?: unknown; duration?: unknown }
  const who = typeof record.who === 'string' ? record.who.trim() : ''
  if (!who) return undefined
  const mapped = FEELINGS[emotionName(record.emotion ?? record.feeling).toLowerCase()]
  const motionName = typeof record.motion === 'string' ? record.motion : typeof record.action === 'string' ? record.action : ''
  const action = MOTIONS.find((item) => item === motionName) ?? mapped?.action
  const strength = strengthOf(record.strength ?? record.intensity)
  const duration = typeof record.duration === 'number' && Number.isFinite(record.duration) && record.duration >= 0.2 && record.duration <= 8 ? record.duration : undefined
  if (!mapped && !action) return undefined
  return { who, ...(mapped ? { feeling: mapped.feeling } : {}), ...(action ? { action } : {}), ...(strength !== undefined ? { strength } : {}), ...(duration !== undefined ? { duration } : {}) }
}

function cueFrom(body: string, at: number): AiriMarkerCue | null {
  const parsed = readAct(body)
  if (!parsed) return null
  const mapped = FEELINGS[parsed.emotion.toLowerCase()]
  const motion = MOTIONS.find((item) => item === parsed.motion)
  if (!mapped && !motion && !parsed.target && !parsed.to && !parsed.listener) return null
  const cue: AiriMarkerCue = { at }
  if (mapped) cue.feeling = mapped.feeling
  if (parsed.target === 'camera' || parsed.target === 'away') cue.look = parsed.target
  else if (mapped?.look) cue.look = mapped.look
  if (parsed.target) cue.target = parsed.target
  if (parsed.to) cue.to = parsed.to
  if (parsed.listener) cue.listener = parsed.listener
  if (motion) cue.action = motion
  else if (mapped?.action) cue.action = mapped.action
  if (parsed.strength !== undefined) cue.strength = parsed.strength
  return cue
}

function readAct(body: string): { emotion: string; motion: string; strength?: number; target?: string; to?: string; listener?: AiriListenerAct } | null {
  const trimmed = body.trim()
  if (!trimmed) return null
  try {
    const value = JSON.parse(trimmed) as unknown
    if (!value || typeof value !== 'object') return null
    const record = value as { emotion?: unknown; motion?: unknown; intensity?: unknown; look?: unknown; to?: unknown; listener?: unknown }
    const emotion = emotionName(record.emotion)
    const motion = typeof record.motion === 'string' ? record.motion : ''
    const strength = strengthOf(record.intensity ?? (record.emotion && typeof record.emotion === 'object' ? (record.emotion as { intensity?: unknown }).intensity : undefined))
    const target = normalizeTarget(record.look)
    const to = typeof record.to === 'string' && record.to.trim() ? record.to.trim() : undefined
    const listener = readListener(record.listener)
    if (!emotion && !motion && !target && !to && !listener) return null
    return {
      emotion, motion,
      ...(strength === undefined ? {} : { strength }),
      ...(target === undefined ? {} : { target }),
      ...(to === undefined ? {} : { to }),
      ...(listener === undefined ? {} : { listener }),
    }
  } catch {
    const emotion = /"emotion"\s*:\s*"([^"]+)"/.exec(trimmed)?.[1] ?? ''
    const motion = /"motion"\s*:\s*"([^"]+)"/.exec(trimmed)?.[1] ?? ''
    const target = normalizeTarget(/"look"\s*:\s*"([^"]+)"/.exec(trimmed)?.[1])
    const to = /"to"\s*:\s*"([^"]+)"/.exec(trimmed)?.[1]?.trim() || undefined
    if (!emotion && !motion && !target && !to) return null
    return { emotion, motion, ...(target ? { target } : {}), ...(to ? { to } : {}) }
  }
}

function emotionName(value: unknown) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string') return (value as { name: string }).name
  return ''
}

function strengthOf(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const scaled = value > 1 && value <= 100 ? value / 100 : value
  return Math.max(0, Math.min(1, scaled))
}
