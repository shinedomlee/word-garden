/** Example sentences from Tatoeba, through Word Garden's server. Empty when the server is not running. */
import { APP_HEADER, isJsonResponse, timeout } from './shared'

export const TATOEBA_CREDIT = 'Sentences from Tatoeba (CC BY 2.0 FR)'

export async function fetchSentences(text: string, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<string[]> {
  try {
    const res = await fetchFn(`/api/sentences?q=${encodeURIComponent(text.trim())}`, { headers: { [APP_HEADER]: '1' }, signal: timeout(8000) })
    if (!res.ok || !isJsonResponse(res)) return []
    const data = (await res.json()) as { sentences?: { text: string }[] }
    return (data.sentences ?? []).map(s => s.text)
  } catch {
    return []
  }
}
