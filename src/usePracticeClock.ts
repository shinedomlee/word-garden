import { useCallback, useEffect, useRef, useState } from 'react'
import { saveClock } from './lib/db'
import { activeFor, isEarned, type Pomodoro } from './lib/pomodoro'

const TICK_MS = 1000
/** The screen is redrawn this often, not at every tick. */
const SHOW_EVERY_MS = 5000
const ACTIVITY = ['pointerdown', 'keydown', 'input'] as const

/**
 * The practice clock of a pomodoro: counts while the app is on screen and Chris is there (see activeFor).
 * now() is exact; shownMs is for display. It is kept on the device when the app is hidden, practice closes or
 * the time is up.
 */
export function usePracticeClock(pomodoro: Pomodoro | null): { now: () => number; shownMs: number } {
  const ms = useRef(0)
  const last = useRef(0)
  const lastActivity = useRef(0)
  const [shownMs, setShownMs] = useState(0)
  const id = pomodoro?.id

  const now = useCallback(() => {
    const t = performance.now()
    ms.current += activeFor({ sinceMs: t - last.current, visible: document.visibilityState === 'visible', idleMs: t - lastActivity.current })
    last.current = t
    return ms.current
  }, [])

  useEffect(() => {
    if (!pomodoro) return
    ms.current = pomodoro.activeMs
    last.current = lastActivity.current = performance.now()
    setShownMs(ms.current)

    let earned = isEarned(pomodoro)
    const tick = () => {
      const t = now()
      if (!earned && isEarned({ minutes: pomodoro.minutes, activeMs: t })) {
        earned = true
        keep()
      }
      setShownMs(shown => (Math.floor(t / SHOW_EVERY_MS) === Math.floor(shown / SHOW_EVERY_MS) ? shown : t))
    }
    const active = () => {
      now() // time away counts as idle up to here
      lastActivity.current = performance.now()
    }
    const keep = () => void saveClock(pomodoro.id, ms.current).catch(() => undefined)
    const visibility = () => {
      if (document.visibilityState === 'hidden') keep()
      else last.current = performance.now() // the time away is not practice
    }
    const timer = window.setInterval(tick, TICK_MS)
    for (const e of ACTIVITY) window.addEventListener(e, active, true)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.clearInterval(timer)
      for (const e of ACTIVITY) window.removeEventListener(e, active, true)
      document.removeEventListener('visibilitychange', visibility)
      keep()
    }
    // One clock per pomodoro: its own record changes with every answer.
  }, [id, now])

  return { now, shownMs }
}
