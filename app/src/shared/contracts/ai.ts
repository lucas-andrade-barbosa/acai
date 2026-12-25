import { z } from 'zod'
import type { Effort } from '../ai-models'
import { defineContract, method, noInput } from '../contract'

/** In the order the settings list them: the best known first. */
export const PROVIDER_IDS = ['anthropic', 'chatgpt', 'deepseek', 'xai', 'gemini', 'meta', 'openai', 'qwen', 'kimi', 'mistral', 'openrouter', 'groq', 'ollama', 'custom'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]
export type AiTier = 'fast' | 'smart'

export interface ProviderInfo {
  id: ProviderId
  name: string
  /** `none`: runs on this computer · `optional`: some servers ask for one · `account`: the person signs in instead */
  key: 'required' | 'optional' | 'none' | 'account'
  /** can be connected by signing in on the service's own page */
  signIn: boolean
  /** listed before the person asks to see the others */
  featured: boolean
  /** listed first, with a mark beside the name */
  recommended: boolean
  /** the provider's own program, which can answer with the person's plan instead of a key */
  program: { name: string; installUrl: string; on: boolean; accepted: Elsewhere[]; /** the model each of its short names stands for now, once it has said so: `opus` → `Claude Opus 5.6` */ latest: Record<string, string>; /** the command that updates it, when the app can tell how it was installed */ update: string | null } | null
  hasKey: boolean
  /** where the person creates a key */
  keyUrl: string | null
  /** set for providers whose address the person chooses */
  url: string | null
  /** has everything it needs to be asked */
  configured: boolean
  /** the e-mail or name of the account signed in to, when the service said it */
  account: string | null
}
export interface AiStatus {
  ready: boolean
  /** the built-in stand-in is answering: a demo or test run */
  fake: boolean
  providers: ProviderInfo[]
  /** `<provider>/<model>`, with `#<effort>` when one was chosen; empty when no model was */
  fast: string; smart: string
}
export interface AiModel {
  id: string; name: string
  /** how long it can be asked to think; empty when that cannot be chosen, null when that could not be found out */
  efforts: Effort[] | null
  /** a short name, which moves to the newest of its family: whether that is what it stands for now, the newest only for the installed program, or neither is sure */
  latest?: 'always' | 'installed' | 'unsure'
  /** cannot be asked for until the provider's program is updated */
  outdated?: boolean
  /** may be charged apart from the plan, without being asked about */
  extra?: boolean
}
export interface AiTest { ok: boolean; ms: number; model: string; code: string | null; message: string | null }

const provider = z.enum(PROVIDER_IDS)
const account = z.enum(['chatgpt', 'openrouter'])
const withProgram = z.enum(['anthropic'])
/** where a provider's program would send a question other than the person's plan: a key, another address, a cloud */
export const elsewhere = z.enum(['key', 'address', 'cloud'])
export type Elsewhere = z.infer<typeof elsewhere>
export const aiContract = defineContract('ai', {
  status: method(noInput).returns<AiStatus>(),
  /** the key is stored encrypted and never comes back */
  setKey: method(z.object({ provider, key: z.string().trim().min(1).max(1000) })).returns<AiStatus>(),
  /** `stillAllowed`: signed out here, but the service could not be told to end the access */
  removeKey: method(z.object({ provider })).returns<AiStatus & { stillAllowed?: boolean }>(),
  /**
   * opens the service's sign-in page and waits for the person to finish there. `another`: with an account other than the one
   * connected, which goes on working until then. `stillAllowed`: the service could not be told to end the access of the one left
   */
  signIn: method(z.object({ provider: account, another: z.boolean().optional() })).returns<AiStatus & { stillAllowed?: boolean }>(),
  cancelSignIn: method(noInput).returns<void>(),
  /** whether the provider's program is on this computer and signed in */
  program: method(z.object({ provider: withProgram })).returns<{ installed: boolean; signedIn: boolean; elsewhere: Elsewhere[] }>(),
  /** opens the program's own sign-in in a window */
  loginProgram: method(z.object({ provider: withProgram })).returns<void>(),
  /** `accepted` is what the person was warned of */
  connectProgram: method(z.object({ provider: withProgram, accepted: z.array(elsewhere).max(3) })).returns<AiStatus>(),
  setUrl: method(z.object({ provider: z.enum(['ollama', 'custom']), url: z.string().trim().max(500) })).returns<AiStatus>(),
  setModel: method(z.object({ tier: z.enum(['fast', 'smart']), model: z.string().max(300) })).returns<AiStatus>(),
  /** what the provider offers right now */
  models: method(z.object({ provider })).returns<AiModel[]>(),
  /** the levels of effort a model takes, without asking its service; null when that is not known yet */
  efforts: method(z.object({ model: z.string().max(300) })).returns<Effort[] | null>(),
  /** asks for one word; reports the reason when it fails */
  test: method(z.object({ provider, model: z.string().max(300).optional() })).returns<AiTest>(),
}, {} as { changed: null; /** ChatGPT refused a first sign-in and its page is open again */ refusedOnce: null })
