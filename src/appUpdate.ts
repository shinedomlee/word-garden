/**
 * A new version of the app takes over by reloading the page. During practice that would throw away the
 * card on screen, so the reload waits until practice is closed.
 */
import { browserMemory, noteReload, type Memory } from './lib/restart'

let practicing = false
let waiting: (() => void) | null = null

/** memory: where to write down that this reload was the app's own, so a restart can be explained. */
export function needReload(reload: () => void = () => window.location.reload(), memory: Memory = browserMemory()): void {
  const go = () => {
    noteReload(memory, Date.now())
    reload()
  }
  if (practicing) waiting = go
  else go()
}

export function setPracticing(on: boolean): void {
  practicing = on
  if (on || !waiting) return
  const reload = waiting
  waiting = null
  reload()
}
