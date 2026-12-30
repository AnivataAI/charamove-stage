// Closing, quitting or reloading the desktop app while something would be lost asks first: a recording going on, its
// video being made (render.ts), a live session (AI 来开播) running, a picture being drawn (drawPicture.ts: paid for, and gone
// if its answer finds no one). The page's beforeunload says so and the app asks its
// own question (desktop/src/mainWindow.ts, will-prevent-unload). Nothing else asks: the scene saves itself (scene.ts).
// The desktop app only: a web page keeps its tabs' own reloads (tabs.ts) free of a browser's question.
import type { RecPhase } from './recording'
import type { ConvState } from './sessions/state'

let asked = 0
/** a picture asked for and not here yet */
export const drawing = () => asked > 0
export async function whileDrawn<T>(picture: Promise<T>): Promise<T> { asked++; try { return await picture } finally { asked-- } }

/** what leaving now would lose: a take being recorded or made into a video, a live session, a picture being drawn */
export const wouldLose = (rec: RecPhase, conv: Pick<ConvState, 'running' | 'mode'>) =>
  drawing() || rec === 'starting' || rec === 'recording' || rec === 'making' || (conv.running && conv.mode === 'live')

/** asks before the page goes while `busy()` says something would be lost -> stops asking */
export function askBeforeLeaving(busy: () => boolean, target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window) {
  const ask = (event: Event) => { if (busy()) event.preventDefault() }
  target.addEventListener('beforeunload', ask)
  return () => target.removeEventListener('beforeunload', ask)
}
