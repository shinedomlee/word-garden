/**
 * The sentence checker on Google's Gemini API (generateContent, REST). Same prompt, schema and
 * answer reading as the Claude checker (sentenceCheck.ts). buildGeminiRequest and parseGeminiVerdict
 * are pure; geminiChecker does the call through an injected fetch.
 */
import type { CheckInput, SentenceVerdict } from '../src/lib/sentenceCheck'
import { defaultModel } from './checkModels'
import { CHECK_MAX_TOKENS, CHECK_SCHEMA, CHECK_SYSTEM, CHECK_TIMEOUT_MS, checkTask, verdictFromText, type Checker } from './sentenceCheck'

const endpoint = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`

interface Part { text?: string; thought?: boolean }
export interface GeminiResponse {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[]
  promptFeedback?: { blockReason?: string }
}

/** The request for one sentence. LOW thinking keeps it quick and cheap; the key is added by the caller. */
export function buildGeminiRequest(input: CheckInput, model = defaultModel('Gemini')) {
  return {
    url: endpoint(model),
    body: {
      systemInstruction: { parts: [{ text: CHECK_SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: checkTask(input) }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: CHECK_SCHEMA,
        thinkingConfig: { thinkingLevel: 'LOW' },
        // Thinking counts toward this limit; the verdict itself is short.
        maxOutputTokens: CHECK_MAX_TOKENS,
      },
    },
  }
}

/** The verdict in Gemini's answer, or null when it was blocked, cut off or unreadable. */
export function parseGeminiVerdict(r: GeminiResponse): SentenceVerdict | null {
  const c = r.candidates?.[0]
  if (r.promptFeedback?.blockReason || !c || c.finishReason !== 'STOP') return null
  return verdictFromText((c.content?.parts ?? []).filter(p => !p.thought).map(p => p.text ?? '').join(''))
}

/**
 * Why Google refused, for the server log: the status and its reason on one short line. Some of Google's
 * messages quote the key, so it is taken out before the line is cut.
 */
export function geminiErrorText(status: number, body: unknown, apiKey: string): string {
  const e = (body as { error?: { status?: unknown; message?: unknown } } | null)?.error
  const reason = [e?.status, e?.message].filter(x => typeof x === 'string').join(': ').replaceAll(apiKey, '[key]').replace(/\s+/g, ' ').slice(0, 200)
  return `Gemini answered ${status}${reason ? ` (${reason})` : ''}`
}

/** One try within CHECK_TIMEOUT_MS. Busy or failing answers are thrown, like the Claude client does. */
export const geminiChecker = (apiKey: string, fetchFn: typeof fetch, model?: string): Checker => async input => {
  const { url, body } = buildGeminiRequest(input, model)
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(geminiErrorText(res.status, await res.json().catch(() => null), apiKey))
  return parseGeminiVerdict((await res.json()) as GeminiResponse)
}
