// Project AIRI (built in, for one or more local AI characters on a model of one's own or livliv.ai's text): each
// character gets its own persona perspective, co-star awareness, memory index + read tool, and sentence-by-sentence
// streamed reply with feelings, moves, gaze targets, turn handoffs and co-star listener reactions.
import { chooseAiriGameAction, streamAiriReply } from '../../airiEngine'
import { AIRI_MEMORIES, AIRI_MULTI_MEMORIES, airiMemoryLimit, airiUtterance, buildAiriTurn } from '../airiTurn'
import { store } from '../../scene'
import type { ModelConfig } from '../../brain'
import type { Engine } from './types'

export { AIRI_MEMORIES, AIRI_MULTI_MEMORIES, airiMemoryLimit, airiUtterance, buildAiriTurn as airiTurnOf }

export function airiEngine(model: ModelConfig): Engine {
  return {
    id: 'airi', caps: { stream: true, vision: true, tools: true, multiCast: true, memories: AIRI_MEMORIES },
    reply(request, signal) {
      return {
        [Symbol.asyncIterator]() {
          const reader = streamAiriReply({ ...buildAiriTurn(request, model), signal }).getReader()
          const state = { listenerReacted: false }
          return {
            async next() {
              const read = await reader.read()
              return read.done ? { done: true, value: undefined } : { done: false, value: airiUtterance(read.value, request, state) }
            },
            // the rest given up: the stream is cancelled (its request too)
            async return() { await reader.cancel().catch(() => {}); reader.releaseLock(); return { done: true, value: undefined } },
          }
        },
      }
    },
    decideAction: (actor, request, signal, frame, beforeRequest) => chooseAiriGameAction(model, actor, store.get().talk.language, request, signal, frame, beforeRequest),
  }
}
