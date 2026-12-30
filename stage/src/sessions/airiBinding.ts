import { tr } from '../i18n'
// A session on AIRI is bound to the stage's local AI cast and its model: the one rule (brains/select.ts) chooses it,
// and a change of that cast (added, removed, renamed, switched to you or remote) stops the session. Bound to
// livliv.ai's text, it stops too as soon as that is off (turned off, or signed out): off, nothing more is paid
// (sessions/spend.ts).
import { brainReady, LIVLIV, livlivNow, loadBrainConfig, modelOf, onBrain, type ModelConfig } from '../brain'
import { chooseEngine } from '../brains/select'
import { features } from '../core/platform'
import { participants, store, type CharacterItem } from '../scene'
import { castKey } from './context'
import { current, type AiriBinding, type Run } from './run'
import { set } from './state'

/** binds the session to these characters: another cast, or one of them renamed, played by you or a friend's, stops the
 *  session with `ended`; the function returned stops watching */
export function bindActors(run: Run, actors: readonly CharacterItem[], ended: string, airi?: AiriBinding) {
  const actorIds = actors.map((actor) => actor.id), names = new Map(actors.map((actor) => [actor.id, actor.name]))
  run.bound = { actorIds, ...(airi ? { airi } : {}) }
  return store.subscribe(() => {
    if (current() !== run || run.signal.aborted) return
    const cast = participants(store.get()).filter((character) => character.lines === 'ai')
    // the same characters in any order: bringing one to the front moves it in the list
    if (cast.length === actorIds.length && cast.every((c) => !c.remote && c.name === names.get(c.id)) && run.boundProfiles === castKey()) return
    run.controller.abort()
    set({ ended })
  })
}

/** binds the session to AIRI with this model and AI cast, led by `actorId` (the first when it isn't one of them); the
 *  function returned unbinds it */
export function bindAiri(run: Run, model: ModelConfig, actors: readonly CharacterItem[], options: { windowId?: string; actorId?: string; shareVision?: boolean } = {}) {
  const lead = actors.find((actor) => actor.id === options.actorId) ?? actors[0]
  const offCast = bindActors(run, actors, tr('角色已切换，本次 AIRI 会话已停止'), {
    model: { ...model }, actorId: lead.id, windowId: options.windowId ?? '', ...(options.shareVision ? { shareVision: true } : {}),
  })
  const offText = model.provider === LIVLIV ? onBrain(() => {
    if (current() !== run || run.signal.aborted || livlivNow().text) return
    run.controller.abort()
    set({ ended: tr('livliv.ai 的文字已关闭，本次会话已停止') })
  }) : () => {}
  return () => { offCast(); offText() }
}

/** a chat on AIRI, when the one rule says so (brains/select.ts): its model, the AI cast and the primary character */
export function preferredAiriForChat(config: ReturnType<typeof loadBrainConfig>, target?: string) {
  const cast = participants(store.get()).filter((character) => character.lines === 'ai')
  const choice = chooseEngine(config, cast, { kind: 'chat', target }, features)
  const model = choice.engine === 'airi' ? modelOf(config) : null
  const actor = (target ? cast.find((c) => c.id === target) : undefined) ?? cast[0]
  return model && actor ? { model, cast, actor } : null
}

/** a conversation among characters (对谈) on AIRI, when two AI characters or more are in it, the model is ready and the
 *  one rule says so. One alone, or with characters you play, talks on the standard engine as before */
export function preferredAiriForDuet(config: ReturnType<typeof loadBrainConfig>) {
  if (!brainReady(config)) return null
  const cast = participants(store.get()).filter((character) => character.lines === 'ai')
  if (cast.length < 2) return null
  const choice = chooseEngine(config, cast, { kind: 'conversation' }, features)
  const model = choice.engine === 'airi' ? modelOf(config) : null
  return model ? { model, cast } : null
}
