/**
 * How long each model can be asked to think, for the services whose list of models does not say. From each service's
 * own documentation, December 2026. A model that is not known here gets no choice rather than a refused question.
 */
import { EFFORTS, type Effort } from '@shared/ai-models'

const BASIC: Effort[] = ['low', 'medium', 'high']
const MORE: Effort[] = [...BASIC, 'xhigh']
const ALL: Effort[] = [...EFFORTS]
const ENDS: Effort[] = ['low', 'high', 'max']

/** platform.claude.com/docs/en/build-with-claude/effort. Null for a name it does not have, such as the short ones of Claude Code. */
export function claudeEfforts(model: string): Effort[] | null {
  const [, family, major, minor] = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(model) ?? []
  if (!family) return null
  const version = Number(major) * 100 + Number(minor ?? 0)
  if (version >= 500 || (family === 'opus' && version >= 407)) return ALL
  if (family !== 'haiku' && version === 406) return [...BASIC, 'max']
  return family === 'opus' && version === 405 ? BASIC : []
}

/** developers.openai.com/api/docs/models, on the page of each model */
export function openaiEfforts(model: string): Effort[] {
  const id = model.replace(/-\d{4}-\d\d-\d\d$/, '')
  if (/^o\d/.test(id)) return BASIC
  const [, major, minor, kind = ''] = /^gpt-(\d+)(?:\.(\d+))?(-.*)?$/.exec(id) ?? []
  const version = Number(major ?? 0) * 100 + Number(minor ?? 0)
  // the ones that answer in ChatGPT without thinking
  if (version < 500 || kind.includes('chat')) return []
  if (kind === '-pro' && version < 600) return version === 500 ? ['high'] : ['medium', 'high', 'xhigh']
  return version >= 506 ? ALL : version >= 502 ? MORE : BASIC
}

/** ai.google.dev/gemini-api/docs/openai and /thinking */
export function geminiEfforts(model: string): Effort[] {
  if (/image|banana|tts|audio|live|embedding|robotics/.test(model)) return []
  if (/^gemini-(4-neon|4-hydrogen|helium)/.test(model)) return MORE
  if (/^gemini-3-pro/.test(model)) return ['low', 'high']
  return /^gemini-(4-carbon|3|2\.5)/.test(model) ? BASIC : []
}

/** api-docs.deepseek.com/guides/thinking_mode */
export const deepseekEfforts = (model: string): Effort[] => (/^deepseek-(v[4-9]|flash|pro)/.test(model) ? ENDS : [])

/** dev.meta.ai/docs/reasoning */
export const metaEfforts = (model: string): Effort[] =>
  /^muse-(wonder-1\.0|spark-1\.3|ember-1\.[01])/.test(model) ? ALL : /^muse-(wonder|spark|ember)/.test(model) ? MORE : []

/** alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions. Levels that come to the same are left out. */
export const qwenEfforts = (model: string): Effort[] =>
  /^qwen4-(max|35b-a3b)/.test(model) ? ['low', 'high', 'xhigh'] : /^qwen3\.8-(max|flash|2\.4t|27b|omni-flash)|^qwen3\.6-flash/.test(model) ? BASIC : []

/** platform.kimi.ai/docs/api/chat */
export const kimiEfforts = (model: string): Effort[] => (/^kimi-k3/.test(model) ? ENDS : [])

/** docs.mistral.ai/capabilities/reasoning. The small and medium ones either think a lot or hardly at all. */
export const mistralEfforts = (model: string): Effort[] =>
  /^mistral-large-(4|latest)/.test(model) ? BASIC : /^mistral-(small-(2603|latest)|medium-(3-5|latest))/.test(model) ? ['high'] : /^zai-glm-5-3/.test(model) ? ENDS : []

/** console.groq.com/docs/reasoning */
export const groqEfforts = (model: string): Effort[] =>
  /muse-spark-open$/.test(model) ? MORE : /(gpt-oss-(20b|120b)|qwen3\.8-27b)$/.test(model) ? BASIC : []
