/** How a chosen model is written down, and how its name is shown. */

/** How long a model thinks before it answers, from the quickest to the longest. The names are the services' own. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

/** Of what a service says it accepts, the levels the app knows, in order. Leaves out "none" and the like. */
export const knownEfforts = (levels: readonly unknown[]): Effort[] => EFFORTS.filter((e) => levels.includes(e))

/** The effort travels at the end of the model, `<provider>/<model>#high`, so that whatever keeps the one keeps the other. */
export function cutEffort(ref: string): { ref: string; effort: Effort | null } {
  const found = /#(low|medium|high|xhigh|max)$/.exec(ref)
  return found ? { ref: ref.slice(0, found.index), effort: found[1] as Effort } : { ref, effort: null }
}
export const withEffort = (ref: string, effort: Effort | null): string => `${cutEffort(ref).ref}${effort ? `#${effort}` : ''}`

const WORDS: Record<string, string> = { gpt: 'GPT', oss: 'OSS', glm: 'GLM', deepseek: 'DeepSeek', openai: 'OpenAI', minimax: 'MiniMax' }
/** The names Claude Code has for the newest model of each family. */
export const CLAUDE_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const

/** `claude-opus-5-6` as a person would write it, "Claude Opus 5.6". For services whose list has no names, only ids. */
export function readableModel(id: string): string {
  const own = id.split('/').at(-1)!
  if ((CLAUDE_FAMILIES as readonly string[]).includes(own)) return `Claude ${own[0]!.toUpperCase()}${own.slice(1)}`
  return own
    .replace(/-(\d{4})-?(\d\d)-?(\d\d)$/, ' ($1~$2~$3)')
    // Claude writes 5-6 for 5.6
    .replace(/^(claude-.*?\d)-(\d{1,2})(?!\d)/, '$1.$2')
    .replace(/^gpt-(?=\d)/, 'GPT~')
    .split('-').map((word) => WORDS[word] ?? (/^\d+b$/.test(word) ? word.toUpperCase() : /^o\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ').replaceAll('~', '-')
}
