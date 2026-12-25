import type { Effort } from '@shared/ai-models'
import type { AiModel } from '@shared/contracts/ai'
import type { AiMessage, AiReply } from '../../services'

export interface ToolSpec { name: string; description: string; input: Record<string, unknown> }
export interface ToolCall { id: string; name: string; input: unknown; /** set when the model wrote arguments that are not JSON */ broken?: string }
export interface ToolResult { id: string; name: string; text: string; failed: boolean }

/** Why an effort was left out: the service's own words were about it, or something was refused and nobody said what. */
export type NoEffort = NonNullable<AiReply['withoutEffort']>

export interface StartOptions {
  model: string
  system: string
  messages: Exclude<AiMessage, { role: 'system' }>[]
  tools: ToolSpec[]
  /** room for the visible answer; adapters add room for thinking */
  maxTokens: number | null
  effort: Effort
  /** the person chose the effort. Without that, services that have a usual one of their own are left to it */
  picked: boolean
  json: { name: string; schema: Record<string, unknown> } | null
  signal: AbortSignal
  onText(delta: string): void
  /** the service accepted the request only without the effort the person chose, and is asked without it from here on */
  withoutEffort(why: NoEffort): void
}
export interface StepReply { text: string; calls: ToolCall[]; stopped: 'end' | 'length' }

/**
 * One exchange with a model. Each provider keeps its own transcript of it, because what must be sent back after a tool
 * call (reasoning, signatures, ids) differs between them.
 */
export interface Exchange {
  step(): Promise<StepReply>
  answer(results: ToolResult[]): void
}
export interface Adapter {
  start(options: StartOptions): Exchange
  /** `efforts` is left out when the service does not say what each model accepts */
  models(signal: AbortSignal): Promise<Listed[]>
}
export type Listed = Omit<AiModel, 'efforts'> & { efforts?: Effort[] | null | undefined }

const ROOM: Record<Effort, number> = { low: 4000, medium: 16_000, high: 32_000, xhigh: 60_000, max: 60_000 }
/** The limit to send: thinking counts towards it, so the answer gets its room on top. */
export const roomFor = (answer: number, effort: Effort): number => Math.min(answer + ROOM[effort], 64_000)
/** `secret` is the key whichever header carries it, so that it can be kept out of messages. */
export interface Endpoint { name: string; url: string; key: string | null; secret: string | null; headers?: Record<string, string> }
