/**
 * The AI models the sentence checker offers. Only these are ever called (each check costs money), and only
 * for an AI whose key is set. The first model of each AI is its default; Gemini comes first, so it is the
 * default when both keys are set.
 *
 * A Gemini model added here must accept thinkingLevel LOW and a JSON schema (see geminiCheck.ts).
 */
import type { CheckerModel } from '../src/lib/shared'

export type Provider = 'Gemini' | 'Claude'
export type ServerModel = CheckerModel & { provider: Provider }

export const CHECK_MODELS: ServerModel[] = [
  { provider: 'Gemini', id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { provider: 'Gemini', id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: 'cheapest Gemini' },
  { provider: 'Gemini', id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
  // A short judgment of one child's sentence: Haiku is fast and inexpensive enough (the family's choice).
  { provider: 'Claude', id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { provider: 'Claude', id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'costs more' },
]

export const defaultModel = (provider: Provider): string => CHECK_MODELS.find(m => m.provider === provider)!.id

/** The models of every AI that has a key. */
export const modelsFor = (keys: Record<Provider, string | undefined>): ServerModel[] => CHECK_MODELS.filter(m => !!keys[m.provider])
