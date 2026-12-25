import type { Effort } from '@shared/ai-models'
import type { AiTier, ProviderId } from '@shared/contracts/ai'
import { anthropic } from './anthropic'
import { chatCompletions, ollama, openrouter } from './chat-completions'
import * as efforts from './efforts'
import { chatgpt, openai } from './openai'
import type { Adapter, Endpoint } from './types'

export interface ProviderDef {
  name: string
  url: string
  key: 'required' | 'optional' | 'none' | 'account'
  /** one of the best known, listed before the person asks to see the others */
  featured?: true
  /** the first ones, marked as such: they work with the account the person already has */
  recommended?: true
  keyUrl: string | null
  /** the person types the address */
  ownUrl?: boolean
  /** first choice for each kind of work; checked against each provider's documentation in December 2026 */
  models: Record<AiTier, string> | null
  /** tokens a request may hold, when the model's own limit is not known below */
  window: number
  headers?: Record<string, string>
  adapter(to: Endpoint): Adapter
  /** what each model accepts, where the service's own list does not tell */
  efforts?(model: string): Effort[] | null
}

/** In the order they are listed. */
export const PROVIDERS: Record<ProviderId, ProviderDef> = {
  anthropic: {
    name: 'Claude', url: 'https://api.anthropic.com', key: 'required', keyUrl: 'https://platform.claude.com/settings/keys', featured: true, recommended: true,
    models: { smart: 'claude-opus-5-6', fast: 'claude-haiku-5-5' }, window: 200_000, adapter: anthropic, efforts: efforts.claudeEfforts,
  },
  chatgpt: {
    name: 'ChatGPT', url: 'https://api.openai.com/v1', key: 'account', keyUrl: null, featured: true, recommended: true,
    models: { smart: 'gpt-6.2-sol', fast: 'gpt-6-luna' }, window: 128_000, adapter: chatgpt, efforts: efforts.openaiEfforts,
  },
  deepseek: {
    name: 'DeepSeek', url: 'https://api.deepseek.com', key: 'required', keyUrl: 'https://platform.deepseek.com/api_keys', featured: true,
    models: { smart: 'deepseek-v4-pro', fast: 'deepseek-flash' }, window: 250_000, adapter: chatCompletions, efforts: efforts.deepseekEfforts,
  },
  xai: {
    name: 'Grok', url: 'https://api.grok.com/v1', key: 'required', keyUrl: 'https://console.x.ai/team/default/api-keys', featured: true,
    models: { smart: 'grok-4.7', fast: 'grok-4.3' }, window: 250_000, adapter: chatCompletions,
  },
  gemini: {
    name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'required', keyUrl: 'https://aistudio.google.com/apikey', featured: true,
    // both have a free tier, which the newest paid-only models do not
    models: { smart: 'gemini-helium', fast: 'gemini-3.8-flash' }, window: 250_000, adapter: chatCompletions, efforts: efforts.geminiEfforts,
  },
  meta: {
    name: 'Muse (Meta AI)', url: 'https://api.meta.ai/v1', key: 'required', keyUrl: 'https://dev.meta.ai', featured: true,
    models: { smart: 'muse-spark-1.3', fast: 'muse-ember-1.1' }, window: 250_000, adapter: chatCompletions, efforts: efforts.metaEfforts,
  },
  openai: {
    name: 'OpenAI', url: 'https://api.openai.com/v1', key: 'required', keyUrl: 'https://platform.openai.com/api-keys',
    models: { smart: 'gpt-6.2-sol', fast: 'gpt-6-luna' }, window: 128_000, adapter: openai, efforts: efforts.openaiEfforts,
  },
  qwen: {
    name: 'Qwen', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', key: 'required', keyUrl: 'https://modelstudio.console.alibabacloud.com/model/settings/api-key',
    models: { smart: 'qwen4-max', fast: 'qwen3.8-flash' }, window: 250_000, adapter: chatCompletions, efforts: efforts.qwenEfforts,
  },
  kimi: {
    name: 'Kimi', url: 'https://api.moonshot.ai/v1', key: 'required', keyUrl: 'https://platform.kimi.ai',
    models: { smart: 'kimi-k3.1-pro', fast: 'kimi-k3.1-pro-highspeed' }, window: 250_000, adapter: chatCompletions, efforts: efforts.kimiEfforts,
  },
  mistral: {
    name: 'Mistral', url: 'https://api.mistral.ai/v1', key: 'required', keyUrl: 'https://console.mistral.ai',
    models: { smart: 'mistral-large-latest', fast: 'mistral-small-latest' }, window: 128_000, adapter: chatCompletions, efforts: efforts.mistralEfforts,
  },
  openrouter: {
    name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', key: 'required', keyUrl: 'https://openrouter.ai/settings/keys',
    models: { smart: 'anthropic/claude-opus-5.6', fast: 'anthropic/claude-haiku-5.5' }, window: 128_000, headers: { 'X-OpenRouter-App-Visibility': 'hidden' }, adapter: openrouter,
  },
  groq: {
    name: 'Groq', url: 'https://api.groq.com/openai/v1', key: 'required', keyUrl: 'https://console.groq.com/keys',
    models: { smart: 'openai/gpt-oss-120b', fast: 'openai/gpt-oss-20b' }, window: 131_072, adapter: chatCompletions, efforts: efforts.groqEfforts,
  },
  ollama: { name: 'Ollama', url: 'http://localhost:11434/v1', key: 'none', keyUrl: null, ownUrl: true, models: null, window: 4096, adapter: ollama },
  custom: { name: 'Custom server', url: '', key: 'optional', keyUrl: null, ownUrl: true, models: null, window: 32_000, adapter: chatCompletions },
}

/** Above this, answers get slower, dearer and vaguer even where the model would accept more. */
const COMFORT = 250_000
export function windowOf(provider: ProviderId, model: string): number {
  const big = /claude-(opus|sonnet|fable|haiku)-(5|4[-.][678])|gpt-(6|5\.[56])/.test(model) && !/claude-haiku-4/.test(model)
  return Math.min(COMFORT, big ? 1_000_000 : PROVIDERS[provider].window)
}

/** Plain http is only for this computer and the local network, so a key never crosses the internet in the clear. */
export function safeUrl(url: string): boolean {
  if (!URL.canParse(url)) return false
  const { protocol, hostname: h, username } = new URL(url)
  if (username) return false
  if (protocol === 'https:') return true
  return protocol === 'http:' && (isLoopback(url) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$/.test(h) || h.endsWith('.local'))
}
export function isLoopback(url: string): boolean {
  return URL.canParse(url) && /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(new URL(url).hostname)
}
