import { useEffect, useState } from 'react'
import { forecastInput, forecastKey, type Forecast, type ForecastInput } from './lib/forecast'
import type { CardRec, Settings, Word } from './lib/types'

/** One forecast being worked out; stop() ends it early with null. */
export interface ForecastJob { result: Promise<Forecast | null>; stop: () => void }

/**
 * One forecast at a time. The latest answer is kept, so Today and the Garden share it; a changed
 * garden stops the work for the old one; a forecast that failed or was stopped is asked for again.
 */
export function forecastRunner(spawn: (input: ForecastInput) => ForecastJob) {
  let latest: { key: string; job: ForecastJob } | null = null
  return {
    has: (key: string) => latest?.key === key,
    request(key: string, input: ForecastInput): Promise<Forecast | null> {
      if (latest?.key === key) return latest.job.result
      latest?.job.stop()
      const job = spawn(input)
      latest = { key, job }
      void job.result.then(f => { if (!f && latest?.job === job) latest = null })
      return job.result
    },
  }
}

/** The forecast in a worker, so a few seconds of work never freeze the page. */
function workerJob(input: ForecastInput): ForecastJob {
  let stop = () => {}
  const result = new Promise<Forecast | null>(resolve => {
    if (typeof Worker === 'undefined') return resolve(null)
    const w = new Worker(new URL('./lib/forecast.worker.ts', import.meta.url), { type: 'module' })
    const done = (f: Forecast | null) => { w.terminate(); resolve(f) }
    stop = () => done(null)
    w.onmessage = e => done(e.data as Forecast | null)
    w.onerror = () => done(null)
    w.onmessageerror = () => done(null)
    w.postMessage(input)
  })
  return { result, stop }
}

const runner = forecastRunner(workerJob)
/** Changes come in bursts (a sync, answers in a row): wait for them to settle before starting. */
const SETTLE_MS = 500

/**
 * The mastery forecast for the garden on screen: undefined until the first one is worked out,
 * null when there is none (no active words, or this browser cannot run it). While a changed garden
 * is worked out, the last forecast stays on screen.
 */
export function useForecast(words: Word[] | undefined, cards: CardRec[] | undefined, settings: Settings, now: Date, doneToday: Set<string> | undefined): Forecast | null | undefined {
  const input = words && cards && doneToday ? forecastInput(words, cards, settings, now, doneToday) : null
  const key = input ? forecastKey(input) : null
  const [shown, setShown] = useState<Forecast | null>()
  useEffect(() => {
    if (!input || !key) return
    let live = true
    const start = () => void runner.request(key, input).then(f => { if (live) setShown(f) })
    const timer = runner.has(key) ? (start(), undefined) : window.setTimeout(start, SETTLE_MS)
    return () => { live = false; window.clearTimeout(timer) }
    // The key stands for everything in the input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return shown
}
