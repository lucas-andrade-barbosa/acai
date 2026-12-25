/**
 * How many tokens the words a transcription is told to expect may take, by engine, a margin under what each one
 * reads: Deepgram refuses a request past 500, and the Whisper models (OpenAI, Groq, this computer) read 224.
 */
export const WORD_TOKENS = { deepgram: 450, openai: 200, local: 200 } as const

/** The words that fit, from the start of the list, counting three characters a token and one for what separates them. */
export function fitWords(words: string[], limit: number): string[] {
  let tokens = 0
  const end = words.findIndex((w) => (tokens += Math.ceil(w.length / 3) + 1) > limit)
  return end < 0 ? words : words.slice(0, end)
}
