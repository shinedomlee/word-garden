/** Works out the mastery forecast away from the page, so a few seconds of play never freeze the app. */
import { forecastOrNull, type ForecastInput } from './forecast'

self.onmessage = async (e: MessageEvent<ForecastInput>) => {
  self.postMessage(await forecastOrNull(e.data))
}
