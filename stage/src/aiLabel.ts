// Whether the picture says its host is an AI: 「AI 主播」 in its corner (paint.ts), on the stage, in the output and in
// recordings. Off until it is turned on in 设置 › 通用; livliv.ai/stage has always had its own 「AI 生成」 and no switch.
import { useSyncExternalStore } from 'react'
import { features } from './core/platform'

const KEY = 'livliv-stage:ai-label', listeners = new Set<() => void>()
const read = () => { try { return localStorage.getItem(KEY) === '1' } catch { return false } }
let on = read()
const now = (value: boolean) => { if (on !== value) { on = value; listeners.forEach((listener) => listener()) } }

export const aiLabelOn = () => features.host === 'site' || on
export function setAiLabel(value: boolean) {
  try { localStorage.setItem(KEY, value ? '1' : '0') } catch { /* for this window only */ }
  now(value)
}
export const useAiLabel = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, aiLabelOn)
// the output window follows the editor's switch
if (typeof window !== 'undefined') window.addEventListener?.('storage', (event) => { if (event.key === KEY || event.key === null) now(read()) })
