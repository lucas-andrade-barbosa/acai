/** When these were read from the services' own price lists, for whoever sees an amount: year and month. */
export const PRICES_OF = '2026-12'

/** What OpenAI offers for finished sound. Only the first gives the time of each sentence. */
export const OPENAI_MODELS = ['whisper-1', 'gpt-transcribe', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe']
const OPENAI: Record<string, number> = { 'whisper-1': 0.006, 'gpt-transcribe': 0.0045, 'gpt-4o-transcribe': 0.006, 'gpt-4o-mini-transcribe': 0.003 }

/**
 * US dollars for a minute of finished sound without a contract, or null when it is not known. `language` is the only one spoken.
 * Deepgram asks more without it, and for names to expect; telling voices apart is included.
 */
export function priceOf(service: string, model: string, language: string | undefined, words: boolean): number | null {
  if (service === 'deepgram') return model === 'nova-3' ? (language ? 0.0043 : 0.0052) + (words ? 0.0013 : 0) : null
  return service === 'api.openai.com' ? OPENAI[model] ?? null : null
}
